// FP14-frame-materialization-resolver migration 011-evidence-cas
// (ACR-FACTORY-FP14-001 §8).
//
// Proves the additive migration on a real SQLite database:
//   * a fresh database reaches LATEST_SCHEMA_VERSION and the evidence tables
//     exist with their columns, and the provenance_edges CHECK admits `evidence`;
//   * a database whose provenance_edges predates the `evidence` node kind
//     upgrades by applying ONLY 011, preserves its existing edge rows verbatim,
//     and widens the CHECK to admit `evidence`.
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

function provenanceDdl(db: ReturnType<typeof openProjectStore>["db"]): string {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE name = 'provenance_edges'")
    .get() as unknown as { sql: string };
  return row.sql;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp14-migration-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP14 migration 011-evidence-cas", () => {
  it("a fresh database reaches the latest version and the evidence schema exists", () => {
    const connection = openProjectStore(storePath("fresh"));
    try {
      const result = runMigrations(connection);
      expect(result.toVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(LATEST_SCHEMA_VERSION).toBe(27);

      expect(tableColumns(connection.db, "evidence_entries")).toEqual([
        "entry_id",
        "project_id",
        "kind",
        "content_hash",
        "size_bytes",
        "reference_eligible",
        "revision_id",
        "shot_id",
        "frame_index",
        "view",
        "executed_document_ref",
        "created_at",
        "expires_at",
        "pinned",
      ]);
      expect(tableColumns(connection.db, "evidence_frame_index")).toEqual([
        "project_id",
        "revision_id",
        "render_ref",
        "frame_index",
        "view",
        "content_hash",
      ]);
      expect(provenanceDdl(connection.db)).toContain("'evidence'");
      // No BLOB column anywhere in the new tables (AI-10).
      const ddl = connection.db
        .prepare(
          "SELECT sql FROM sqlite_master WHERE name IN ('evidence_entries','evidence_frame_index')",
        )
        .all() as unknown as Array<{ sql: string }>;
      for (const row of ddl) expect(row.sql).not.toMatch(/\bBLOB\b/i);
    } finally {
      connection.close();
    }
  });

  it("a pre-FP14 database upgrades by applying only 011, preserving rows and widening the CHECK", () => {
    const path = storePath("upgrade");

    // Create a database as it existed before this node: migrations 001-010.
    const legacy = openProjectStore(path);
    runMigrations(
      legacy,
      MIGRATIONS.filter((migration) => migration.version <= 10),
    );
    legacy.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run("legacy-project", "0.1", "{}", 1);
    legacy.db
      .prepare(
        "INSERT INTO project_revisions (revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
          "VALUES ('rev-1', 'legacy-project', NULL, '{}', '2026-01-01T00:00:00.000Z')",
      )
      .run();
    // Reproduce the pre-FP14 provenance_edges CHECK (no 'evidence' node kind),
    // then insert one edge that must survive the 011 rebuild.
    legacy.db.exec("DROP TABLE provenance_edges");
    legacy.db.exec(
      "CREATE TABLE provenance_edges (" +
        "id INTEGER NOT NULL PRIMARY KEY, " +
        "edge_kind TEXT NOT NULL CHECK (edge_kind IN ('data','environment','acceptance')), " +
        "from_node_kind TEXT NOT NULL, from_node_id TEXT NOT NULL, " +
        "to_node_kind TEXT NOT NULL, to_node_id TEXT NOT NULL, " +
        "recorded_at TEXT NOT NULL, revision_id TEXT NOT NULL REFERENCES project_revisions(revision_id), " +
        "renderer_version TEXT, toolchain_version TEXT)",
    );
    legacy.db
      .prepare(
        "INSERT INTO provenance_edges " +
          "(id, edge_kind, from_node_kind, from_node_id, to_node_kind, to_node_id, recorded_at, revision_id) " +
          "VALUES (42, 'data', 'composition', 'comp-1', 'final_artifact', 'final-1', ?, 'rev-1')",
      )
      .run("2026-01-01T00:00:00.000Z");
    expect(provenanceDdl(legacy.db)).not.toContain("'evidence'");
    legacy.close();

    const upgraded = openProjectStore(path);
    try {
      const result = runMigrations(upgraded);
      expect(result.fromVersion).toBe(10);
      expect(result.toVersion).toBe(27);
      expect(result.applied).toEqual([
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

      // The pre-existing edge survived the rebuild with its id and columns.
      const edge = upgraded.db
        .prepare(
          "SELECT id, edge_kind, from_node_kind, from_node_id, to_node_kind, to_node_id, revision_id " +
            "FROM provenance_edges WHERE id = 42",
        )
        .get() as unknown as Record<string, unknown> | undefined;
      expect(edge).toEqual({
        id: 42,
        edge_kind: "data",
        from_node_kind: "composition",
        from_node_id: "comp-1",
        to_node_kind: "final_artifact",
        to_node_id: "final-1",
        revision_id: "rev-1",
      });

      // The CHECK now admits the evidence node kind, and the new tables exist.
      expect(provenanceDdl(upgraded.db)).toContain("'evidence'");
      expect(tableColumns(upgraded.db, "evidence_entries")).toContain("content_hash");
    } finally {
      upgraded.close();
    }
  });
});
