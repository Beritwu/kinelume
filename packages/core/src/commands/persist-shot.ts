// N02-06 Project Command API — Shot persistence helpers (node §6).
//
// The physical Shot is spread across the 001-initial tables (`shots`,
// `renderer_bindings`, `capability_invocations`, `escape_hatches`,
// `acceptance_refs`). `createShot` and `updateShot` share these row-level writers
// so the column mapping stays in one place; both callers wrap them in the write
// transaction opened by their command.
import type { ProjectStoreConnection } from "@motion/project-store";
import { isKnownAssetReference, recordEdge, registerBrandKit } from "@motion/project-store";

import type {
  AcceptanceRefEntity,
  CapabilityInvocationEntity,
  EscapeHatchEntity,
  RendererBindingEntity,
  ShotEntity,
} from "./types.js";

export function insertShotsRow(
  connection: ProjectStoreConnection,
  projectId: string,
  shot: ShotEntity,
): void {
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames, transition_out_json, style_binding_json, library_binding_ref) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      shot.id,
      projectId,
      shot.order,
      shot.time.startFrame,
      shot.time.durationInFrames,
      shot.transitionOut !== undefined ? JSON.stringify(shot.transitionOut) : null,
      shot.styleBinding === undefined ? null : JSON.stringify(shot.styleBinding),
      shot.libraryBindingRef ?? null,
    );
  if (shot.styleBinding?.brand) registerBrandKit(connection, projectId, shot.styleBinding.brand);
}

export function insertRendererBindingRow(
  connection: ProjectStoreConnection,
  shotId: string,
  renderer: RendererBindingEntity,
): void {
  connection.db
    .prepare(
      "INSERT INTO renderer_bindings " +
        "(shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(
      shotId,
      renderer.rendererId,
      renderer.document.kind,
      renderer.document.ref,
      renderer.deterministic !== undefined ? JSON.stringify(renderer.deterministic) : null,
    );
}

export function insertCapabilityRows(
  connection: ProjectStoreConnection,
  shotId: string,
  capabilities: readonly CapabilityInvocationEntity[],
): void {
  const statement = connection.db.prepare(
    "INSERT INTO capability_invocations " +
      "(shot_id, capability_id, version, instance_id, group_id, seed_policy, params_json, target, time_json, seed) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const capability of capabilities) {
    statement.run(
      shotId,
      capability.capabilityId,
      capability.version,
      capability.instanceId ?? null,
      capability.groupId ?? null,
      capability.seedPolicy ?? null,
      JSON.stringify(capability.params),
      capability.target ?? null,
      capability.time !== undefined ? JSON.stringify(capability.time) : null,
      capability.seed ?? null,
    );
  }
}

export function insertEscapeHatchRow(
  connection: ProjectStoreConnection,
  shotId: string,
  escapeHatch: EscapeHatchEntity,
): void {
  connection.db
    .prepare("INSERT INTO escape_hatches (shot_id, renderer_id, document_ref) VALUES (?, ?, ?)")
    .run(shotId, escapeHatch.rendererId, escapeHatch.documentRef);
}

/**
 * Inserts acceptance-ref *entities* and links them as the Shot's current
 * acceptance set, returning the new integer entity ids in input order.
 *
 * Entities are append-only (Finding AF-N02-06-001): this never deletes or reuses
 * an `acceptance_refs` row, so a historical provenance edge pointing at an older
 * entity keeps resolving to that same entity identity. Current membership lives
 * in `shot_acceptance_refs` (migration 005) and is replaced by
 * {@link clearShotAcceptanceLinks} before re-inserting.
 */
export function insertAcceptanceRows(
  connection: ProjectStoreConnection,
  shotId: string,
  acceptance: readonly AcceptanceRefEntity[],
): number[] {
  const entityStatement = connection.db.prepare(
    "INSERT INTO acceptance_refs (shot_id, spec_id, params_json) VALUES (?, ?, ?)",
  );
  const linkStatement = connection.db.prepare(
    "INSERT INTO shot_acceptance_refs (shot_id, acceptance_ref_id, position) VALUES (?, ?, ?)",
  );
  const ids: number[] = [];
  for (const [position, ref] of acceptance.entries()) {
    const result = entityStatement.run(
      shotId,
      ref.specId,
      ref.params !== undefined ? JSON.stringify(ref.params) : null,
    );
    const id = Number(result.lastInsertRowid);
    ids.push(id);
    linkStatement.run(shotId, id, position);
  }
  return ids;
}

/**
 * Drops only the Shot's *current* acceptance membership. The underlying
 * `acceptance_refs` entity rows are intentionally left intact so historical
 * acceptance edges stay resolvable (Finding AF-N02-06-001, append-only history).
 */
export function clearShotAcceptanceLinks(connection: ProjectStoreConnection, shotId: string): void {
  connection.db.prepare("DELETE FROM shot_acceptance_refs WHERE shot_id = ?").run(shotId);
}

/**
 * Records the provenance edges implied by a Shot write (node §6 `createShot`):
 *   * `acceptance_ref → shot` for every acceptance ref (edge kind "acceptance");
 *   * `asset → shot` when `renderer.document.ref` resolves to a known asset
 *     reference (edge kind "data").
 *
 * ACR-FACTORY-FP03-001 §6.3: "known asset reference" is widened to a `cas_assets`
 * row OR an admitted renderer document (`renderer_document_admissions`), so a
 * Shot bound to an admitted document records its declared lineage at creation —
 * not only at rebind.
 *
 * `revisionId` must already exist; the current chain tip of the owning project is
 * the revision the edges are recorded against.
 */
export function recordShotProvenanceEdges(
  connection: ProjectStoreConnection,
  shot: ShotEntity,
  acceptanceRowIds: readonly number[],
  revisionId: string,
): void {
  for (const rowId of acceptanceRowIds) {
    recordEdge(connection, {
      edgeKind: "acceptance",
      fromNodeKind: "acceptance_ref",
      fromNodeId: String(rowId),
      toNodeKind: "shot",
      toNodeId: shot.id,
      revisionId,
    });
  }

  const documentRef = shot.renderer.document.ref;
  if (isKnownAssetReference(connection, documentRef)) {
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "asset",
      fromNodeId: documentRef,
      toNodeKind: "shot",
      toNodeId: shot.id,
      revisionId,
    });
  }
}
