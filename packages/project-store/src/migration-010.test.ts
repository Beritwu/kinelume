// FP09-single-remotion-host migration 010-legacy-renderer-migration
// (ACR-FACTORY-C-HOST-001 §6 item 3).
//
// Proves the additive migration on a real SQLite database:
//   * a fresh database reaches LATEST_SCHEMA_VERSION and the
//     `legacy_renderer_migrations` bookkeeping table exists with its columns;
//   * a database at version 9 upgrades to 10 by applying only 010, leaving
//     pre-existing rows intact.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LATEST_SCHEMA_VERSION, MIGRATIONS, openProjectStore, runMigrations } from "./index.js";

let tempDir: string;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

function tableColumns(db: ReturnType<typeof openProjectStore>["db"], table: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{
    name: string;
  }>;
  return rows.map((row) => row.name);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp09-migration-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP09 migration 010-legacy-renderer-migration", () => {
  it("a fresh database reaches the latest version and the migration table exists", () => {
    const connection = openProjectStore(storePath("fresh"));
    try {
      const result = runMigrations(connection);
      expect(result.toVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(LATEST_SCHEMA_VERSION).toBe(27);
      expect(tableColumns(connection.db, "legacy_renderer_migrations")).toEqual([
        "migration_id",
        "project_id",
        "shot_id",
        "from_renderer_id",
        "to_renderer_id",
        "document_kind",
        "document_ref",
        "backup_sha256",
        "migrated_at",
      ]);
    } finally {
      connection.close();
    }
  });

  it("a version-9 database upgrades by applying only 010 and keeps existing rows", () => {
    const path = storePath("upgrade");
    const versionNine = openProjectStore(path);
    const applied = runMigrations(
      versionNine,
      MIGRATIONS.filter((migration) => migration.version <= 9),
    );
    expect(applied.toVersion).toBe(9);
    versionNine.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run("legacy-project", "0.1", "{}", 1);
    versionNine.close();

    const upgraded = openProjectStore(path);
    try {
      const result = runMigrations(upgraded);
      expect(result.fromVersion).toBe(9);
      expect(result.toVersion).toBe(27);
      expect(result.applied).toEqual([
        "010-legacy-renderer-migration",
        "011-evidence-cas",
        "012-shot-intent-manifests",
        "013-audio-document-revision",
        "014-asset-schema-media-cas",
        "015-shot-boundary-transition",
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
      expect(tableColumns(upgraded.db, "legacy_renderer_migrations")).toContain("backup_sha256");
      const row = upgraded.db
        .prepare("SELECT id FROM projects WHERE id = ?")
        .get("legacy-project") as unknown as { id: string } | undefined;
      expect(row?.id).toBe("legacy-project");
    } finally {
      upgraded.close();
    }
  });
});
