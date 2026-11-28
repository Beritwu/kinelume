// ACR-001 / N02-EXT-01 project-head pointer — tests.
//
// Covers the new store primitive and the migration-006 backfill, including the
// fail-closed guarantee that a project deriving anything other than exactly one
// head aborts the migration. Proof category for a project-store/state node is
// Code + Test + State (PROOF_PROTOCOL.md §3); table/row state is asserted here.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  canonicalizeProjectSnapshot,
  computeSnapshotHash,
  getLatestRevision,
  getProjectHead,
  listRevisionHistory,
  openProjectStore,
  runMigrations,
  upsertProjectHead,
  type ProjectSnapshot,
  type ProjectStoreConnection,
} from "./index.js";
import { insertRevision } from "./revisions.js";

const PROJECT_ID = "proj-1";

const BASE_SNAPSHOT: ProjectSnapshot = {
  schemaVersion: "0.1",
  id: PROJECT_ID,
  composition: { width: 1920, height: 1080, fps: 30, durationInFrames: 90 },
  seed: 42,
  assets: [],
  shots: [],
};

let tempDir: string;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

function migratedStore(name: string): ProjectStoreConnection {
  const connection = openProjectStore(storePath(name));
  runMigrations(connection);
  return connection;
}

function insertProject(connection: ProjectStoreConnection, id: string = PROJECT_ID): void {
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(id, "0.1", "{}", 42);
}

function insertRawRevision(
  connection: ProjectStoreConnection,
  revisionId: string,
  parentRevisionId: string | null,
  createdAt: string,
  projectId: string = PROJECT_ID,
): void {
  connection.db
    .prepare(
      "INSERT INTO project_revisions " +
        "(revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(revisionId, projectId, parentRevisionId, "{}", createdAt);
}

function tableExists(connection: ProjectStoreConnection, name: string): boolean {
  const row = connection.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) as unknown as { name: string } | undefined;
  return row !== undefined;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-ext-01-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("N02-EXT-01 project_heads migration (State evidence)", () => {
  it("migration 006 creates project_heads with the ACR-001 column shape", () => {
    const connection = migratedStore("state");
    try {
      // 006 is still the project_heads migration; 007 was appended by FP02
      // (ACR-FACTORY-FP02-001), 008 by FP31 and 011 by FP14, so the highest
      // applied version is now 11.
      expect(LATEST_SCHEMA_VERSION).toBe(27);
      expect(tableExists(connection, "project_heads")).toBe(true);

      const ddl = connection.db
        .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'project_heads'")
        .get() as unknown as { sql: string };
      expect(ddl.sql).toMatch(/project_id TEXT NOT NULL PRIMARY KEY/);
      expect(ddl.sql).toMatch(
        /revision_id TEXT NOT NULL REFERENCES project_revisions\(revision_id\)/,
      );
      expect(ddl.sql).toMatch(/updated_at TEXT NOT NULL/);
    } finally {
      connection.close();
    }
  });

  it("insertRevision advances the canonical head; getLatestRevision reads the pointer", () => {
    const connection = migratedStore("advance");
    try {
      insertProject(connection);
      const first = insertRevision(connection, { projectId: PROJECT_ID, snapshot: BASE_SNAPSHOT });

      expect(getProjectHead(connection, PROJECT_ID)?.revisionId).toBe(first.revisionId);
      expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(first.revisionId);

      const second = insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: { ...BASE_SNAPSHOT, seed: 43 },
        parentRevisionId: first.revisionId,
      });
      expect(getProjectHead(connection, PROJECT_ID)?.revisionId).toBe(second.revisionId);
      expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(second.revisionId);
    } finally {
      connection.close();
    }
  });

  it("upsertProjectHead moves the pointer back without touching the append-only chain", () => {
    const connection = migratedStore("rollback");
    try {
      insertProject(connection);
      const first = insertRevision(connection, { projectId: PROJECT_ID, snapshot: BASE_SNAPSHOT });
      insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: { ...BASE_SNAPSHOT, seed: 43 },
        parentRevisionId: first.revisionId,
      });

      const moved = upsertProjectHead(connection, {
        projectId: PROJECT_ID,
        revisionId: first.revisionId,
        updatedAt: "2026-02-01T00:00:00.000Z",
      });
      expect(moved).toEqual({
        projectId: PROJECT_ID,
        revisionId: first.revisionId,
        updatedAt: "2026-02-01T00:00:00.000Z",
      });
      expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(first.revisionId);
      // The chain is untouched: both revisions remain, newest→oldest.
      expect(listRevisionHistory(connection, PROJECT_ID)).toHaveLength(2);
      expect(computeSnapshotHash(BASE_SNAPSHOT)).toBe(first.revisionId);
      expect(canonicalizeProjectSnapshot(BASE_SNAPSHOT)).toContain('"seed":42');
    } finally {
      connection.close();
    }
  });

  it("getProjectHead returns null for a project without a head", () => {
    const connection = migratedStore("no-head");
    try {
      expect(getProjectHead(connection, "no-such-project")).toBeNull();
      expect(getLatestRevision(connection, "no-such-project")).toBeNull();
    } finally {
      connection.close();
    }
  });
});

describe("N02-EXT-01 migration-006 backfill (fail-closed)", () => {
  it("backfills each existing project with its unique chain tip", () => {
    const connection = openProjectStore(storePath("backfill"));
    try {
      runMigrations(connection, MIGRATIONS.slice(0, 4));
      insertProject(connection);
      insertRawRevision(connection, "rev-1", null, "2026-01-01T00:00:00.000Z");
      insertRawRevision(connection, "rev-2", "rev-1", "2026-01-02T00:00:00.000Z");

      const result = runMigrations(connection);
      expect(result.applied).toEqual(MIGRATIONS.slice(4).map((migration) => migration.name));
      expect(getProjectHead(connection, PROJECT_ID)?.revisionId).toBe("rev-2");
    } finally {
      connection.close();
    }
  });

  it("fails the migration when a project derives more than one tip (no arbitrary pick)", () => {
    const connection = openProjectStore(storePath("branching"));
    try {
      runMigrations(connection, MIGRATIONS.slice(0, 4));
      insertProject(connection);
      insertRawRevision(connection, "rev-1", null, "2026-01-01T00:00:00.000Z");
      insertRawRevision(connection, "rev-2", null, "2026-01-02T00:00:00.000Z");

      expect(() => runMigrations(connection)).toThrow(/PRIMARY KEY|UNIQUE|constraint/i);
      // The whole migration transaction rolled back: the pointer table is absent.
      expect(tableExists(connection, "project_heads")).toBe(false);
    } finally {
      connection.close();
    }
  });

  it("fails the migration when a project has no derivable head", () => {
    const connection = openProjectStore(storePath("no-revision"));
    try {
      runMigrations(connection, MIGRATIONS.slice(0, 4));
      insertProject(connection);

      expect(() => runMigrations(connection)).toThrow(/CHECK|constraint/i);
      expect(tableExists(connection, "project_heads")).toBe(false);
    } finally {
      connection.close();
    }
  });
});
