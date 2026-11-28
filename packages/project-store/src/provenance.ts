// N02-05 provenance-edge recording — data model, writes and read-only queries.
//
// Implements the frozen provenance-edge model of ARCHITECTURE.md §2.3 AI-12
// ("资产→shot→render→composition→final", plus the environment and acceptance
// edges required by docs/research/motion-mcp-arch-review/11-state-cache-dirtygraph.md
// §3.2) and node document §6/§9.
//
// SCOPE BOUNDARY (node §8, ARCHITECTURE.md §8): this module records plain edge
// data and offers read-only traversal. It does NOT implement — and must never
// grow — a Dirty-Graph propagation engine. There is deliberately no function
// that, given a changed edge, decides which downstream nodes need rerendering,
// nor any `needsRerender`-style derived field. `traceLineage` is a pure read
// used by a future Verifier (N06) for provenance tracing and by humans for
// manual inspection (node §6.6).
//
// Endpoint ownership (node §6.1): edges are a single polymorphic table because
// the render/composition/final entities are owned by future nodes (N05/N06). For
// node kinds whose business table already exists (`shot` → `shots`, `asset` →
// `cas_assets`, `acceptance_ref` → `acceptance_refs`) recordEdge enforces
// referential integrity against those tables. Node kinds without a table yet
// (`render_job`/`shot_artifact`/`composition`/`final_artifact`/`renderer_toolchain`)
// are stored as opaque string ids, exactly as node §6.1 requires.
//
// SQLite cannot express a *conditional* foreign key on a polymorphic column
// (`from_node_id` is a shot id for one edge and an acceptance-ref id for
// another), so referential integrity for the existing tables is enforced at the
// write boundary in {@link recordEdge} — the same "immutability by absence of a
// code path" precedent N02-03 uses for `project_revisions` — and the table's
// CHECK constraints enforce the non-referential invariants (node §9 known
// limitation).
import type { ProjectStoreConnection } from "./connection.js";

/** The three edge classes frozen for v1 (node §6.1). */
export const PROVENANCE_EDGE_KINDS = ["data", "environment", "acceptance"] as const;

/** One member of {@link PROVENANCE_EDGE_KINDS}. */
export type ProvenanceEdgeKind = (typeof PROVENANCE_EDGE_KINDS)[number];

/**
 * The full, frozen set of legal `from_node_kind` / `to_node_kind` values
 * (node §9). Future nodes that need a new node kind must extend this list via
 * their own node document and a follow-up migration — they must not write an
 * arbitrary string past this contract.
 */
export const PROVENANCE_NODE_KINDS = [
  "asset",
  "shot",
  "render_job",
  "shot_artifact",
  "composition",
  "final_artifact",
  "renderer_toolchain",
  "acceptance_ref",
  // FP14-frame-materialization-resolver (ACR-FACTORY-FP14-001 §6.3): visual
  // evidence is a first-class provenance node kind. Its node id is the evidence
  // `sha256:` content ref (putEvidence), so an evidence node is content-addressed
  // exactly like an asset node. Widening this closed set for EXISTING databases
  // is migration 011's provenance_edges CHECK rebuild; fresh databases pick it up
  // here because migration 004 interpolates this constant.
  "evidence",
] as const;

/** One member of {@link PROVENANCE_NODE_KINDS}. */
export type ProvenanceNodeKind = (typeof PROVENANCE_NODE_KINDS)[number];

/** Direction of a {@link traceLineage} walk. */
export type LineageDirection = "upstream" | "downstream";

/**
 * A materialized provenance edge (node §9). `rendererVersion` /
 * `toolchainVersion` are populated for `environment` edges (always present and
 * non-empty for them) and omitted otherwise.
 */
export interface ProvenanceEdge {
  readonly id: number;
  readonly edgeKind: ProvenanceEdgeKind;
  readonly fromNodeKind: ProvenanceNodeKind;
  readonly fromNodeId: string;
  readonly toNodeKind: ProvenanceNodeKind;
  readonly toNodeId: string;
  readonly recordedAt: string;
  readonly revisionId: string;
  /** Only on `environment` edges: the actually-executed renderer version. */
  readonly rendererVersion?: string;
  /** Only on `environment` edges: the toolchain version (Node/Chromium/FFmpeg). */
  readonly toolchainVersion?: string;
}

/**
 * Input for {@link recordEdge}. For `edgeKind = "environment"` both
 * `rendererVersion` and `toolchainVersion` are mandatory non-empty strings
 * (node §6.3/§8); for the other edge kinds they must be omitted.
 */
export interface ProvenanceEdgeInput {
  readonly edgeKind: ProvenanceEdgeKind;
  readonly fromNodeKind: ProvenanceNodeKind;
  readonly fromNodeId: string;
  readonly toNodeKind: ProvenanceNodeKind;
  readonly toNodeId: string;
  /** The project revision this edge is recorded against; must exist (FK). */
  readonly revisionId: string;
  readonly rendererVersion?: string;
  readonly toolchainVersion?: string;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly recordedAt?: string;
}

/** Raised when a provenance edge violates a frozen model invariant. */
export class ProvenanceEdgeValidationError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = "ProvenanceEdgeValidationError";
    this.code = code;
  }
}

interface ProvenanceEdgeRow {
  readonly id: number;
  readonly edge_kind: string;
  readonly from_node_kind: string;
  readonly from_node_id: string;
  readonly to_node_kind: string;
  readonly to_node_id: string;
  readonly recorded_at: string;
  readonly revision_id: string;
  readonly renderer_version: string | null;
  readonly toolchain_version: string | null;
}

const SELECT_COLUMNS =
  "SELECT id, edge_kind, from_node_kind, from_node_id, to_node_kind, to_node_id, " +
  "recorded_at, revision_id, renderer_version, toolchain_version FROM provenance_edges";

function rowToEdge(row: ProvenanceEdgeRow): ProvenanceEdge {
  const base = {
    id: row.id,
    edgeKind: row.edge_kind as ProvenanceEdgeKind,
    fromNodeKind: row.from_node_kind as ProvenanceNodeKind,
    fromNodeId: row.from_node_id,
    toNodeKind: row.to_node_kind as ProvenanceNodeKind,
    toNodeId: row.to_node_id,
    recordedAt: row.recorded_at,
    revisionId: row.revision_id,
  };
  // `exactOptionalPropertyTypes` forbids assigning `undefined` to an optional
  // property, so version fields are only present when the column is non-null.
  return row.renderer_version !== null && row.toolchain_version !== null
    ? { ...base, rendererVersion: row.renderer_version, toolchainVersion: row.toolchain_version }
    : base;
}

function assertMember<T extends string>(
  value: string,
  allowed: readonly T[],
  label: string,
): asserts value is T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new ProvenanceEdgeValidationError(
      "invalid_node_kind",
      `${label} must be one of ${allowed.join("/")}; got ${JSON.stringify(value)}.`,
    );
  }
}

function assertNonEmpty(value: string | undefined, label: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ProvenanceEdgeValidationError(
      "missing_required_string",
      `${label} must be a non-empty string.`,
    );
  }
}

function rowExists(
  connection: ProjectStoreConnection,
  sql: string,
  value: string,
): boolean {
  return connection.db.prepare(sql).get(value) !== undefined;
}

/**
 * Enforces referential integrity for node kinds whose business table already
 * exists (node §6.1: `shots` / `cas_assets` / `acceptance_refs`). Kinds owned by
 * future nodes are opaque by design and intentionally not checked.
 */
function assertKnownReferenceExists(
  connection: ProjectStoreConnection,
  kind: ProvenanceNodeKind,
  id: string,
): void {
  switch (kind) {
    case "shot":
      if (!rowExists(connection, "SELECT 1 FROM shots WHERE id = ?", id)) {
        throw new ProvenanceEdgeValidationError(
          "unknown_shot",
          `No shot with id ${JSON.stringify(id)} exists; a "shot" endpoint must reference shots(id).`,
        );
      }
      return;
    case "asset":
      // ACR-FACTORY-FP03-001 §6.3: the `asset` endpoint is widened to also
      // accept a hash that is an admitted renderer document
      // (`renderer_document_admissions.content_hash`), because the executed
      // lineage edge `asset -> render_job` names the FP02 document bytes, which
      // live in the document CAS and are admitted — not necessarily in
      // `cas_assets`. No new node kind and no new edge kind is added.
      if (!rowExists(connection, "SELECT 1 FROM cas_assets WHERE content_hash = ?", id)) {
        if (
          !rowExists(
            connection,
            "SELECT 1 FROM renderer_document_admissions WHERE content_hash = ?",
            id,
          )
        ) {
          throw new ProvenanceEdgeValidationError(
            "unknown_asset",
            `No CAS asset or admitted renderer document with content hash ${JSON.stringify(id)} ` +
              `exists; an "asset" endpoint must reference cas_assets(content_hash) or ` +
              `renderer_document_admissions(content_hash).`,
          );
        }
      }
      return;
    case "acceptance_ref":
      if (!rowExists(connection, "SELECT 1 FROM acceptance_refs WHERE CAST(id AS TEXT) = ?", id)) {
        throw new ProvenanceEdgeValidationError(
          "unknown_acceptance_ref",
          `No acceptance_ref with id ${JSON.stringify(id)} exists; an "acceptance_ref" endpoint ` +
            `must reference acceptance_refs(id).`,
        );
      }
      return;
    default:
      // render_job / shot_artifact / composition / final_artifact /
      // renderer_toolchain: opaque ids, no table exists yet (N05/N06 own them).
      return;
  }
}

function validateEdgeInput(
  connection: ProjectStoreConnection,
  input: ProvenanceEdgeInput,
): void {
  assertMember(input.edgeKind, PROVENANCE_EDGE_KINDS, "edgeKind");
  assertMember(input.fromNodeKind, PROVENANCE_NODE_KINDS, "fromNodeKind");
  assertMember(input.toNodeKind, PROVENANCE_NODE_KINDS, "toNodeKind");
  assertNonEmpty(input.fromNodeId, "fromNodeId");
  assertNonEmpty(input.toNodeId, "toNodeId");
  assertNonEmpty(input.revisionId, "revisionId");

  if (input.edgeKind === "environment") {
    // Node §6.3/§8: renderer+toolchain version are the edge, never optional.
    assertNonEmpty(input.rendererVersion, "rendererVersion (required for environment edges)");
    assertNonEmpty(input.toolchainVersion, "toolchainVersion (required for environment edges)");
  } else if (input.rendererVersion !== undefined || input.toolchainVersion !== undefined) {
    throw new ProvenanceEdgeValidationError(
      "unexpected_version_fields",
      `rendererVersion/toolchainVersion are only valid on "environment" edges, ` +
        `not on a "${input.edgeKind}" edge.`,
    );
  }

  if (input.edgeKind === "acceptance") {
    // Node §6.4: an acceptance edge is acceptance_ref -> shot | final_artifact.
    if (input.fromNodeKind !== "acceptance_ref") {
      throw new ProvenanceEdgeValidationError(
        "invalid_acceptance_edge",
        `An "acceptance" edge must originate at an acceptance_ref node; ` +
          `got fromNodeKind=${JSON.stringify(input.fromNodeKind)}.`,
      );
    }
    if (input.toNodeKind !== "shot" && input.toNodeKind !== "final_artifact") {
      throw new ProvenanceEdgeValidationError(
        "invalid_acceptance_edge",
        `An "acceptance" edge must target a shot or final_artifact node; ` +
          `got toNodeKind=${JSON.stringify(input.toNodeKind)}.`,
      );
    }
  }

  assertKnownReferenceExists(connection, input.fromNodeKind, input.fromNodeId);
  assertKnownReferenceExists(connection, input.toNodeKind, input.toNodeId);
}

/**
 * Appends one provenance edge. `revision_id` is enforced against
 * `project_revisions` by the table's real foreign key; the polymorphic
 * endpoints are validated here (see the module header). Returns the persisted
 * edge.
 */
export function recordEdge(
  connection: ProjectStoreConnection,
  input: ProvenanceEdgeInput,
): ProvenanceEdge {
  validateEdgeInput(connection, input);
  const recordedAt = input.recordedAt ?? new Date().toISOString();

  const result = connection.db
    .prepare(
      "INSERT INTO provenance_edges " +
        "(edge_kind, from_node_kind, from_node_id, to_node_kind, to_node_id, recorded_at, " +
        "revision_id, renderer_version, toolchain_version) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      input.edgeKind,
      input.fromNodeKind,
      input.fromNodeId,
      input.toNodeKind,
      input.toNodeId,
      recordedAt,
      input.revisionId,
      input.rendererVersion ?? null,
      input.toolchainVersion ?? null,
    );

  const edge = getEdgeById(connection, Number(result.lastInsertRowid));
  if (!edge) {
    throw new Error("A provenance edge was inserted but could not be read back.");
  }
  return edge;
}

/** Returns the edge with `id`, or `null` if it does not exist. */
export function getEdgeById(
  connection: ProjectStoreConnection,
  id: number,
): ProvenanceEdge | null {
  const row = connection.db
    .prepare(`${SELECT_COLUMNS} WHERE id = ?`)
    .get(id) as ProvenanceEdgeRow | undefined;
  return row ? rowToEdge(row) : null;
}

/** All edges whose `from` endpoint is exactly `(nodeKind, nodeId)`. */
export function getEdgesFrom(
  connection: ProjectStoreConnection,
  nodeKind: ProvenanceNodeKind,
  nodeId: string,
): ProvenanceEdge[] {
  const rows = connection.db
    .prepare(`${SELECT_COLUMNS} WHERE from_node_kind = ? AND from_node_id = ? ORDER BY id`)
    .all(nodeKind, nodeId) as unknown as ProvenanceEdgeRow[];
  return rows.map(rowToEdge);
}

/** All edges whose `to` endpoint is exactly `(nodeKind, nodeId)`. */
export function getEdgesTo(
  connection: ProjectStoreConnection,
  nodeKind: ProvenanceNodeKind,
  nodeId: string,
): ProvenanceEdge[] {
  const rows = connection.db
    .prepare(`${SELECT_COLUMNS} WHERE to_node_kind = ? AND to_node_id = ? ORDER BY id`)
    .all(nodeKind, nodeId) as unknown as ProvenanceEdgeRow[];
  return rows.map(rowToEdge);
}

/**
 * True when `ref` is a known asset reference: a `cas_assets` row or an admitted
 * renderer document (`renderer_document_admissions`). This is the widened
 * `asset` endpoint test of ACR-FACTORY-FP03-001 §6.3 exposed as a read so the
 * export orchestration can independently resolve a Shot's declared ref before
 * it renders (N05-05-FIX-03 stays a declaration check).
 */
export function isKnownAssetReference(
  connection: ProjectStoreConnection,
  ref: string,
): boolean {
  return (
    rowExists(connection, "SELECT 1 FROM cas_assets WHERE content_hash = ?", ref) ||
    rowExists(
      connection,
      "SELECT 1 FROM renderer_document_admissions WHERE content_hash = ?",
      ref,
    )
  );
}

/**
 * The declared binding lineage of a Shot: every `data` edge `asset -> shot`,
 * ordered by integer id ascending (ACR-FACTORY-FP03-001 §6.3; append-only, so
 * the ordered edge ids are the binding history). Each edge carries the
 * `revision_id` it was recorded against.
 */
export function getShotBindingEdges(
  connection: ProjectStoreConnection,
  shotId: string,
): ProvenanceEdge[] {
  const rows = connection.db
    .prepare(
      `${SELECT_COLUMNS} WHERE edge_kind = 'data' AND from_node_kind = 'asset' ` +
        "AND to_node_kind = 'shot' AND to_node_id = ? ORDER BY id",
    )
    .all(shotId) as unknown as ProvenanceEdgeRow[];
  return rows.map(rowToEdge);
}

/**
 * The executed document lineage of a render: every `data` edge
 * `asset -> render_job`, ordered by integer id ascending. Written by the export
 * orchestration in the same transaction as the receipt edges
 * (ACR-FACTORY-FP03-001 §6.3); its `fromNodeId` is the executed document hash.
 */
export function getExecutedDocumentEdges(
  connection: ProjectStoreConnection,
  renderJobId: string,
): ProvenanceEdge[] {
  const rows = connection.db
    .prepare(
      `${SELECT_COLUMNS} WHERE edge_kind = 'data' AND from_node_kind = 'asset' ` +
        "AND to_node_kind = 'render_job' AND to_node_id = ? ORDER BY id",
    )
    .all(renderJobId) as unknown as ProvenanceEdgeRow[];
  return rows.map(rowToEdge);
}

/**
 * Read-only recursive walk of the edge graph starting at `(nodeKind, nodeId)`.
 *
 * `upstream` follows edges *into* the start node (toward the sources, e.g. from
 * a shot_artifact back to the asset); `downstream` follows edges *out of* the
 * start node. The result is the discovered edge set in breadth-first discovery
 * order (nearest first), cycle-safe.
 *
 * It returns edges only. It carries no propagation/rerender decision field and
 * makes no such decision — see the module header (node §6.6, ARCHITECTURE.md §8).
 */
export function traceLineage(
  connection: ProjectStoreConnection,
  nodeKind: ProvenanceNodeKind,
  nodeId: string,
  direction: LineageDirection,
): ProvenanceEdge[] {
  const visited = new Set<string>();
  const lineage: ProvenanceEdge[] = [];
  const queue: Array<{ kind: ProvenanceNodeKind; id: string }> = [{ kind: nodeKind, id: nodeId }];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) {
      break;
    }
    const key = `${current.kind}\u0000${current.id}`;
    if (visited.has(key)) {
      continue;
    }
    visited.add(key);

    const edges =
      direction === "upstream"
        ? getEdgesTo(connection, current.kind, current.id)
        : getEdgesFrom(connection, current.kind, current.id);

    for (const edge of edges) {
      lineage.push(edge);
      queue.push(
        direction === "upstream"
          ? { kind: edge.fromNodeKind, id: edge.fromNodeId }
          : { kind: edge.toNodeKind, id: edge.toNodeId },
      );
    }
  }

  return lineage;
}
