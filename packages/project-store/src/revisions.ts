// N02-03 project store revision model — storage, linking and query.
//
// Implements node document §6.3/§6.4 and the §9 interfaces. A revision is an
// immutable, content-addressed snapshot of a whole Project + Shots document
// (N02-01 structure), linked into a parent/child chain per project.
//
// Invariant (node §8): `project_revisions` is append-only. This module exposes
// only an INSERT path (`insertRevision`) plus read queries; it deliberately has
// no update/delete/mutate function. SQLite itself cannot forbid a raw SQL
// UPDATE, so immutability is guaranteed by the absence of a code path, not by a
// DB constraint (documented in the Construction Record and the N02-03 proof).
//
// ACR-001 / N02-EXT-01 (APPROVED WITH AMENDMENT): the canonical current head is
// the mutable `project_heads` pointer (migration 006), not a derivation over the
// immutable chain. Appending a revision therefore advances the head to it
// (`upsertProjectHead`), and `getLatestRevision` reads that pointer. The
// chain-derived tip query (`listRevisionHistory`) remains for history/backfill
// inspection only. `project_revisions` rows, hashes and parent links are
// unchanged.
//
// This node does NOT implement the command entry point or request validation
// that triggers a revision (that is N02-06); `insertRevision` is a low-level
// storage primitive intended to be called by that command layer.
//
// FP23-audio-document-model extension (ACR-FACTORY-FP23-001 section 6 item 2):
// `insertRevision` accepts an optional `audioDocumentRef` and persists it on the
// revision row (`audio_document_ref`, migration 013) while folding it into the
// revision content address (`computeRevisionId`). With no ref the revision id is
// exactly `computeSnapshotHash(snapshot)` as before, so the N02-03 contract is
// unchanged for audio-free revisions.
import type { ProjectStoreConnection } from "./connection.js";
import {
  canonicalizeProjectSnapshot,
  computeSnapshotHash,
  type ProjectSnapshot,
} from "./canonical-serialize.js";
import { getProjectHead, upsertProjectHead } from "./project-heads.js";
import { createHash } from "node:crypto";

/** One immutable revision row, materialized as a typed record. */
export interface RevisionRecord {
  /** Content address of `snapshot`, `sha256:<64 hex>`. */
  readonly revisionId: string;
  readonly projectId: string;
  /** Parent revision id, or `null` for a project's first revision. */
  readonly parentRevisionId: string | null;
  /** The full Project + Shots snapshot this revision captured. */
  readonly snapshot: ProjectSnapshot;
  readonly createdAt: string;
}

/** Input for the low-level append primitive; consumed by N02-06's command API. */
export interface InsertRevisionInput {
  readonly projectId: string;
  readonly snapshot: ProjectSnapshot;
  /** Omit or `null` for a project's first revision; otherwise an existing id. */
  readonly parentRevisionId?: string | null;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly createdAt?: string;
  /**
   * FP23-audio-document-model (ACR-FACTORY-FP23-001 section 6 item 2): the
   * `sha256:` CAS ref of the AudioDocument this revision references. When
   * present, the ref is persisted on the revision row (`audio_document_ref`,
   * migration 013) AND folded into the revision content address, so an audio
   * edit yields a distinct revision that an AI-16 rollback can restore.
   */
  readonly audioDocumentRef?: string | null;
  /**
   * FP25-caption-track (ACR-FACTORY-FP25-001 section 6 item 2): the `sha256:`
   * CAS ref of the CaptionTrack this revision references. When present, the ref
   * is persisted on the revision row (`caption_track_ref`, migration 016) AND
   * folded into the revision content address, so a caption edit yields a distinct
   * revision that an AI-16 rollback can restore.
   */
  readonly captionTrackRef?: string | null;
}

/**
 * Domain separator for an audio-document revision address. Kept distinct from a
 * bare snapshot hash so an audio revision's id can never collide with a
 * snapshot-only revision's id.
 */
const AUDIO_REVISION_DOMAIN = "motion.audio-document-revision.v1";

/**
 * Domain separator for a caption-track revision address (FP25). Distinct from
 * both the snapshot hash and the audio domain, so a caption revision's id can
 * never collide with either.
 */
const CAPTION_REVISION_DOMAIN = "motion.caption-track-revision.v1";

/**
 * Content address of a revision. With no attached boundary document this is
 * exactly N02-03's `computeSnapshotHash(snapshot)` (unchanged contract). When an
 * AudioDocument ref is attached (audio-only) the address commits to that ref with
 * FP23's exact domain, so the FP23 ids are unchanged. When a CaptionTrack ref is
 * attached (FP25) the address additionally commits to it under a distinct domain.
 */
export function computeRevisionId(
  snapshot: unknown,
  audioDocumentRef: string | null = null,
  captionTrackRef: string | null = null,
): string {
  if (audioDocumentRef === null && captionTrackRef === null) {
    return computeSnapshotHash(snapshot);
  }
  if (captionTrackRef === null) {
    const digest = createHash("sha256")
      .update(`${AUDIO_REVISION_DOMAIN}\n${audioDocumentRef}\n${canonicalizeProjectSnapshot(snapshot)}`, "utf8")
      .digest("hex");
    return `sha256:${digest}`;
  }
  const digest = createHash("sha256")
    .update(
      `${CAPTION_REVISION_DOMAIN}\n${captionTrackRef}\n${audioDocumentRef ?? ""}\n` +
        `${canonicalizeProjectSnapshot(snapshot)}`,
      "utf8",
    )
    .digest("hex");
  return `sha256:${digest}`;
}

interface RevisionRow {
  readonly revision_id: string;
  readonly project_id: string;
  readonly parent_revision_id: string | null;
  readonly snapshot_json: string;
  readonly created_at: string;
}

const SELECT_COLUMNS =
  "SELECT revision_id, project_id, parent_revision_id, snapshot_json, created_at FROM project_revisions";

function rowToRecord(row: RevisionRow): RevisionRecord {
  return {
    revisionId: row.revision_id,
    projectId: row.project_id,
    parentRevisionId: row.parent_revision_id,
    snapshot: JSON.parse(row.snapshot_json) as ProjectSnapshot,
    createdAt: row.created_at,
  };
}

/**
 * Appends a revision and advances the project's canonical head pointer to it.
 * The id is the canonical snapshot hash, so writing the same snapshot twice is a
 * primary-key collision (content addressing), not a silent duplicate.
 * `parent_revision_id` is enforced by the table's foreign key; the head upsert is
 * enforced by `project_heads`' foreign keys. Both writes must run inside the
 * caller's transaction (the N02-06 command layer wraps them).
 */
export function insertRevision(
  connection: ProjectStoreConnection,
  input: InsertRevisionInput,
): RevisionRecord {
  const audioDocumentRef = input.audioDocumentRef ?? null;
  const captionTrackRef = input.captionTrackRef ?? null;
  const revisionId = computeRevisionId(input.snapshot, audioDocumentRef, captionTrackRef);
  const parentRevisionId = input.parentRevisionId ?? null;
  const createdAt = input.createdAt ?? new Date().toISOString();
  const snapshotJson = canonicalizeProjectSnapshot(input.snapshot);

  connection.db
    .prepare(
      "INSERT INTO project_revisions " +
        "(revision_id, project_id, parent_revision_id, snapshot_json, created_at, " +
        "audio_document_ref, caption_track_ref) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      revisionId,
      input.projectId,
      parentRevisionId,
      snapshotJson,
      createdAt,
      audioDocumentRef,
      captionTrackRef,
    );

  upsertProjectHead(connection, { projectId: input.projectId, revisionId });

  const record = getRevision(connection, revisionId);
  if (!record) {
    throw new Error(`Revision ${revisionId} was inserted but could not be read back.`);
  }
  return record;
}

/** Returns the revision with `revisionId`, or `null` if it does not exist. */
export function getRevision(
  connection: ProjectStoreConnection,
  revisionId: string,
): RevisionRecord | null {
  const row = connection.db
    .prepare(`${SELECT_COLUMNS} WHERE revision_id = ?`)
    .get(revisionId) as RevisionRow | undefined;
  return row ? rowToRecord(row) : null;
}

/**
 * Walks the parent chain of `projectId` from the chain tip to its root and
 * returns newest → oldest. By construction each element's `parentRevisionId`
 * equals the next element's `revisionId`, and the last element's is `null`
 * (node §9 invariant).
 */
export function listRevisionHistory(
  connection: ProjectStoreConnection,
  projectId: string,
): RevisionRecord[] {
  const rows = connection.db
    .prepare(`${SELECT_COLUMNS} WHERE project_id = ?`)
    .all(projectId) as unknown as RevisionRow[];
  if (rows.length === 0) {
    return [];
  }

  const byId = new Map<string, RevisionRow>();
  const referencedAsParent = new Set<string>();
  for (const row of rows) {
    byId.set(row.revision_id, row);
    if (row.parent_revision_id !== null) {
      referencedAsParent.add(row.parent_revision_id);
    }
  }

  // The tip is the revision that no other revision claims as its parent. If a
  // project ever holds several tips (branching), the newest by (created_at,
  // revision_id) is chosen; v1 chains are linear.
  const ordered = [...rows].sort((a, b) => {
    if (a.created_at !== b.created_at) {
      return a.created_at < b.created_at ? 1 : -1;
    }
    if (a.revision_id === b.revision_id) {
      return 0;
    }
    return a.revision_id < b.revision_id ? 1 : -1;
  });
  const tip = ordered.find((row) => !referencedAsParent.has(row.revision_id));
  if (!tip) {
    return [];
  }

  const history: RevisionRecord[] = [];
  const seen = new Set<string>();
  let cursor: RevisionRow | undefined = tip;
  while (cursor !== undefined && !seen.has(cursor.revision_id)) {
    seen.add(cursor.revision_id);
    history.push(rowToRecord(cursor));
    cursor =
      cursor.parent_revision_id !== null ? byId.get(cursor.parent_revision_id) : undefined;
  }
  return history;
}

/**
 * Returns the canonical current revision for `projectId` — the revision the
 * `project_heads` pointer names — or `null` if the project has no head. This is
 * the pointer, not the parent-chain tip, so it reflects a `setProjectHeadIfHead`
 * rollback (ACR-001 / N02-EXT-01).
 */
export function getLatestRevision(
  connection: ProjectStoreConnection,
  projectId: string,
): RevisionRecord | null {
  const head = getProjectHead(connection, projectId);
  return head ? getRevision(connection, head.revisionId) : null;
}
