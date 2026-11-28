// ACR-SCENE-STUDIO-001 (ST-06 / ST-08): Durable Scene edit journal, AI landing base,
// per-shot layer epochs + redo stack, and opId idempotency receipt helpers.
// All writers run on the caller's connection inside the caller's transaction.
import type { ProjectStoreConnection } from "../connection.js";
import { isCasHash } from "../cas/hash.js";

export interface SceneEditJournalRecord {
  readonly seq: number;
  readonly projectId: string;
  readonly shotId: string;
  readonly compositionId: string;
  readonly opId: string;
  readonly actor: "human" | "ai" | "system";
  readonly groupId: string;
  readonly baseRevisionId: string;
  readonly resultRevisionId: string;
  readonly recsJson: string;
  readonly epochsJson: string;
  readonly overriddenJson: string | null;
  readonly undoesOpId: string | null;
  readonly createdAt: string;
}

export interface AppendSceneJournalRequest {
  readonly projectId: string;
  readonly shotId: string;
  readonly compositionId: string;
  readonly opId: string;
  readonly actor: "human" | "ai" | "system";
  readonly groupId: string;
  readonly baseRevisionId: string;
  readonly resultRevisionId: string;
  readonly recsJson: string;
  readonly epochsJson: string;
  readonly overriddenJson?: string | null;
  readonly undoesOpId?: string | null;
  readonly createdAt?: string;
}

interface JournalRow {
  readonly seq: number;
  readonly project_id: string;
  readonly shot_id: string;
  readonly composition_id: string;
  readonly op_id: string;
  readonly actor: "human" | "ai" | "system";
  readonly group_id: string;
  readonly base_revision_id: string;
  readonly result_revision_id: string;
  readonly recs_json: string;
  readonly epochs_json: string;
  readonly overridden_json: string | null;
  readonly undoes_op_id: string | null;
  readonly created_at: string;
}

function toJournalRecord(row: JournalRow): SceneEditJournalRecord {
  return {
    seq: row.seq,
    projectId: row.project_id,
    shotId: row.shot_id,
    compositionId: row.composition_id,
    opId: row.op_id,
    actor: row.actor,
    groupId: row.group_id,
    baseRevisionId: row.base_revision_id,
    resultRevisionId: row.result_revision_id,
    recsJson: row.recs_json,
    epochsJson: row.epochs_json,
    overriddenJson: row.overridden_json,
    undoesOpId: row.undoes_op_id,
    createdAt: row.created_at,
  };
}

export function appendSceneJournalEntry(
  connection: ProjectStoreConnection,
  request: AppendSceneJournalRequest,
): number {
  const result = connection.db
    .prepare(
      "INSERT INTO scene_edit_journal " +
        "(project_id, shot_id, composition_id, op_id, actor, group_id, base_revision_id, result_revision_id, recs_json, epochs_json, overridden_json, undoes_op_id, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      request.projectId,
      request.shotId,
      request.compositionId,
      request.opId,
      request.actor,
      request.groupId,
      request.baseRevisionId,
      request.resultRevisionId,
      request.recsJson,
      request.epochsJson,
      request.overriddenJson ?? null,
      request.undoesOpId ?? null,
      request.createdAt ?? new Date().toISOString(),
    );
  return Number(result.lastInsertRowid);
}

export function listSceneJournalEntries(
  connection: ProjectStoreConnection,
  projectId: string,
  shotId: string,
): SceneEditJournalRecord[] {
  const rows = connection.db
    .prepare(
      "SELECT seq, project_id, shot_id, composition_id, op_id, actor, group_id, base_revision_id, result_revision_id, recs_json, epochs_json, overridden_json, undoes_op_id, created_at " +
        "FROM scene_edit_journal WHERE project_id = ? AND shot_id = ? ORDER BY seq ASC",
    )
    .all(projectId, shotId) as unknown as JournalRow[];
  return rows.map(toJournalRecord);
}

export interface SceneAiBaseRecord {
  readonly projectId: string;
  readonly shotId: string;
  readonly revisionId: string;
  readonly sceneRef: string;
  readonly updatedAt: string;
}

export function upsertSceneAiBase(
  connection: ProjectStoreConnection,
  request: {
    readonly projectId: string;
    readonly shotId: string;
    readonly revisionId: string;
    readonly sceneRef: string;
    readonly updatedAt?: string;
  },
): void {
  if (!isCasHash(request.sceneRef)) {
    throw new TypeError(`upsertSceneAiBase: invalid sceneRef ${request.sceneRef}`);
  }
  connection.db
    .prepare(
      "INSERT INTO scene_ai_bases (project_id, shot_id, revision_id, scene_ref, updated_at) " +
        "VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT (project_id, shot_id) DO UPDATE SET " +
        "revision_id = excluded.revision_id, scene_ref = excluded.scene_ref, updated_at = excluded.updated_at",
    )
    .run(
      request.projectId,
      request.shotId,
      request.revisionId,
      request.sceneRef,
      request.updatedAt ?? new Date().toISOString(),
    );
}

export function readSceneAiBase(
  connection: ProjectStoreConnection,
  projectId: string,
  shotId: string,
): SceneAiBaseRecord | null {
  const row = connection.db
    .prepare(
      "SELECT project_id, shot_id, revision_id, scene_ref, updated_at " +
        "FROM scene_ai_bases WHERE project_id = ? AND shot_id = ?",
    )
    .get(projectId, shotId) as
    | {
        readonly project_id: string;
        readonly shot_id: string;
        readonly revision_id: string;
        readonly scene_ref: string;
        readonly updated_at: string;
      }
    | undefined;
  if (row === undefined) {
    return null;
  }
  return {
    projectId: row.project_id,
    shotId: row.shot_id,
    revisionId: row.revision_id,
    sceneRef: row.scene_ref,
    updatedAt: row.updated_at,
  };
}

export interface SceneShotStateRecord {
  readonly projectId: string;
  readonly shotId: string;
  readonly epochsJson: string;
  readonly redoStackJson: string;
  readonly updatedAt: string;
}

export function upsertSceneShotState(
  connection: ProjectStoreConnection,
  request: {
    readonly projectId: string;
    readonly shotId: string;
    readonly epochsJson: string;
    readonly redoStackJson: string;
    readonly updatedAt?: string;
  },
): void {
  connection.db
    .prepare(
      "INSERT INTO scene_shot_state (project_id, shot_id, epochs_json, redo_stack_json, updated_at) " +
        "VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT (project_id, shot_id) DO UPDATE SET " +
        "epochs_json = excluded.epochs_json, redo_stack_json = excluded.redo_stack_json, updated_at = excluded.updated_at",
    )
    .run(
      request.projectId,
      request.shotId,
      request.epochsJson,
      request.redoStackJson,
      request.updatedAt ?? new Date().toISOString(),
    );
}

export function readSceneShotState(
  connection: ProjectStoreConnection,
  projectId: string,
  shotId: string,
): SceneShotStateRecord | null {
  const row = connection.db
    .prepare(
      "SELECT project_id, shot_id, epochs_json, redo_stack_json, updated_at " +
        "FROM scene_shot_state WHERE project_id = ? AND shot_id = ?",
    )
    .get(projectId, shotId) as
    | {
        readonly project_id: string;
        readonly shot_id: string;
        readonly epochs_json: string;
        readonly redo_stack_json: string;
        readonly updated_at: string;
      }
    | undefined;
  if (row === undefined) {
    return null;
  }
  return {
    projectId: row.project_id,
    shotId: row.shot_id,
    epochsJson: row.epochs_json,
    redoStackJson: row.redo_stack_json,
    updatedAt: row.updated_at,
  };
}

export interface SceneOpReceiptRecord {
  readonly projectId: string;
  readonly opId: string;
  readonly payloadHash: string;
  readonly responseJson: string;
  readonly createdAt: string;
}

export function insertSceneOpReceipt(
  connection: ProjectStoreConnection,
  request: {
    readonly projectId: string;
    readonly opId: string;
    readonly payloadHash: string;
    readonly responseJson: string;
    readonly createdAt?: string;
  },
): void {
  connection.db
    .prepare(
      "INSERT INTO scene_op_receipts (project_id, op_id, payload_hash, response_json, created_at) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(
      request.projectId,
      request.opId,
      request.payloadHash,
      request.responseJson,
      request.createdAt ?? new Date().toISOString(),
    );
}

export function readSceneOpReceipt(
  connection: ProjectStoreConnection,
  projectId: string,
  opId: string,
): SceneOpReceiptRecord | null {
  const row = connection.db
    .prepare(
      "SELECT project_id, op_id, payload_hash, response_json, created_at " +
        "FROM scene_op_receipts WHERE project_id = ? AND op_id = ?",
    )
    .get(projectId, opId) as
    | {
        readonly project_id: string;
        readonly op_id: string;
        readonly payload_hash: string;
        readonly response_json: string;
        readonly created_at: string;
      }
    | undefined;
  if (row === undefined) {
    return null;
  }
  return {
    projectId: row.project_id,
    opId: row.op_id,
    payloadHash: row.payload_hash,
    responseJson: row.response_json,
    createdAt: row.created_at,
  };
}
