// ACR-001 project-head storage primitives.
//
// Authorized by docs/construction/architecture-changes/ACR-001.md §6 (APPROVED).
// N02-03 models revisions as an append-only, content-addressed parent chain with
// a *derived* head; that has no representation for AI-16's `rollback` ("project
// pointer returns to the old revision, no reverse replay"). Migration
// 006-project-heads adds the mutable `project_heads` pointer, and this module is
// its typed read/write surface.
//
// This module is deliberately separate from `revisions.ts`: the append-only
// revision module keeps its no-update/no-delete property (N02-03 §8), while the
// head pointer is the one piece of mutable N02 state. It is a low-level storage
// primitive; the single-writer Command API (`@motion/core`) is the only caller
// that turns it into user-visible commands (ARCHITECTURE.md §2.1 AI-02).
import type { ProjectStoreConnection } from "./connection.js";

/** One mutable project-head row, materialized as a typed record. */
export interface ProjectHeadRecord {
  readonly projectId: string;
  /** The revision the project currently points at. */
  readonly revisionId: string;
  readonly updatedAt: string;
}

/** Input for the head upsert; the revision must already exist (FK). */
export interface UpsertProjectHeadInput {
  readonly projectId: string;
  readonly revisionId: string;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly updatedAt?: string;
}

interface ProjectHeadRow {
  readonly project_id: string;
  readonly revision_id: string;
  readonly updated_at: string;
}

function rowToRecord(row: ProjectHeadRow): ProjectHeadRecord {
  return {
    projectId: row.project_id,
    revisionId: row.revision_id,
    updatedAt: row.updated_at,
  };
}

/** Returns the head for `projectId`, or `null` if the project has no head. */
export function getProjectHead(
  connection: ProjectStoreConnection,
  projectId: string,
): ProjectHeadRecord | null {
  const row = connection.db
    .prepare(
      "SELECT project_id, revision_id, updated_at FROM project_heads WHERE project_id = ?",
    )
    .get(projectId) as ProjectHeadRow | undefined;
  return row ? rowToRecord(row) : null;
}

/**
 * Inserts or moves the head of `projectId` to `revisionId`. This is the single
 * pointer switch behind AI-16 `rollback` (no reverse replay, no content
 * re-insertion). `revision_id` is enforced by the table's foreign key; missing
 * projects/revisions surface as a SQLite FOREIGN KEY error.
 */
export function upsertProjectHead(
  connection: ProjectStoreConnection,
  input: UpsertProjectHeadInput,
): ProjectHeadRecord {
  const updatedAt = input.updatedAt ?? new Date().toISOString();
  connection.db
    .prepare(
      "INSERT INTO project_heads (project_id, revision_id, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(project_id) DO UPDATE SET " +
        "revision_id = excluded.revision_id, updated_at = excluded.updated_at",
    )
    .run(input.projectId, input.revisionId, updatedAt);

  const record = getProjectHead(connection, input.projectId);
  if (!record) {
    throw new Error(
      `Project head for ${JSON.stringify(input.projectId)} was upserted but could not be read back.`,
    );
  }
  return record;
}
