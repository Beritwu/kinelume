// FP25-caption-track migration 016-caption-track-revision
// (ACR-FACTORY-FP25-001 (APPROVED 2026-10-16) §8).
//
// Proves the additive migration on a real SQLite database:
//   * a fresh database reaches LATEST_SCHEMA_VERSION and `project_revisions`
//     carries the new nullable `caption_track_ref` column;
//   * a database at version 15 upgrades by applying only 016, leaving existing
//     revision rows intact with `caption_track_ref` NULL (no backfill: a legacy
//     revision references no CaptionTrack);
//   * the migration is replayable (a second `runMigrations` is a no-op).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LATEST_SCHEMA_VERSION, MIGRATIONS, openProjectStore, runMigrations } from "./index.js";

let tempDir: string;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

function revisionColumns(db: ReturnType<typeof openProjectStore>["db"]): string[] {
  const rows = db.prepare("PRAGMA table_info(project_revisions)").all() as unknown as Array<{
    name: string;
  }>;
  return rows.map((row) => row.name);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp25-migration-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP25 migration 016-caption-track-revision", () => {
  it("a fresh database reaches version 16 and `project_revisions` carries the nullable column", () => {
    const connection = openProjectStore(storePath("fresh"));
    try {
      const result = runMigrations(connection);
      expect(result.toVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(LATEST_SCHEMA_VERSION).toBe(27);
      expect(revisionColumns(connection.db)).toContain("caption_track_ref");
    } finally {
      connection.close();
    }
  });

  it("a version-15 database upgrades by applying only 016 and keeps existing rows NULL", () => {
    const path = storePath("upgrade");
    const versionFifteen = openProjectStore(path);
    const applied = runMigrations(
      versionFifteen,
      MIGRATIONS.filter((migration) => migration.version <= 15),
    );
    expect(applied.toVersion).toBe(15);
    versionFifteen.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run("legacy-project", "0.1", "{}", 1);
    versionFifteen.db
      .prepare(
        "INSERT INTO project_revisions " +
          "(revision_id, project_id, parent_revision_id, snapshot_json, created_at, audio_document_ref) " +
          "VALUES (?, ?, NULL, ?, ?, NULL)",
      )
      .run("sha256:" + "a".repeat(64), "legacy-project", "{}", "2026-01-01T00:00:00.000Z");
    expect(revisionColumns(versionFifteen.db)).not.toContain("caption_track_ref");
    versionFifteen.close();

    const upgraded = openProjectStore(path);
    try {
      const result = runMigrations(upgraded);
      expect(result.fromVersion).toBe(15);
      expect(result.toVersion).toBe(27);
      expect(result.applied).toEqual([
        "016-caption-track-revision",
        "017-shot-media-binding",
        "018-shot-scene-binding",
        "019-scene-edit-journal",
        "020-brand-kits",
        "021-generation-jobs",
        "022-production-runs",
        "generation-jobs-audio",
        "library-installations",
        "025-shot-library-bindings",
        "026-production-fencing-and-stages",
        "027-extraction-outbox",
      ]);
      expect(revisionColumns(upgraded.db)).toContain("caption_track_ref");
      const row = upgraded.db
        .prepare("SELECT caption_track_ref FROM project_revisions WHERE revision_id = ?")
        .get("sha256:" + "a".repeat(64)) as unknown as
        { caption_track_ref: string | null } | undefined;
      expect(row?.caption_track_ref).toBeNull();
      // Replayable: a second run is a no-op.
      const replay = runMigrations(upgraded);
      expect(replay.applied).toEqual([]);
      expect(replay.toVersion).toBe(27);
    } finally {
      upgraded.close();
    }
  });
});
