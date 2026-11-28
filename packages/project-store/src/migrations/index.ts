// N02-02 SQLite schema & migrations — forward migrator.
//
// Implements node document §6.3 and the interface frozen in §9:
// `runMigrations(connection) -> { fromVersion, toVersion, applied }`.
//
// The migrator keeps its own state in `schema_meta` (node §6.1: a non-entity,
// migrator-state table with `version` and `applied_at`). One row per applied
// migration is recorded; the current version is `MAX(version)` (0 on a fresh
// database). Each migration is applied inside its own transaction together with
// its `schema_meta` row, so a crash can never leave a half-applied migration or
// a version marker without its schema.
import type { ProjectStoreConnection } from "../connection.js";
import { migration001Initial } from "./001-initial.js";
import { migration002Revisions } from "./002-revisions.js";
import { migration003CasRefs } from "./003-cas-refs.js";
import { migration004ProvenanceEdges } from "./004-provenance-edges.js";
import { migration005AcceptanceRefIdentity } from "./005-acceptance-ref-identity.js";
import { migration006ProjectHeads } from "./006-project-heads.js";
import { migration007RendererDocumentRegistry } from "./007-renderer-document-registry.js";
import { migration008CostGovernance } from "./008-cost-governance.js";
import { migration009ShotParentRev } from "./009-shot-parent-rev.js";
import { migration010LegacyRendererMigration } from "./010-legacy-renderer-migration.js";
import { migration011EvidenceCas } from "./011-evidence-cas.js";
import { migration012ShotIntentManifests } from "./012-shot-intent-manifests.js";
import { migration013AudioDocumentRevision } from "./013-audio-document-revision.js";
import { migration014AssetSchemaMediaCas } from "./014-asset-schema-media-cas.js";
import { migration015ShotBoundaryTransition } from "./015-shot-boundary-transition.js";
import { migration016CaptionTrackRevision } from "./016-caption-track-revision.js";
import { migration017ShotMediaBinding } from "./017-shot-media-binding.js";
import { migration018ShotSceneBinding } from "./018-shot-scene-binding.js";
import { migration019SceneEditJournal } from "./019-scene-edit-journal.js";
import { migration020BrandKits } from "./020-brand-kits.js";
import { migration021GenerationJobs } from "./021-generation-jobs.js";
import { migration022ProductionRuns } from "./022-production-runs.js";
import { migration023GenerationJobsAudio } from "./023-generation-jobs-audio.js";
import { migration024LibraryInstallations } from "./024-library-installations.js";
import { migration025ShotLibraryBindings } from "./025-shot-library-bindings.js";
import { migration026ProductionFencingAndStages } from "./026-production-fencing-and-stages.js";
import { migration027ExtractionOutbox } from "./027-extraction-outbox.js";
import type { Migration } from "./types.js";

export type { Migration } from "./types.js";

/** The frozen, ordered migration list. Append-only: never renumber or edit. */
export const MIGRATIONS: readonly Migration[] = [
  migration001Initial,
  migration002Revisions,
  migration003CasRefs,
  migration004ProvenanceEdges,
  migration005AcceptanceRefIdentity,
  migration006ProjectHeads,
  migration007RendererDocumentRegistry,
  migration008CostGovernance,
  migration009ShotParentRev,
  migration010LegacyRendererMigration,
  migration011EvidenceCas,
  migration012ShotIntentManifests,
  migration013AudioDocumentRevision,
  migration014AssetSchemaMediaCas,
  migration015ShotBoundaryTransition,
  migration016CaptionTrackRevision,
  migration017ShotMediaBinding,
  migration018ShotSceneBinding,
  migration019SceneEditJournal,
  migration020BrandKits,
  migration021GenerationJobs,
  migration022ProductionRuns,
  migration023GenerationJobsAudio,
  migration024LibraryInstallations,
  migration025ShotLibraryBindings,
  migration026ProductionFencingAndStages,
  migration027ExtractionOutbox,
];

/** Highest migration number defined by the migration list. */
export const LATEST_SCHEMA_VERSION: number = MIGRATIONS.reduce(
  (max, migration) => (migration.version > max ? migration.version : max),
  0,
);

export interface MigrationResult {
  /** `schema_meta.version` before this call (0 on a fresh database). */
  readonly fromVersion: number;
  /** `schema_meta.version` after this call. */
  readonly toVersion: number;
  /** Names of the migrations applied by this call, in order ([] if no-op). */
  readonly applied: readonly string[];
}

function assertOrdered(migrations: readonly Migration[]): void {
  let previous = 0;
  for (const migration of migrations) {
    if (!Number.isInteger(migration.version) || migration.version <= previous) {
      throw new Error(
        `Migration list must be strictly increasing by integer version; ` +
          `got version ${migration.version} after ${previous}.`,
      );
    }
    previous = migration.version;
  }
}

function readCurrentVersion(connection: ProjectStoreConnection): number {
  const row = connection.db
    .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_meta")
    .get() as { version: number } | undefined;
  return row ? row.version : 0;
}

/**
 * Applies every migration newer than the recorded `schema_meta.version`, in
 * ascending order. Idempotent: re-running on an up-to-date database is a no-op
 * and leaves `schema_meta.version` unchanged (§10, §11.1).
 */
export function runMigrations(
  connection: ProjectStoreConnection,
  migrations: readonly Migration[] = MIGRATIONS,
): MigrationResult {
  assertOrdered(migrations);

  // Bootstrap the migrator-state table if this is a brand-new database.
  connection.db.exec(
    "CREATE TABLE IF NOT EXISTS schema_meta (" +
      "version INTEGER NOT NULL PRIMARY KEY, " +
      "applied_at TEXT NOT NULL)",
  );

  const fromVersion = readCurrentVersion(connection);
  const applied: string[] = [];
  let toVersion = fromVersion;

  for (const migration of migrations) {
    if (migration.version <= fromVersion) {
      continue;
    }
    connection.db.exec("BEGIN");
    try {
      connection.db.exec(migration.sql);
      connection.db
        .prepare("INSERT INTO schema_meta (version, applied_at) VALUES (?, ?)")
        .run(migration.version, new Date().toISOString());
      connection.db.exec("COMMIT");
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
    applied.push(migration.name);
    toVersion = migration.version;
  }

  return { fromVersion, toVersion, applied };
}
