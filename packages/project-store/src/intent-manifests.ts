// FP12-measurement-producers — per-Shot-revision intent-manifest store.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md §6
// item 2 and node doc FP12-measurement-producers.md §6 item 2 / §9.
//
// The intent manifest is the record of exceptions a reviewer already accepted
// for one exact Shot revision. It is stored per (project, shot, revision) and
// read back by the verifier evaluation so an intentional acceptance is REPORTED
// (`effectiveGate="intentional"`) rather than silently passing. A new revision
// has no row, so an earlier revision's manifest is never inherited.
//
// This module stores the manifest as canonical JSON text (never a BLOB, AI-10)
// and does NOT validate the manifest's semantic shape: that is the verifier's
// `validateIntentManifest` responsibility at the consumer boundary. It only
// enforces the storage invariants (non-empty keys, a JSON-serializable plain
// object, and a revision that exists in the immutable chain).
import type { ProjectStoreConnection } from "./connection.js";

/** A stored intent manifest row, materialized as a typed record. */
export interface ShotIntentManifestRecord {
  readonly projectId: string;
  readonly shotId: string;
  /** The exact Shot revision this manifest is accepted for. */
  readonly revisionId: string;
  /** The manifest body (validated by the verifier at read time). */
  readonly manifest: Readonly<Record<string, unknown>>;
  /** Reviewer identity that accepted this manifest (host/operator-supplied). */
  readonly reviewer: string;
  /** Human rationale for the acceptance. */
  readonly reason: string;
  readonly createdAt: string;
}

/** Input for {@link putShotIntentManifest}. */
export interface PutShotIntentManifestInput {
  readonly projectId: string;
  readonly shotId: string;
  readonly revisionId: string;
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly reviewer: string;
  readonly reason: string;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly createdAt?: string;
}

/** Lookup key for {@link getShotIntentManifest}. */
export interface ShotIntentManifestKey {
  readonly projectId: string;
  readonly shotId: string;
  readonly revisionId: string;
}

interface IntentManifestRow {
  readonly project_id: string;
  readonly shot_id: string;
  readonly revision_id: string;
  readonly manifest_json: string;
  readonly reviewer: string;
  readonly reason: string;
  readonly created_at: string;
}

const SELECT_COLUMNS =
  "SELECT project_id, shot_id, revision_id, manifest_json, reviewer, reason, created_at " +
  "FROM shot_intent_manifests";

function requireNonEmpty(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`shot intent manifest ${label} must be a non-empty string`);
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rowToRecord(row: IntentManifestRow): ShotIntentManifestRecord {
  return {
    projectId: row.project_id,
    shotId: row.shot_id,
    revisionId: row.revision_id,
    manifest: JSON.parse(row.manifest_json) as Record<string, unknown>,
    reviewer: row.reviewer,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

/**
 * Write (or replace) the intent manifest accepted for one Shot revision.
 *
 * The `(project_id, shot_id, revision_id)` key makes this an upsert: re-writing a
 * revision's manifest replaces it (an operator correction), while a DIFFERENT
 * revision inserts a separate row and can never see the earlier one.
 * `revision_id` must already exist in the immutable revision chain (FK).
 */
export function putShotIntentManifest(
  connection: ProjectStoreConnection,
  input: PutShotIntentManifestInput,
): ShotIntentManifestRecord {
  const projectId = requireNonEmpty(input.projectId, "projectId");
  const shotId = requireNonEmpty(input.shotId, "shotId");
  const revisionId = requireNonEmpty(input.revisionId, "revisionId");
  const reviewer = requireNonEmpty(input.reviewer, "reviewer");
  const reason = requireNonEmpty(input.reason, "reason");
  if (!isPlainObject(input.manifest)) {
    throw new TypeError("shot intent manifest manifest must be a plain object");
  }
  const createdAt = input.createdAt ?? new Date().toISOString();

  let manifestJson: string;
  try {
    manifestJson = JSON.stringify(input.manifest);
  } catch (error) {
    throw new TypeError(
      `shot intent manifest manifest is not JSON-serializable: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  connection.db
    .prepare(
      "INSERT INTO shot_intent_manifests " +
        "(project_id, shot_id, revision_id, manifest_json, reviewer, reason, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT (project_id, shot_id, revision_id) DO UPDATE SET " +
        "manifest_json = excluded.manifest_json, reviewer = excluded.reviewer, " +
        "reason = excluded.reason, created_at = excluded.created_at",
    )
    .run(projectId, shotId, revisionId, manifestJson, reviewer, reason, createdAt);

  return Object.freeze({
    projectId,
    shotId,
    revisionId,
    manifest: Object.freeze({ ...input.manifest }),
    reviewer,
    reason,
    createdAt,
  });
}

/** Read the manifest for one exact Shot revision, or `null` when none exists. */
export function getShotIntentManifest(
  connection: ProjectStoreConnection,
  key: ShotIntentManifestKey,
): ShotIntentManifestRecord | null {
  const row = connection.db
    .prepare(
      `${SELECT_COLUMNS} WHERE project_id = ? AND shot_id = ? AND revision_id = ?`,
    )
    .get(key.projectId, key.shotId, key.revisionId) as IntentManifestRow | undefined;
  return row === undefined ? null : rowToRecord(row);
}

/** List every stored manifest for a project (optionally filtered by shot). */
export function listShotIntentManifests(
  connection: ProjectStoreConnection,
  filter: { readonly projectId: string; readonly shotId?: string },
): readonly ShotIntentManifestRecord[] {
  const projectId = requireNonEmpty(filter.projectId, "projectId");
  const rows =
    filter.shotId === undefined
      ? (connection.db
          .prepare(`${SELECT_COLUMNS} WHERE project_id = ? ORDER BY created_at`)
          .all(projectId) as unknown as IntentManifestRow[])
      : (connection.db
          .prepare(
            `${SELECT_COLUMNS} WHERE project_id = ? AND shot_id = ? ORDER BY created_at`,
          )
          .all(projectId, requireNonEmpty(filter.shotId, "shotId")) as unknown as IntentManifestRow[]);
  return Object.freeze(rows.map(rowToRecord));
}
