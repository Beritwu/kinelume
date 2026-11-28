// N02-06 Project Command API — read side of the command layer.
//
// Commands must reconstruct the canonical N02-01 Project/Shot document from the
// N02-02 physical schema before they can (a) validate a patch against the full
// Shot document and (b) snapshot a project for `commitRevision`. `@motion/
// project-store` exposes typed primitives only for revisions and provenance
// (N02-03/N02-05); the entity tables created by 001-initial are read here by the
// single writer itself (packages/core), which is the sanctioned writer of
// canonical Project state (ARCHITECTURE.md §2.1 AI-02, §9).
//
// Reconstructs the canonical N02-01 Project/Shot document from the N02-02
// physical schema. `Shot.provenance.parentShotRev` IS persisted (migration 009,
// ACR-FACTORY-FP03-001 §6.4) and is read back here; `provenance.parentRev`
// remains unpersisted and is omitted from the reconstructed document (recorded
// in the Construction Record as a known limitation).
import type { ProjectStoreConnection } from "@motion/project-store";
import { getLatestRevision, getShotBindingEdges } from "@motion/project-store";

import type { TransitionOut } from "../sequence/boundary.js";
import type {
  AcceptanceRefEntity,
  AssetEntity,
  CapabilityInvocationEntity,
  Composition,
  EscapeHatchEntity,
  ProjectEntity,
  RendererBindingEntity,
  ShotEntity,
  ShotProvenance,
  ShotTime,
} from "./types.js";

interface ProjectRow {
  readonly id: string;
  readonly schema_version: string;
  readonly composition_json: string;
  readonly seed: number;
}

interface AssetRow {
  readonly id: string;
  readonly kind: string;
  readonly uri: string | null;
  readonly meta_json: string | null;
}

interface ShotRow {
  readonly id: string;
  readonly order_index: number;
  readonly start_frame: number;
  readonly duration_frames: number;
  readonly parent_shot_rev: string | null;
  readonly transition_out_json: string | null;
  readonly style_binding_json: string | null;
  readonly library_binding_ref: string | null;
}

interface RendererBindingRow {
  readonly renderer_id: string;
  readonly document_kind: string;
  readonly document_ref: string;
  readonly deterministic_json: string | null;
}

interface CapabilityRow {
  readonly capability_id: string;
  readonly version: string;
  readonly instance_id: string | null;
  readonly group_id: string | null;
  readonly seed_policy: string | null;
  readonly params_json: string;
  readonly target: string | null;
  readonly time_json: string | null;
  readonly seed: number | null;
}

interface AcceptanceRow {
  readonly id: number;
  readonly spec_id: string;
  readonly params_json: string | null;
}

interface EscapeHatchRow {
  readonly renderer_id: string;
  readonly document_ref: string;
}

function parseJson(text: string | null): unknown {
  return text === null ? undefined : JSON.parse(text);
}

function readAssets(connection: ProjectStoreConnection, projectId: string): AssetEntity[] {
  const rows = connection.db
    .prepare("SELECT id, kind, uri, meta_json FROM assets WHERE project_id = ? ORDER BY rowid ASC")
    .all(projectId) as unknown as AssetRow[];

  return rows.map((row) => {
    const asset: { id: string; kind: string; uri?: string; meta?: Record<string, unknown> } = {
      id: row.id,
      kind: row.kind,
    };
    if (row.uri !== null) {
      asset.uri = row.uri;
    }
    if (row.meta_json !== null) {
      asset.meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    }
    return asset;
  });
}

function readRendererBinding(
  connection: ProjectStoreConnection,
  shotId: string,
): RendererBindingEntity | null {
  const row = connection.db
    .prepare(
      "SELECT renderer_id, document_kind, document_ref, deterministic_json " +
        "FROM renderer_bindings WHERE shot_id = ?",
    )
    .get(shotId) as unknown as RendererBindingRow | undefined;
  if (!row) {
    return null;
  }
  const binding: {
    rendererId: string;
    document: { kind: string; ref: string };
    deterministic?: { seed?: number; glBackend?: string };
  } = {
    rendererId: row.renderer_id,
    document: { kind: row.document_kind, ref: row.document_ref },
  };
  if (row.deterministic_json !== null) {
    binding.deterministic = parseJson(row.deterministic_json) as {
      seed?: number;
      glBackend?: string;
    };
  }
  return binding;
}

function readCapabilities(
  connection: ProjectStoreConnection,
  shotId: string,
): CapabilityInvocationEntity[] {
  const rows = connection.db
    .prepare(
      "SELECT capability_id, version, instance_id, group_id, seed_policy, params_json, target, time_json, seed " +
        "FROM capability_invocations WHERE shot_id = ? ORDER BY id ASC",
    )
    .all(shotId) as unknown as CapabilityRow[];

  return rows.map((row) => {
    const invocation: {
      capabilityId: string;
      version: string;
      instanceId?: string;
      groupId?: string;
      seedPolicy?: NonNullable<CapabilityInvocationEntity["seedPolicy"]>;
      target?: string;
      params: Record<string, unknown>;
      time?: NonNullable<CapabilityInvocationEntity["time"]>;
      seed?: number;
    } = {
      capabilityId: row.capability_id,
      version: row.version,
      params: JSON.parse(row.params_json) as Record<string, unknown>,
    };
    if (row.instance_id !== null) {
      invocation.instanceId = row.instance_id;
    }
    if (row.group_id !== null) {
      invocation.groupId = row.group_id;
    }
    if (row.seed_policy !== null) {
      invocation.seedPolicy = row.seed_policy as NonNullable<
        CapabilityInvocationEntity["seedPolicy"]
      >;
    }
    if (row.target !== null) {
      invocation.target = row.target;
    }
    if (row.time_json !== null) {
      invocation.time = parseJson(row.time_json) as NonNullable<CapabilityInvocationEntity["time"]>;
    }
    if (row.seed !== null) {
      invocation.seed = row.seed;
    }
    return invocation;
  });
}

function readEscapeHatch(
  connection: ProjectStoreConnection,
  shotId: string,
): EscapeHatchEntity | null {
  const row = connection.db
    .prepare("SELECT renderer_id, document_ref FROM escape_hatches WHERE shot_id = ?")
    .get(shotId) as unknown as EscapeHatchRow | undefined;
  return row ? { rendererId: row.renderer_id, documentRef: row.document_ref } : null;
}

function readAcceptance(
  connection: ProjectStoreConnection,
  shotId: string,
): { readonly entity: AcceptanceRefEntity; readonly rowId: number }[] {
  // Current membership is the join through `shot_acceptance_refs` (migration 005,
  // Finding AF-N02-06-001); `acceptance_refs` also holds append-only historical
  // entities, so a bare `WHERE shot_id = ?` would over-report.
  const rows = connection.db
    .prepare(
      "SELECT ref.id AS id, ref.spec_id AS spec_id, ref.params_json AS params_json " +
        "FROM acceptance_refs AS ref " +
        "JOIN shot_acceptance_refs AS link ON link.acceptance_ref_id = ref.id " +
        "WHERE link.shot_id = ? ORDER BY link.position ASC",
    )
    .all(shotId) as unknown as AcceptanceRow[];

  return rows.map((row) => {
    const ref: { specId: string; params?: Record<string, unknown> } = { specId: row.spec_id };
    if (row.params_json !== null) {
      ref.params = JSON.parse(row.params_json) as Record<string, unknown>;
    }
    return { entity: ref, rowId: row.id };
  });
}

function hydrateShot(connection: ProjectStoreConnection, row: ShotRow): ShotEntity {
  const renderer = readRendererBinding(connection, row.id);
  if (!renderer) {
    throw new Error(
      `@motion/core read-model: shot ${JSON.stringify(row.id)} has no renderer_bindings row; ` +
        `the project store is inconsistent.`,
    );
  }
  const time: ShotTime = {
    startFrame: row.start_frame,
    durationInFrames: row.duration_frames,
  };
  const shot: {
    id: string;
    order: number;
    time: ShotTime;
    renderer: RendererBindingEntity;
    capability?: readonly CapabilityInvocationEntity[];
    escapeHatch?: EscapeHatchEntity;
    acceptance: readonly AcceptanceRefEntity[];
    provenance?: ShotProvenance;
    transitionOut?: TransitionOut;
    styleBinding?: NonNullable<ShotEntity["styleBinding"]>;
    libraryBindingRef?: string;
  } = {
    id: row.id,
    order: row.order_index,
    time,
    renderer,
    acceptance: readAcceptance(connection, row.id).map((entry) => entry.entity),
  };

  const capabilities = readCapabilities(connection, row.id);
  if (capabilities.length > 0) {
    shot.capability = capabilities;
  }
  const escapeHatch = readEscapeHatch(connection, row.id);
  if (escapeHatch) {
    shot.escapeHatch = escapeHatch;
  }
  // ACR-FACTORY-FP03-001 §6.4: the Core-derived binding-history anchor is
  // persisted (migration 009) and read back here. Absent/NULL means the Shot has
  // no recorded rebind (its binding predates the column), so `provenance` is
  // omitted exactly as before.
  if (row.parent_shot_rev !== null) {
    shot.provenance = { parentShotRev: row.parent_shot_rev };
  }
  // FP26 (migration 015): the cross-shot boundary transition is persisted on the
  // outgoing shot and read back here. NULL means the shot has no transitionOut.
  if (row.transition_out_json !== null) {
    shot.transitionOut = JSON.parse(row.transition_out_json) as TransitionOut;
  }
  if (row.style_binding_json != null) {
    shot.styleBinding = JSON.parse(row.style_binding_json) as NonNullable<
      ShotEntity["styleBinding"]
    >;
  }
  // S4 (migration 025): the active canonical library binding document CAS ref.
  if (row.library_binding_ref !== null) {
    shot.libraryBindingRef = row.library_binding_ref;
  }
  return shot;
}

/**
 * The binding history of a Shot: its declared `asset -> shot` lineage edges in
 * ascending id order, each carrying the ref and the revision it was recorded
 * against (ACR-FACTORY-FP03-001 §6.4 "a history query returns the chain of prior
 * bindings"). The current anchor is `Shot.provenance.parentShotRev`, the string
 * form of the id of the edge that immediately preceded the current binding.
 */
export interface ShotBindingHistoryEntry {
  readonly edgeId: number;
  readonly ref: string;
  readonly revisionId: string;
  readonly recordedAt: string;
}

/** Reads the ordered declared binding history of a Shot (see above). */
export function readShotBindingHistory(
  connection: ProjectStoreConnection,
  shotId: string,
): ShotBindingHistoryEntry[] {
  return getShotBindingEdges(connection, shotId).map((edge) => ({
    edgeId: edge.id,
    ref: edge.fromNodeId,
    revisionId: edge.revisionId,
    recordedAt: edge.recordedAt,
  }));
}

/** Reads one Shot document, or `null` when no such shot exists. */
export function readShotEntity(
  connection: ProjectStoreConnection,
  shotId: string,
): ShotEntity | null {
  const row = connection.db
    .prepare(
      "SELECT id, order_index, start_frame, duration_frames, parent_shot_rev, transition_out_json, style_binding_json, library_binding_ref " +
        "FROM shots WHERE id = ?",
    )
    .get(shotId) as unknown as ShotRow | undefined;
  return row ? hydrateShot(connection, row) : null;
}

/** Reads the ordered Shot list of a project. */
export function readShotsForProject(
  connection: ProjectStoreConnection,
  projectId: string,
): ShotEntity[] {
  const rows = connection.db
    .prepare(
      "SELECT id, order_index, start_frame, duration_frames, parent_shot_rev, transition_out_json, style_binding_json, library_binding_ref FROM shots " +
        "WHERE project_id = ? ORDER BY order_index ASC, rowid ASC",
    )
    .all(projectId) as unknown as ShotRow[];
  return rows.map((row) => hydrateShot(connection, row));
}

/** Reconstructs the canonical N02-01 Project + Shots document, or `null`. */
export function readProjectEntity(
  connection: ProjectStoreConnection,
  projectId: string,
): ProjectEntity | null {
  const row = connection.db
    .prepare("SELECT id, schema_version, composition_json, seed FROM projects WHERE id = ?")
    .get(projectId) as unknown as ProjectRow | undefined;
  if (!row) {
    return null;
  }
  return {
    schemaVersion: row.schema_version as "0.1",
    id: row.id,
    composition: JSON.parse(row.composition_json) as Composition,
    seed: row.seed,
    assets: readAssets(connection, projectId),
    shots: readShotsForProject(connection, projectId),
  };
}
/** After a revision switch, the mutable shot tables still describe the last edit. */
export function readCommittedProject(
  connection: ProjectStoreConnection,
  projectId: string,
): ProjectEntity | null {
  const snapshot = getLatestRevision(connection, projectId)?.snapshot;
  if (
    !snapshot ||
    snapshot.id !== projectId ||
    !Array.isArray(snapshot.shots) ||
    !snapshot.composition
  )
    return null;
  return snapshot as unknown as ProjectEntity;
}
