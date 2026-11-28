// FP03-executed-document-receipt-fail-closed migration 009-shot-parent-rev
// (ACR-FACTORY-FP03-001 §6.6).
//
// Proves the additive migration on a real SQLite database:
//   * a fresh database reaches LATEST_SCHEMA_VERSION and `shots` has the nullable
//     `parent_shot_rev` column;
//   * a database at version 8 upgrades to 9 by applying only 009, leaving the
//     pre-existing Shot row intact with `parent_shot_rev` NULL (existing rows are
//     never rewritten or back-filled).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LATEST_SCHEMA_VERSION, MIGRATIONS, openProjectStore, runMigrations } from "./index.js";

let tempDir: string;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

function shotColumns(db: ReturnType<typeof openProjectStore>["db"]): string[] {
  const rows = db.prepare("PRAGMA table_info(shots)").all() as unknown as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp03-migration-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP03 migration 009-shot-parent-rev", () => {
  it("a fresh database reaches version 9 and `shots` carries the nullable column", () => {
    const connection = openProjectStore(storePath("fresh"));
    try {
      const result = runMigrations(connection);
      expect(result.toVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(LATEST_SCHEMA_VERSION).toBe(27);
      expect(shotColumns(connection.db)).toContain("parent_shot_rev");
    } finally {
      connection.close();
    }
  });

  it("a version-8 database upgrades by applying only 009 and keeps existing rows NULL", () => {
    const path = storePath("upgrade");
    const versionEight = openProjectStore(path);
    const applied = runMigrations(
      versionEight,
      MIGRATIONS.filter((migration) => migration.version <= 8),
    );
    expect(applied.toVersion).toBe(8);
    versionEight.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run("legacy-project", "0.1", "{}", 1);
    versionEight.db
      .prepare(
        "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
      )
      .run("legacy-shot", "legacy-project", 0, 0, 30);
    versionEight.close();

    const upgraded = openProjectStore(path);
    try {
      const result = runMigrations(upgraded);
      expect(result.fromVersion).toBe(8);
      expect(result.toVersion).toBe(27);
      expect(result.applied).toEqual([
        "009-shot-parent-rev",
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
      expect(shotColumns(upgraded.db)).toContain("parent_shot_rev");

      const row = upgraded.db
        .prepare("SELECT parent_shot_rev FROM shots WHERE id = ?")
        .get("legacy-shot") as unknown as { parent_shot_rev: string | null };
      expect(row.parent_shot_rev).toBeNull();
    } finally {
      upgraded.close();
    }
  });
});
