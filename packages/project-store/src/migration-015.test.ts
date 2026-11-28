// FP26-sequence-assembly-transitions migration 015-shot-boundary-transition
// (ACR-FACTORY-FP26-001 (APPROVED 2026-10-15) §8, owner decision (e)).
//
// Proves the additive migration on a real SQLite database:
//   * a fresh database reaches LATEST_SCHEMA_VERSION and `shots` carries the new
//     nullable `transition_out_json` column;
//   * a database at version 14 upgrades by applying only 015, leaving existing
//     Shot rows intact with `transition_out_json` NULL (no backfill: a Shot with
//     no column value has no transitionOut, exactly the prior behaviour).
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
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp26-migration-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP26 migration 015-shot-boundary-transition", () => {
  it("a fresh database reaches version 15 and `shots` carries the nullable column", () => {
    const connection = openProjectStore(storePath("fresh"));
    try {
      const result = runMigrations(connection);
      expect(result.toVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(LATEST_SCHEMA_VERSION).toBe(27);
      expect(shotColumns(connection.db)).toContain("transition_out_json");
    } finally {
      connection.close();
    }
  });

  it("a version-14 database upgrades by applying only 015 and keeps existing rows NULL", () => {
    const path = storePath("upgrade");
    const versionThirteen = openProjectStore(path);
    const applied = runMigrations(
      versionThirteen,
      MIGRATIONS.filter((migration) => migration.version <= 14),
    );
    expect(applied.toVersion).toBe(14);
    versionThirteen.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run("legacy-project", "0.1", "{}", 1);
    versionThirteen.db
      .prepare(
        "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) " +
          "VALUES (?, ?, ?, ?, ?)",
      )
      .run("legacy-shot", "legacy-project", 0, 0, 30);
    expect(shotColumns(versionThirteen.db)).not.toContain("transition_out_json");
    versionThirteen.close();

    const upgraded = openProjectStore(path);
    try {
      const result = runMigrations(upgraded);
      expect(result.fromVersion).toBe(14);
      expect(result.toVersion).toBe(27);
      expect(result.applied).toEqual([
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
      expect(shotColumns(upgraded.db)).toContain("transition_out_json");
      const row = upgraded.db
        .prepare("SELECT transition_out_json FROM shots WHERE id = ?")
        .get("legacy-shot") as unknown as { transition_out_json: string | null } | undefined;
      expect(row?.transition_out_json).toBeNull();
    } finally {
      upgraded.close();
    }
  });
});
