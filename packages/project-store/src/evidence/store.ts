// FP14-frame-materialization-resolver — the evidence CAS class + read-time
// resolver (ACR-FACTORY-FP14-001 §6.1/§6.2; node document FP14 §6 items 1-2/§9).
//
// `putEvidence(project, kind, bytes, binding)` writes the ONE canonical CAS
// object for the bytes (the SAME byte store and canonical path convention as
// every other CAS object — no second store, AI-02/AI-11), creates the
// project-scoped `evidence_entries` binding, the frame-index projection row and
// the evidence provenance edges, and returns the `sha256:` ref.
//
// `resolveEvidence(project, ref)` is the only read-time dereference path. It
// verifies project scope, kind/eligibility, the availability window and the
// bytes (re-hash on every read), and returns a fresh verified copy — or fails
// with EXACTLY ONE of the four approved classes: missing | tampered | expired |
// ineligible. It never falls back to the current head and never leaks existence
// across projects (`missing` covers "exists only for another project").
import type { ProjectStoreConnection } from "../connection.js";
import {
  CasByteStoreError,
  computeContentHash,
  createCasByteStore,
  MAX_CAS_OBJECT_BYTES,
  type CasByteStore,
} from "../cas/byte-store.js";
import { isCasHash } from "../cas/hash.js";
import { isKnownAssetReference } from "../provenance.js";
import { assertEvidenceBinding, bindingView, type EvidenceBinding } from "./binding.js";
import { EvidenceResolveError, EvidenceStoreError } from "./errors.js";
import { isEvidenceKind, type EvidenceKind } from "./kinds.js";
import { DEFAULT_EVIDENCE_TTL_MS } from "./lifecycle.js";
import { recordEvidenceProvenance } from "./provenance.js";

/** Default I-4 byte ceiling for one evidence object (mirrors MAX_CAS_OBJECT_BYTES). */
export const MAX_EVIDENCE_BYTES = MAX_CAS_OBJECT_BYTES;

function assertProjectId(projectId: unknown): asserts projectId is string {
  if (typeof projectId !== "string" || projectId.length === 0) {
    throw new TypeError(`projectId must be a non-empty string, got ${JSON.stringify(projectId)}.`);
  }
}

function projectExists(connection: ProjectStoreConnection, projectId: string): boolean {
  return connection.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId) !== undefined;
}

function shotExists(connection: ProjectStoreConnection, shotId: string): boolean {
  return connection.db.prepare("SELECT 1 FROM shots WHERE id = ?").get(shotId) !== undefined;
}

interface EvidenceEntryRow {
  readonly entry_id: number;
  readonly project_id: string;
  readonly kind: string;
  readonly content_hash: string;
  readonly size_bytes: number;
  readonly reference_eligible: number;
  readonly revision_id: string;
  readonly shot_id: string | null;
  readonly frame_index: number;
  readonly view: string;
  readonly executed_document_ref: string;
  readonly created_at: string;
  readonly expires_at: string | null;
  readonly pinned: number;
}

const SELECT_ENTRY =
  "SELECT entry_id, project_id, kind, content_hash, size_bytes, reference_eligible, " +
  "revision_id, shot_id, frame_index, view, executed_document_ref, created_at, expires_at, pinned " +
  "FROM evidence_entries";

function readEntryRow(
  connection: ProjectStoreConnection,
  projectId: string,
  ref: string,
): EvidenceEntryRow | null {
  const row = connection.db
    .prepare(`${SELECT_ENTRY} WHERE project_id = ? AND content_hash = ?`)
    .get(projectId, ref) as unknown as EvidenceEntryRow | undefined;
  return row ?? null;
}

function rowBinding(row: EvidenceEntryRow): EvidenceBinding {
  const base = {
    revisionId: row.revision_id,
    frameIndex: row.frame_index,
    executedDocumentRef: row.executed_document_ref,
    view: row.view,
  };
  return row.shot_id !== null ? { ...base, shotId: row.shot_id } : base;
}

function rowToRecord(row: EvidenceEntryRow, created: boolean): EvidenceRecord {
  return {
    ref: row.content_hash,
    projectId: row.project_id,
    kind: row.kind as EvidenceKind,
    sizeBytes: row.size_bytes,
    referenceEligible: row.reference_eligible === 1,
    binding: rowBinding(row),
    view: row.view,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    pinned: row.pinned === 1,
    created,
  };
}

/** Input of {@link EvidenceStore.putEvidence}. */
export interface PutEvidenceInput {
  readonly projectId: string;
  /** One of the closed {@link import("./kinds.js").EVIDENCE_KINDS}. */
  readonly kind: EvidenceKind;
  readonly bytes: Uint8Array;
  readonly binding: EvidenceBinding;
  /** AI-06 gate: whether the artifact may be transported for review (FP13/FP15). */
  readonly referenceEligible: boolean;
  /** Referenced entries are not evictable by GC (ACR §6.1). Default false. */
  readonly pinned?: boolean;
  /** TTL in ms from now; `null` means no expiry. Defaults to {@link DEFAULT_EVIDENCE_TTL_MS}. */
  readonly ttlMs?: number | null;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly createdAt?: string;
}

/** The persisted identity of one evidence entry. */
export interface EvidenceRecord {
  readonly ref: string;
  readonly projectId: string;
  readonly kind: EvidenceKind;
  readonly sizeBytes: number;
  readonly referenceEligible: boolean;
  readonly binding: EvidenceBinding;
  readonly view: string;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly pinned: boolean;
  /** True when this call wrote a new entry; false on an idempotent re-put. */
  readonly created: boolean;
}

/** Input of {@link EvidenceStore.retainEvidence}. */
export interface RetainEvidenceInput {
  readonly projectId: string;
  readonly ref: string;
}

/** Result of {@link EvidenceStore.retainEvidence}. */
export interface RetainedEvidenceRecord extends EvidenceRecord {
  /** True when this call transitioned the entry from unpinned/expiring to retained. */
  readonly upgraded: boolean;
}

/** Read purpose: `review` additionally enforces the AI-06 eligibility gate. */
export type EvidenceResolvePurpose = "inspection" | "review";

/** Input of {@link EvidenceStore.resolveEvidence}. */
export interface ResolveEvidenceRequest {
  readonly projectId: string;
  readonly ref: string;
  /** Defaults to `inspection`; `review` rejects a non-eligible artifact. */
  readonly purpose?: EvidenceResolvePurpose;
}

/** A Core-controlled read-only materialization of verified evidence bytes. */
export interface ResolvedEvidence {
  readonly ref: string;
  readonly projectId: string;
  readonly kind: EvidenceKind;
  readonly sizeBytes: number;
  readonly referenceEligible: boolean;
  readonly binding: EvidenceBinding;
  readonly view: string;
  readonly expiresAt: string | null;
  /** A fresh copy of the re-verified bytes; no caller ever learns a CAS path. */
  readonly bytes: Uint8Array;
}

/** Options for {@link createEvidenceStore}. */
export interface EvidenceStoreOptions {
  /** I-4 byte ceiling for one evidence object. Defaults to {@link MAX_EVIDENCE_BYTES}. */
  readonly maxEvidenceBytes?: number;
  /** Injectable clock (epoch ms) for deterministic TTL tests. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Default TTL when `putEvidence` omits one. Defaults to {@link DEFAULT_EVIDENCE_TTL_MS}. */
  readonly defaultTtlMs?: number;
}

/** The evidence CAS class + resolver, bound to one connection and CAS root. */
export interface EvidenceStore {
  readonly casRoot: string;
  /** Writes/admits bytes; returns the sha256 ref. Idempotent after verify-on-write. */
  putEvidence(input: PutEvidenceInput): EvidenceRecord;
  /** The only dereference path; verifies and returns bytes or a classified error. */
  resolveEvidence(request: ResolveEvidenceRequest): ResolvedEvidence;
  /** Explicitly upgrades an evidence entry to retained after verifying CAS bytes. */
  retainEvidence(input: RetainEvidenceInput): RetainedEvidenceRecord;
}

function invalid(message: string): EvidenceStoreError {
  return new EvidenceStoreError("invalid-input", message);
}

/**
 * Maps a byte-store failure on the WRITE path to the matching structured store
 * error. The caller never sees a raw `CasByteStoreError`.
 */
function mapWriteCasError(error: unknown): EvidenceStoreError | null {
  if (!(error instanceof CasByteStoreError)) {
    return null;
  }
  switch (error.code) {
    case "unsafe":
      return new EvidenceStoreError("unsafe", error.message);
    case "hash-mismatch":
      return new EvidenceStoreError("unsafe", error.message);
    case "not-found":
      return new EvidenceStoreError("invalid-input", error.message);
    case "invalid-hash":
      return new EvidenceStoreError("invalid-input", error.message);
  }
}

/**
 * Maps a byte-store failure on the READ path to one of the four approved
 * resolver classes. `unsafe` (a traversal / junction / non-canonical stored
 * path) and `hash-mismatch` are both `tampered`; a vanished object is `missing`.
 */
function mapResolveCasError(
  error: unknown,
  projectId: string,
  ref: string,
): EvidenceResolveError | null {
  if (!(error instanceof CasByteStoreError)) {
    return null;
  }
  switch (error.code) {
    case "not-found":
      return new EvidenceResolveError("missing", error.message, { projectId, ref });
    case "invalid-hash":
      return new EvidenceResolveError("missing", error.message, { projectId, ref });
    case "hash-mismatch":
      return new EvidenceResolveError("tampered", error.message, { projectId, ref });
    case "unsafe":
      return new EvidenceResolveError("tampered", error.message, { projectId, ref });
  }
}

/** A read of one persisted entry (or null), for callers that need the metadata. */
export function readEvidenceEntry(
  connection: ProjectStoreConnection,
  projectId: string,
  ref: string,
): EvidenceRecord | null {
  const row = readEntryRow(connection, projectId, ref);
  return row === null ? null : rowToRecord(row, false);
}

/**
 * FP18-mcp-app-workbench-ui: a bounded, read-only listing of the project's
 * persisted evidence entries for the Workbench projection (newest first). It is
 * a pure read of the migration-011 `evidence_entries` table (no CAS dereference,
 * no bytes, no write) and exposes only admission metadata; it is not a new
 * admission or resolution path. `limit` bounds the projection size (I-4).
 */
export function listEvidenceEntries(
  connection: ProjectStoreConnection,
  projectId: string,
  limit = 100,
): readonly EvidenceRecord[] {
  const bound = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 1000) : 100;
  const rows = connection.db
    .prepare(`${SELECT_ENTRY} WHERE project_id = ? ORDER BY entry_id DESC LIMIT ?`)
    .all(projectId, bound) as unknown as EvidenceEntryRow[];
  return rows.map((row) => rowToRecord(row, false));
}

/**
 * Creates the evidence store over `connection` (the migration 011 tables) and
 * the trusted `casRoot`. This is the only admission API and the only
 * dereference path for inspection evidence.
 */
export function createEvidenceStore(
  connection: ProjectStoreConnection,
  casRoot: string,
  options: EvidenceStoreOptions = {},
): EvidenceStore {
  const byteStore: CasByteStore = createCasByteStore(connection, casRoot);
  const maxEvidenceBytes = options.maxEvidenceBytes ?? MAX_EVIDENCE_BYTES;
  if (!Number.isSafeInteger(maxEvidenceBytes) || maxEvidenceBytes <= 0) {
    throw new TypeError(
      `maxEvidenceBytes must be a positive safe integer, got ${JSON.stringify(options.maxEvidenceBytes)}.`,
    );
  }
  const now = options.now ?? (() => Date.now());
  const defaultTtlMs = options.defaultTtlMs ?? DEFAULT_EVIDENCE_TTL_MS;

  function putEvidence(input: PutEvidenceInput): EvidenceRecord {
    assertProjectId(input.projectId);
    if (!projectExists(connection, input.projectId)) {
      throw new EvidenceStoreError(
        "wrong-project",
        `project ${JSON.stringify(input.projectId)} is not a registered project; refusing to ` +
          "admit evidence for a project that does not exist.",
      );
    }
    if (!isEvidenceKind(input.kind)) {
      throw invalid(`kind must be a known evidence kind, got ${JSON.stringify(input.kind)}.`);
    }
    try {
      assertEvidenceBinding(input.kind, input.binding);
    } catch (error) {
      throw invalid(error instanceof Error ? error.message : String(error));
    }
    if (typeof input.referenceEligible !== "boolean") {
      throw invalid("referenceEligible must be a boolean.");
    }
    if (!(input.bytes instanceof Uint8Array)) {
      throw invalid("bytes must be a Uint8Array of raw evidence bytes.");
    }
    if (input.bytes.byteLength === 0) {
      throw invalid("evidence bytes must be non-empty.");
    }
    if (input.bytes.byteLength > maxEvidenceBytes) {
      throw new EvidenceStoreError(
        "quota-exceeded",
        `evidence exceeds the byte ceiling (I-4): ${input.bytes.byteLength} > ${maxEvidenceBytes}.`,
      );
    }
    // Integrity: evidence must name a real executed document (the edge target) and,
    // when a Shot is named, a real Shot. Fail closed before any byte is written.
    if (!isKnownAssetReference(connection, input.binding.executedDocumentRef)) {
      throw invalid(
        `executedDocumentRef ${JSON.stringify(input.binding.executedDocumentRef)} is not an ` +
          "admitted asset or renderer document; evidence must reference a real executed document.",
      );
    }
    if (input.binding.shotId !== undefined && !shotExists(connection, input.binding.shotId)) {
      throw invalid(
        `binding.shotId ${JSON.stringify(input.binding.shotId)} does not name an existing shot.`,
      );
    }

    const ref = computeContentHash(input.bytes);
    const existing = readEntryRow(connection, input.projectId, ref);
    if (existing !== null) {
      const same =
        existing.kind === input.kind &&
        existing.reference_eligible === (input.referenceEligible ? 1 : 0) &&
        existing.revision_id === input.binding.revisionId &&
        existing.frame_index === input.binding.frameIndex &&
        existing.view === bindingView(input.kind, input.binding) &&
        existing.executed_document_ref === input.binding.executedDocumentRef &&
        (existing.shot_id ?? undefined) === input.binding.shotId;
      if (!same) {
        throw new EvidenceStoreError(
          "conflicting-admission",
          `${ref} is already admitted for project ${JSON.stringify(input.projectId)} with a ` +
            "different kind or binding; refusing to re-admit the same bytes under a second identity.",
        );
      }
      // Idempotent re-put: verify-on-write and reuse the object.
      try {
        byteStore.readObject(ref);
      } catch (error) {
        const mapped = mapWriteCasError(error);
        if (mapped !== null) throw mapped;
        throw error;
      }
      return rowToRecord(existing, false);
    }

    try {
      byteStore.putObject(input.bytes);
    } catch (error) {
      const mapped = mapWriteCasError(error);
      if (mapped !== null) throw mapped;
      throw error;
    }

    const nowMs = now();
    const createdAt = input.createdAt ?? new Date(nowMs).toISOString();
    const ttlMs = input.ttlMs === undefined ? defaultTtlMs : input.ttlMs;
    const expiresAt = ttlMs === null ? null : new Date(nowMs + ttlMs).toISOString();
    const view = bindingView(input.kind, input.binding);

    connection.db.exec("BEGIN");
    try {
      connection.db
        .prepare(
          "INSERT INTO evidence_entries " +
            "(project_id, kind, content_hash, size_bytes, reference_eligible, revision_id, " +
            "shot_id, frame_index, view, executed_document_ref, created_at, expires_at, pinned) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          input.projectId,
          input.kind,
          ref,
          input.bytes.byteLength,
          input.referenceEligible ? 1 : 0,
          input.binding.revisionId,
          input.binding.shotId ?? null,
          input.binding.frameIndex,
          view,
          input.binding.executedDocumentRef,
          createdAt,
          expiresAt,
          input.pinned === true ? 1 : 0,
        );
      connection.db
        .prepare(
          "INSERT OR IGNORE INTO evidence_frame_index " +
            "(project_id, revision_id, render_ref, frame_index, view, content_hash) " +
            "VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          input.projectId,
          input.binding.revisionId,
          input.binding.executedDocumentRef,
          input.binding.frameIndex,
          view,
          ref,
        );
      recordEvidenceProvenance(connection, {
        projectId: input.projectId,
        ref,
        kind: input.kind,
        binding: input.binding,
        recordedAt: createdAt,
      });
      connection.db.exec("COMMIT");
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }

    const created = readEntryRow(connection, input.projectId, ref);
    if (created === null) {
      throw new Error(`internal error: evidence entry for ${ref} vanished after write.`);
    }
    return rowToRecord(created, true);
  }

  function resolveEvidence(request: ResolveEvidenceRequest): ResolvedEvidence {
    const purpose: EvidenceResolvePurpose = request.purpose ?? "inspection";
    if (!isCasHash(request.ref)) {
      throw new EvidenceResolveError(
        "missing",
        `${JSON.stringify(request.ref)} is not a "sha256:<64 lowercase hex>" content handle, so ` +
          "no evidence can be found for it.",
        { projectId: request.projectId, ref: String(request.ref) },
      );
    }
    const projectId = request.projectId;
    if (typeof projectId !== "string" || projectId.length === 0) {
      throw new EvidenceResolveError("missing", "projectId must be a non-empty string.", {
        ref: request.ref,
      });
    }
    if (!projectExists(connection, projectId)) {
      throw new EvidenceResolveError(
        "missing",
        `project ${JSON.stringify(projectId)} is not registered; no evidence can be resolved.`,
        { projectId, ref: request.ref },
      );
    }
    const row = readEntryRow(connection, projectId, request.ref);
    if (row === null) {
      // Never distinguishes "another project owns it" from "nothing owns it".
      throw new EvidenceResolveError(
        "missing",
        `no evidence entry for project ${JSON.stringify(projectId)} and ${request.ref}.`,
        { projectId, ref: request.ref },
      );
    }
    if (purpose === "review" && row.reference_eligible !== 1) {
      throw new EvidenceResolveError(
        "ineligible",
        `${request.ref} is not reference_eligible (it was not produced from the executed ` +
          "document), so it cannot be used for review.",
        { projectId, ref: request.ref },
      );
    }
    if (row.pinned !== 1 && row.expires_at !== null) {
      const expiresAtMs = Date.parse(row.expires_at);
      if (Number.isFinite(expiresAtMs) && now() >= expiresAtMs) {
        throw new EvidenceResolveError(
          "expired",
          `${request.ref} expired at ${row.expires_at} and is no longer resolvable.`,
          { projectId, ref: request.ref },
        );
      }
    }

    let bytes: Uint8Array;
    try {
      bytes = byteStore.readObject(request.ref);
    } catch (error) {
      const mapped = mapResolveCasError(error, projectId, request.ref);
      if (mapped !== null) throw mapped;
      throw error;
    }
    if (bytes.byteLength !== row.size_bytes) {
      throw new EvidenceResolveError(
        "tampered",
        `${request.ref} is ${bytes.byteLength} bytes on disk but the evidence entry records ` +
          `${row.size_bytes}; refusing to serve inconsistent bytes.`,
        { projectId, ref: request.ref },
      );
    }

    return {
      ref: request.ref,
      projectId,
      kind: row.kind as EvidenceKind,
      sizeBytes: bytes.byteLength,
      referenceEligible: row.reference_eligible === 1,
      binding: rowBinding(row),
      view: row.view,
      expiresAt: row.expires_at,
      bytes,
    };
  }

  function retainEvidence(input: RetainEvidenceInput): RetainedEvidenceRecord {
    assertProjectId(input.projectId);
    if (!isCasHash(input.ref)) {
      throw new EvidenceResolveError(
        "missing",
        `${JSON.stringify(input.ref)} is not a "sha256:<64 lowercase hex>" content handle.`,
        { projectId: input.projectId, ref: String(input.ref) },
      );
    }
    if (!projectExists(connection, input.projectId)) {
      throw new EvidenceResolveError(
        "missing",
        `project ${JSON.stringify(input.projectId)} is not registered.`,
        { projectId: input.projectId, ref: input.ref },
      );
    }
    const row = readEntryRow(connection, input.projectId, input.ref);
    if (row === null) {
      throw new EvidenceResolveError(
        "missing",
        `no evidence entry for project ${JSON.stringify(input.projectId)} and ${input.ref}.`,
        { projectId: input.projectId, ref: input.ref },
      );
    }
    // Verify physical bytes exist and re-hash cleanly BEFORE upgrading metadata.
    let bytes: Uint8Array;
    try {
      bytes = byteStore.readObject(input.ref);
    } catch (error) {
      const mapped = mapResolveCasError(error, input.projectId, input.ref);
      if (mapped !== null) throw mapped;
      throw error;
    }
    if (bytes.byteLength !== row.size_bytes) {
      throw new EvidenceResolveError(
        "tampered",
        `${input.ref} is ${bytes.byteLength} bytes on disk but evidence entry records ${row.size_bytes}.`,
        { projectId: input.projectId, ref: input.ref },
      );
    }
    const alreadyRetained = row.pinned === 1 && row.expires_at === null;
    if (!alreadyRetained) {
      connection.db
        .prepare("UPDATE evidence_entries SET pinned = 1, expires_at = NULL WHERE entry_id = ?")
        .run(row.entry_id);
    }
    const updated = readEntryRow(connection, input.projectId, input.ref);
    if (updated === null) {
      throw new Error(`internal error: evidence entry for ${input.ref} vanished after retain.`);
    }
    return { ...rowToRecord(updated, false), upgraded: !alreadyRetained };
  }

  return { casRoot, putEvidence, resolveEvidence, retainEvidence };
}
