// FP14-frame-materialization-resolver — the rebuildable frame index projection
// (ACR-FACTORY-FP14-001 §6.1; node document FP14 §6 item 4 / §10).
//
// `evidence_frame_index` is a DERIVED projection keyed by
// (project, revision, render, frame, view) -> evidence ref. It is NEVER the
// source of truth: `evidence_entries` is. A restart that loses the projection
// (or a corrupted projection) loses nothing, because `rebuildFrameIndex` clears
// and repopulates it from the durable entries. It stores no media bytes.
import type { ProjectStoreConnection } from "../connection.js";

/** The lookup key of one frame-index entry. */
export interface FrameIndexKey {
  readonly projectId: string;
  readonly revisionId: string;
  /** The render identity the frame belongs to (the executed document ref). */
  readonly renderRef: string;
  readonly frameIndex: number;
  readonly view: string;
}

interface FrameIndexRow {
  readonly content_hash: string;
}

/** The evidence refs indexed at exactly `key`, ordered by content hash. */
export function lookupFrameEvidence(
  connection: ProjectStoreConnection,
  key: FrameIndexKey,
): string[] {
  const rows = connection.db
    .prepare(
      "SELECT content_hash FROM evidence_frame_index " +
        "WHERE project_id = ? AND revision_id = ? AND render_ref = ? " +
        "AND frame_index = ? AND view = ? ORDER BY content_hash",
    )
    .all(key.projectId, key.revisionId, key.renderRef, key.frameIndex, key.view) as unknown as FrameIndexRow[];
  return rows.map((row) => row.content_hash);
}

/** The number of rows currently in the frame-index projection. */
export function countFrameIndexRows(connection: ProjectStoreConnection): number {
  const row = connection.db
    .prepare("SELECT COUNT(*) AS count FROM evidence_frame_index")
    .get() as unknown as { count: number };
  return row.count;
}

/**
 * Rebuilds the frame-index projection from the durable evidence entries. Clears
 * the projection and repopulates it in one transaction, so a crash leaves either
 * the old or the new complete projection, never a half-index. Returns the number
 * of rows rebuilt.
 */
export function rebuildFrameIndex(connection: ProjectStoreConnection): number {
  connection.db.exec("BEGIN");
  try {
    connection.db.exec("DELETE FROM evidence_frame_index");
    const result = connection.db
      .prepare(
        "INSERT INTO evidence_frame_index " +
          "(project_id, revision_id, render_ref, frame_index, view, content_hash) " +
          "SELECT project_id, revision_id, executed_document_ref, frame_index, view, content_hash " +
          "FROM evidence_entries",
      )
      .run();
    connection.db.exec("COMMIT");
    return Number(result.changes);
  } catch (error) {
    connection.db.exec("ROLLBACK");
    throw error;
  }
}
