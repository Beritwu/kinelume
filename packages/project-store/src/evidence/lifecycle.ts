// FP14-frame-materialization-resolver — evidence TTL / GC policy
// (ACR-FACTORY-FP14-001 §6.1; ARCHITECTURE.md §3 I-11; node document FP14 §6 item 1).
//
// I-11 requires a TTL/GC lifecycle so a long-running process cannot accumulate
// disk without bound. An evidence entry's `expires_at` is absolute (NULL = no
// TTL). A `pinned` entry is referenced by a review artifact and is NEVER
// evictable (ACR §6.1 "referenced entries are not evictable"). GC removes only
// the METADATA of an expired, unpinned entry (its evidence row and frame-index
// projection rows); the content-addressed bytes are write-once and retained
// (ACR §8 rollback: "tables and write-once objects are retained"), never
// deleted here.
import type { ProjectStoreConnection } from "../connection.js";

/** Default evidence retention when a caller does not supply a TTL: 7 days. */
export const DEFAULT_EVIDENCE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** One expired, evictable evidence entry. */
export interface ExpiredEvidenceEntry {
  readonly entryId: number;
  readonly ref: string;
  readonly projectId: string;
  readonly expiresAtMs: number;
}

function assertFiniteNonNegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${label} must be a finite non-negative number, got ${String(value)}`);
  }
}

/** Whether an absolute expiry (epoch ms, or NULL for no TTL) is reached at `nowMs`. */
export function isEvidenceEntryExpired(expiresAtMs: number | null, nowMs: number): boolean {
  assertFiniteNonNegative(nowMs, "nowMs");
  if (expiresAtMs === null) {
    return false;
  }
  assertFiniteNonNegative(expiresAtMs, "expiresAtMs");
  return nowMs >= expiresAtMs;
}

interface ExpiryRow {
  readonly entry_id: number;
  readonly content_hash: string;
  readonly project_id: string;
  readonly expires_at: string;
}

/**
 * The expired, evictable entries at `nowMs`: expired AND not pinned. Sorted by
 * entry id for deterministic GC. Pure with respect to the clock (it is passed).
 */
export function selectExpiredEvidenceEntries(
  connection: ProjectStoreConnection,
  nowMs: number,
): ExpiredEvidenceEntry[] {
  assertFiniteNonNegative(nowMs, "nowMs");
  const rows = connection.db
    .prepare(
      "SELECT entry_id, content_hash, project_id, expires_at FROM evidence_entries " +
        "WHERE expires_at IS NOT NULL AND pinned = 0 ORDER BY entry_id",
    )
    .all() as unknown as ExpiryRow[];

  const expired: ExpiredEvidenceEntry[] = [];
  for (const row of rows) {
    const expiresAtMs = Date.parse(row.expires_at);
    if (Number.isFinite(expiresAtMs) && isEvidenceEntryExpired(expiresAtMs, nowMs)) {
      expired.push({
        entryId: row.entry_id,
        ref: row.content_hash,
        projectId: row.project_id,
        expiresAtMs,
      });
    }
  }
  return expired;
}

/**
 * Garbage-collects expired, unpinned evidence metadata: removes each such entry
 * row and its frame-index projection rows in one transaction. Returns the number
 * of entries evicted. Pinned entries and live entries are untouched. The
 * physical CAS bytes are never deleted here (write-once retention).
 */
export function gcEvidence(connection: ProjectStoreConnection, nowMs: number): number {
  const expired = selectExpiredEvidenceEntries(connection, nowMs);
  if (expired.length === 0) {
    return 0;
  }
  connection.db.exec("BEGIN");
  try {
    const deleteIndex = connection.db.prepare(
      "DELETE FROM evidence_frame_index WHERE project_id = ? AND content_hash = ?",
    );
    const deleteEntry = connection.db.prepare("DELETE FROM evidence_entries WHERE entry_id = ?");
    for (const entry of expired) {
      deleteIndex.run(entry.projectId, entry.ref);
      deleteEntry.run(entry.entryId);
    }
    connection.db.exec("COMMIT");
    return expired.length;
  } catch (error) {
    connection.db.exec("ROLLBACK");
    throw error;
  }
}
