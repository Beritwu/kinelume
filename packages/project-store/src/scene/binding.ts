// FP52-motion-scene-evaluator §6 item 3: the append-only Shot↔Scene binding.
import type { ProjectStoreConnection } from "../connection.js";
import { isCasHash } from "../cas/hash.js";

export interface BindShotSceneRequest {
  readonly projectId: string;
  readonly shotId: string;
  readonly revisionId: string;
  readonly sceneRef: string;
  readonly sceneVersion: string;
  readonly sceneBytes: number;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly createdAt?: string;
}

export interface ShotSceneBinding {
  readonly id: number;
  readonly projectId: string;
  readonly shotId: string;
  readonly revisionId: string;
  readonly sceneRef: string;
  readonly sceneVersion: string;
  readonly sceneBytes: number;
  readonly createdAt: string;
}

export interface SceneBindingPair {
  readonly shotId: string;
  readonly sceneRef: string;
}

interface BindingRow {
  readonly id: number;
  readonly project_id: string;
  readonly shot_id: string;
  readonly revision_id: string;
  readonly scene_ref: string;
  readonly scene_version: string;
  readonly scene_bytes: number;
  readonly created_at: string;
}

function toBinding(row: BindingRow): ShotSceneBinding {
  return {
    id: row.id,
    projectId: row.project_id,
    shotId: row.shot_id,
    revisionId: row.revision_id,
    sceneRef: row.scene_ref,
    sceneVersion: row.scene_version,
    sceneBytes: row.scene_bytes,
    createdAt: row.created_at,
  };
}

/**
 * INSERT one binding row with `ON CONFLICT DO NOTHING`, on the caller's
 * connection and inside the caller's transaction.
 */
export function bindShotScene(
  connection: ProjectStoreConnection,
  request: BindShotSceneRequest,
): void {
  if (!isCasHash(request.sceneRef)) {
    throw new TypeError(
      `bindShotScene: ${JSON.stringify(request.sceneRef)} is not a "sha256:<64 hex>" ref.`,
    );
  }
  if (!Number.isSafeInteger(request.sceneBytes) || request.sceneBytes <= 0) {
    throw new TypeError("bindShotScene: sceneBytes must be a positive integer.");
  }
  connection.db
    .prepare(
      "INSERT INTO shot_scene_bindings " +
        "(project_id, shot_id, revision_id, scene_ref, scene_version, scene_bytes, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT (project_id, shot_id, revision_id, scene_ref) DO NOTHING",
    )
    .run(
      request.projectId,
      request.shotId,
      request.revisionId,
      request.sceneRef,
      request.sceneVersion,
      request.sceneBytes,
      request.createdAt ?? new Date().toISOString(),
    );
}

/** Read every binding row of one Shot at EXACTLY one revision, in id order. */
export function readShotSceneBindings(
  connection: ProjectStoreConnection,
  projectId: string,
  shotId: string,
  revisionId: string,
): ShotSceneBinding[] {
  const rows = connection.db
    .prepare(
      "SELECT id, project_id, shot_id, revision_id, scene_ref, scene_version, scene_bytes, created_at " +
        "FROM shot_scene_bindings " +
        "WHERE project_id = ? AND shot_id = ? AND revision_id = ? ORDER BY id",
    )
    .all(projectId, shotId, revisionId) as unknown as BindingRow[];
  return rows.map(toBinding);
}

/**
 * Copy the named (shot, sceneRef) bindings from `fromRevisionId` to
 * `toRevisionId`. INSERT-only and idempotent.
 */
export function copySceneBindingsToRevision(
  connection: ProjectStoreConnection,
  projectId: string,
  fromRevisionId: string,
  toRevisionId: string,
  pairs: readonly SceneBindingPair[],
): number {
  const insert = connection.db.prepare(
    "INSERT INTO shot_scene_bindings " +
      "(project_id, shot_id, revision_id, scene_ref, scene_version, scene_bytes, created_at) " +
      "SELECT project_id, shot_id, ?, scene_ref, scene_version, scene_bytes, ? " +
      "FROM shot_scene_bindings " +
      "WHERE project_id = ? AND shot_id = ? AND revision_id = ? AND scene_ref = ? " +
      "ON CONFLICT (project_id, shot_id, revision_id, scene_ref) DO NOTHING",
  );
  const createdAt = new Date().toISOString();
  let copied = 0;
  for (const pair of pairs) {
    const result = insert.run(
      toRevisionId,
      createdAt,
      projectId,
      pair.shotId,
      fromRevisionId,
      pair.sceneRef,
    );
    copied += Number(result.changes);
  }
  return copied;
}
