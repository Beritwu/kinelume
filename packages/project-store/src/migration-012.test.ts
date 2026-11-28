// FP12-measurement-producers migration 012-shot-intent-manifests
// (ACR-FACTORY-FP12-001 §6 item 2).
//
// Proves the additive migration and the per-revision intent-manifest store on a
// real SQLite database:
//   * a fresh database reaches LATEST_SCHEMA_VERSION and the
//     `shot_intent_manifests` table exists with its columns;
//   * a database at version 11 upgrades by applying only 012, keeping existing
//     rows;
//   * the manifest is isolated per Shot revision (a second revision has no row).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  getShotIntentManifest,
  listShotIntentManifests,
  openProjectStore,
  putShotIntentManifest,
  runMigrations,
} from "./index.js";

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

function seedRevision(
  connection: ReturnType<typeof openProjectStore>,
  projectId: string,
  revisionId: string,
): void {
  connection.db
    .prepare(
      "INSERT OR IGNORE INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(projectId, "0.1", "{}", 1);
  connection.db
    .prepare(
      "INSERT INTO project_revisions (revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(revisionId, projectId, null, "{}", "2026-01-01T00:00:00.000Z");
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp12-intent-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP12 migration 012-shot-intent-manifests", () => {
  it("a fresh database reaches the latest version and the migration table exists", () => {
    const connection = openProjectStore(storePath("fresh"));
    try {
      const result = runMigrations(connection);
      expect(result.toVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(LATEST_SCHEMA_VERSION).toBe(27);
      expect(tableColumns(connection.db, "shot_intent_manifests")).toEqual([
        "manifest_id",
        "project_id",
        "shot_id",
        "revision_id",
        "manifest_json",
        "reviewer",
        "reason",
        "created_at",
      ]);
    } finally {
      connection.close();
    }
  });

  it("a version-11 database upgrades by applying only 012 and keeps existing rows", () => {
    const path = storePath("upgrade");
    const versionTen = openProjectStore(path);
    const applied = runMigrations(
      versionTen,
      MIGRATIONS.filter((migration) => migration.version <= 11),
    );
    expect(applied.toVersion).toBe(11);
    seedRevision(versionTen, "legacy-project", "sha256:rev-legacy");
    versionTen.close();

    const upgraded = openProjectStore(path);
    try {
      const result = runMigrations(upgraded);
      expect(result.fromVersion).toBe(11);
      expect(result.toVersion).toBe(27);
      expect(result.applied).toEqual([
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
      expect(tableColumns(upgraded.db, "shot_intent_manifests")).toContain("manifest_json");
      const row = upgraded.db
        .prepare("SELECT id FROM projects WHERE id = ?")
        .get("legacy-project") as unknown as { id: string } | undefined;
      expect(row?.id).toBe("legacy-project");
    } finally {
      upgraded.close();
    }
  });

  it("stores the manifest per Shot revision and never inherits across revisions", () => {
    const connection = openProjectStore(storePath("store"));
    try {
      runMigrations(connection);
      seedRevision(connection, "p1", "sha256:rev-1");
      seedRevision(connection, "p1", "sha256:rev-2");

      putShotIntentManifest(connection, {
        projectId: "p1",
        shotId: "shot-1",
        revisionId: "sha256:rev-1",
        manifest: { acceptedChecks: [{ checkId: "D12", reviewer: "director", reason: "hold" }] },
        reviewer: "director",
        reason: "intentional black hold",
        createdAt: "2026-01-02T00:00:00.000Z",
      });

      const stored = getShotIntentManifest(connection, {
        projectId: "p1",
        shotId: "shot-1",
        revisionId: "sha256:rev-1",
      });
      expect(stored?.reviewer).toBe("director");
      expect(stored?.manifest).toEqual({
        acceptedChecks: [{ checkId: "D12", reviewer: "director", reason: "hold" }],
      });

      // Isolation: the next revision has no manifest and cannot see revision 1's.
      const nextRevision = getShotIntentManifest(connection, {
        projectId: "p1",
        shotId: "shot-1",
        revisionId: "sha256:rev-2",
      });
      expect(nextRevision).toBeNull();
      expect(
        listShotIntentManifests(connection, { projectId: "p1", shotId: "shot-1" }),
      ).toHaveLength(1);
    } finally {
      connection.close();
    }
  });

  it("rejects a missing or unknown revision (fail-closed FK) and malformed input", () => {
    const connection = openProjectStore(storePath("fk"));
    try {
      runMigrations(connection);
      expect(() =>
        putShotIntentManifest(connection, {
          projectId: "p1",
          shotId: "shot-1",
          revisionId: "sha256:does-not-exist",
          manifest: {},
          reviewer: "director",
          reason: "r",
        }),
      ).toThrow();
      expect(() =>
        putShotIntentManifest(connection, {
          projectId: "p1",
          shotId: "shot-1",
          revisionId: "sha256:rev-1",
          manifest: {},
          reviewer: "",
          reason: "r",
        }),
      ).toThrow(TypeError);
    } finally {
      connection.close();
    }
  });
});
