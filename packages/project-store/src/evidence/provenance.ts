// FP14-frame-materialization-resolver — evidence provenance edges
// (ACR-FACTORY-FP14-001 §6.3; node document FP14 §6 item 3 / §9).
//
// The new `evidence` node kind (id = the evidence content ref) is linked to the
// executed document and (when known) to the Shot, on `data` edges. Reusing the
// frozen `data` edge kind means NO new edge kind is introduced; only the closed
// node-kind set grows by one (migration 011 rebuilds the provenance_edges CHECK
// to admit it for existing databases). The Shot revision R travels on every
// edge's `revision_id`; the frame index N and the executed document ref travel
// on the evidence binding (returned by the resolver) and the frame-index
// projection. `evidence → asset` references the executed document, which FP03
// already widens the `asset` endpoint to accept (an admitted renderer document);
// this is why an evidence entry can only be written against an admitted
// executed document (see `putEvidence`).
import type { ProjectStoreConnection } from "../connection.js";
import { getEdgesFrom, recordEdge, type ProvenanceEdge } from "../provenance.js";
import type { EvidenceBinding } from "./binding.js";
import type { EvidenceKind } from "./kinds.js";

/** Input of {@link recordEvidenceProvenance}. */
export interface EvidenceProvenanceInput {
  readonly projectId: string;
  /** The evidence content ref (the `evidence` node id). */
  readonly ref: string;
  readonly kind: EvidenceKind;
  readonly binding: EvidenceBinding;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly recordedAt?: string;
}

/**
 * Writes the evidence provenance edges for one entry:
 *
 *   * `evidence → asset` (executed document ref) — always;
 *   * `evidence → shot` (shot id) — only when the binding names a Shot.
 *
 * Both are `data` edges carrying `binding.revisionId` (R). `retarget` refused:
 * the endpoints are validated by `recordEdge` (the executed document must be an
 * admitted asset/document; the Shot must exist), so an edge always points at a
 * real target. Returns the persisted edges in write order.
 */
export function recordEvidenceProvenance(
  connection: ProjectStoreConnection,
  input: EvidenceProvenanceInput,
): ProvenanceEdge[] {
  const edges: ProvenanceEdge[] = [];

  edges.push(
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "evidence",
      fromNodeId: input.ref,
      toNodeKind: "asset",
      toNodeId: input.binding.executedDocumentRef,
      revisionId: input.binding.revisionId,
      ...(input.recordedAt !== undefined ? { recordedAt: input.recordedAt } : {}),
    }),
  );

  if (input.binding.shotId !== undefined) {
    edges.push(
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "evidence",
        fromNodeId: input.ref,
        toNodeKind: "shot",
        toNodeId: input.binding.shotId,
        revisionId: input.binding.revisionId,
        ...(input.recordedAt !== undefined ? { recordedAt: input.recordedAt } : {}),
      }),
    );
  }

  return edges;
}

/**
 * The outbound provenance edges of one evidence node (the executed-document and
 * Shot links). Read-only; an empty array when the ref is not an evidence node.
 */
export function getEvidenceProvenance(
  connection: ProjectStoreConnection,
  ref: string,
): ProvenanceEdge[] {
  return getEdgesFrom(connection, "evidence", ref);
}
