// FP35-toolhost-component-registry — selection provenance and the FP30 gate
// binding (ACR-FACTORY-FP35-001 §6 item 3; node document §6 items 3, 4 and §10).
//
// Two facts are recorded here:
//
//   1. The deterministic selection result and its rule version are written to CAS
//      as a canonical, content-addressed record (recoverable by its `sha256:` ref)
//      AND as an N02-05 environment edge, through the EXISTING environment-edge
//      mechanism of `@motion/core/renderer-selection` (`recordEdge`) — no second
//      provenance store and no widened edge model (AI-02, AI-11, AI-12).
//
//   2. An `outOfProcess` producer entry may execute ONLY through the FP30
//      isolation entrypoint: `assertToolHostEntryExecutable` requires a genuine
//      FP30 `CallContext` (`assertIsolated`), so an out-of-process entry can never
//      run unisolated (I-1, I-2, I-14). FP35 defines no isolation mechanism and no
//      producer semantics — it only refuses to bypass the gate.
import {
  canonicalizeCapabilityParams,
  createCasByteStore,
  recordEdge,
  type ProjectStoreConnection,
  type ProvenanceEdge,
  type ProvenanceEdgeInput,
} from "@motion/project-store";
import { assertIsolated, type CallContext } from "@motion/isolation";

import type { ToolHostEntry, ToolHostSelectionRecord } from "./contract.js";

/** Endpoints and revision binding needed to persist a selection's provenance. */
export interface ToolHostProvenanceEndpoints {
  /** Project revision the selection is recorded against (must exist; FK). */
  readonly revisionId: string;
  /** Opaque render-job id the selection feeds (owned by N05, no table yet). */
  readonly renderJobId: string;
  /** Toolchain version string (Node / Chromium / FFmpeg). */
  readonly toolchainVersion: string;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly recordedAt?: string;
}

/** The persisted selection: its CAS ref plus the recorded environment edge. */
export interface ToolHostSelectionProvenance {
  /** `sha256:<hex>` CAS address of the canonical selection record. */
  readonly provenanceRef: string;
  readonly edge: ProvenanceEdge;
}

/**
 * The canonical JSON text of a selection record. Wall-clock time is deliberately
 * absent, so the same selection always yields the same text (and the same CAS
 * ref) across repeated runs and process restart.
 */
export function toolHostSelectionRecordJson(record: ToolHostSelectionRecord): string {
  return canonicalizeCapabilityParams(record);
}

/**
 * Write the selection record to CAS (write-once, content-addressed).
 *
 * @returns the `sha256:<hex>` content ref of the record.
 */
export function writeToolHostSelectionToCas(
  connection: ProjectStoreConnection,
  casRoot: string,
  record: ToolHostSelectionRecord,
): string {
  const store = createCasByteStore(connection, casRoot);
  const bytes = new TextEncoder().encode(toolHostSelectionRecordJson(record));
  return store.putObject(bytes).contentHash;
}

/**
 * Recover a selection record previously written by
 * {@link writeToolHostSelectionToCas}. Re-reads and re-hashes the bytes (a
 * tampered object fails closed in the byte store).
 */
export function readToolHostSelection(
  connection: ProjectStoreConnection,
  casRoot: string,
  ref: string,
): ToolHostSelectionRecord {
  const store = createCasByteStore(connection, casRoot);
  const bytes = store.readObject(ref);
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`CAS object ${ref} is not a ToolHost selection record.`);
  }
  return parsed as ToolHostSelectionRecord;
}

/**
 * Map a selection record to an N02-05 environment-edge input, reusing the exact
 * edge shape the redefined AI-09 composition selection uses: the selected
 * `component`/`producer` is encoded in `fromNodeId` as `<kind>:<id>@<version>` and
 * its version in `rendererVersion`, plus the toolchain version.
 */
export function toToolHostSelectionEdgeInput(
  record: ToolHostSelectionRecord,
  endpoints: ToolHostProvenanceEndpoints,
): ProvenanceEdgeInput {
  return {
    edgeKind: "environment",
    fromNodeKind: "renderer_toolchain",
    fromNodeId: `${record.entryKind}:${record.entryId}@${record.entryVersion}`,
    toNodeKind: "render_job",
    toNodeId: endpoints.renderJobId,
    revisionId: endpoints.revisionId,
    rendererVersion: record.entryVersion,
    toolchainVersion: endpoints.toolchainVersion,
    ...(endpoints.recordedAt !== undefined ? { recordedAt: endpoints.recordedAt } : {}),
  };
}

/**
 * Persist a selection: write its canonical record to CAS and record the
 * environment edge. Both steps reuse existing frozen stores — no second truth
 * (AI-02).
 */
export function recordToolHostSelectionProvenance(
  connection: ProjectStoreConnection,
  casRoot: string,
  record: ToolHostSelectionRecord,
  endpoints: ToolHostProvenanceEndpoints,
): ToolHostSelectionProvenance {
  const provenanceRef = writeToolHostSelectionToCas(connection, casRoot, record);
  const edge = recordEdge(connection, toToolHostSelectionEdgeInput(record, endpoints));
  return { provenanceRef, edge };
}

/**
 * The FP30 gate binding (ACR §6 item 1; node §6 item 2).
 *
 * An `outOfProcess` entry (a producer) may execute only through the FP30 isolation
 * entrypoint: this requires a genuine {@link CallContext} minted by the isolation
 * host, so a missing or forged context fails closed with FP30's
 * `ISOLATION_REQUIRED`. An in-process component needs no isolation context.
 *
 * @throws {import("@motion/isolation").IsolationError} `ISOLATION_REQUIRED` when an
 *   out-of-process entry is presented without a valid isolation call context.
 */
export function assertToolHostEntryExecutable(
  entry: ToolHostEntry,
  callContext?: unknown,
): void {
  if (entry.outOfProcess) {
    assertIsolated(callContext);
  }
}

export type { CallContext };
