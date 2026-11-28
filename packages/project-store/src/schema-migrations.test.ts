// N02-02 SQLite schema & migrations — tests.
//
// Covers node document §10 (Tests Required) and §11 (Acceptance Criteria).
// The WAL-reset narrowing conditions (`11-state-cache-dirtygraph.md` §1.4) are
// asserted one by one.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  MIN_SQLITE_VERSION,
  SqliteVersionError,
  UnsafeDatabasePathError,
  assertSqliteVersion,
  compareSqliteVersions,
  openProjectStore,
  runMigrations,
} from "./index.js";
// Namespace import so the fail-closed identity assertions below can reference
// the FIX-01 error classes: on the unfixed BASE the assertions never reach the
// `instanceof` line (the earlier `toBeDefined` already fails), so the same test
// is a legitimate RED there without depending on a not-yet-exported binding.
import * as projectStore from "./index.js";

const SCHEMA_TABLES = [
  "acceptance_refs",
  "assets",
  "capability_invocations",
  "escape_hatches",
  "projects",
  "renderer_bindings",
  "schema_meta",
  "shots",
] as const;

let tempDir: string;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-02-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("N02-02 SQLite schema & migrations", () => {
  it("§11.1: a fresh database migrates to the latest version and all §6.1 tables exist", () => {
    const connection = openProjectStore(storePath("fresh"));
    try {
      const result = runMigrations(connection);

      expect(result.fromVersion).toBe(0);
      expect(result.toVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(result.applied).toEqual(MIGRATIONS.map((migration) => migration.name));

      const rows = connection.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as unknown as Array<{ name: string }>;
      const names = rows.map((row) => row.name);
      for (const table of SCHEMA_TABLES) {
        expect(names).toContain(table);
      }

      const versionRow = connection.db
        .prepare("SELECT MAX(version) AS version FROM schema_meta")
        .get() as unknown as { version: number };
      expect(versionRow.version).toBe(LATEST_SCHEMA_VERSION);
    } finally {
      connection.close();
    }
  });

  it("§10: runMigrations is idempotent — a second run is a no-op", () => {
    const connection = openProjectStore(storePath("idempotent"));
    try {
      runMigrations(connection);
      const second = runMigrations(connection);

      expect(second.applied).toEqual([]);
      expect(second.fromVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(second.toVersion).toBe(LATEST_SCHEMA_VERSION);

      const rows = connection.db
        .prepare("SELECT version FROM schema_meta ORDER BY version")
        .all() as unknown as Array<{ version: number }>;
      expect(rows.map((row) => row.version)).toEqual(MIGRATIONS.map((migration) => migration.version));
    } finally {
      connection.close();
    }
  });

  it("§11.2: journal_mode is wal and foreign_keys is on", () => {
    const connection = openProjectStore(storePath("pragmas"));
    try {
      const journal = connection.db.prepare("PRAGMA journal_mode").get() as unknown as {
        journal_mode: string;
      };
      expect(journal.journal_mode).toBe("wal");

      const foreignKeys = connection.db.prepare("PRAGMA foreign_keys").get() as unknown as {
        foreign_keys: number;
      };
      expect(foreignKeys.foreign_keys).toBe(1);
    } finally {
      connection.close();
    }
  });

  it("FIX-01 §11.2: a file store whose journal_mode silently falls back to delete fails closed", () => {
    // Simulates a filesystem where `PRAGMA journal_mode = WAL` cannot be
    // honoured and SQLite silently keeps `delete` but the open still succeeds.
    let captured: DatabaseSync | undefined;
    let caught: unknown;
    try {
      openProjectStore(storePath("no-wal"), {
        readJournalMode: (db) => {
          captured = db;
          return "delete";
        },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeDefined();
    expect(caught).toBeInstanceOf(projectStore.JournalModeError);
    expect((caught as Error).name).toBe("JournalModeError");
    expect((caught as Error).message).toContain("delete");
    expect((caught as Error).message).toContain("wal");

    // The failed-open handle must be closed, not leaked.
    expect(captured).toBeDefined();
    expect(() => captured!.prepare("SELECT 1").get()).toThrow(/not open/i);
  });

  it("FIX-01 §11.2: a store whose foreign_keys readback is not on fails closed", () => {
    let caught: unknown;
    try {
      openProjectStore(storePath("no-fk"), { readForeignKeys: () => 0 });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeDefined();
    expect(caught).toBeInstanceOf(projectStore.ForeignKeysError);
    expect((caught as Error).name).toBe("ForeignKeysError");
    expect((caught as Error).message).toContain("foreign_keys");
  });

  it("FIX-01 §11.2: an in-memory store is accepted with its only valid `memory` journal mode", () => {
    const connection = openProjectStore(":memory:");
    try {
      const journal = connection.db.prepare("PRAGMA journal_mode").get() as unknown as {
        journal_mode: string;
      };
      // WAL is not available to an in-memory database; `memory` is its only
      // valid effective mode, so it must not be confused with a silent fallback.
      expect(journal.journal_mode).toBe("memory");
      expect(connection.db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    } finally {
      connection.close();
    }
  });

  it("§11.5 / §10: a mocked runtime below the minimum version is rejected before any PRAGMA runs", () => {
    let caught: unknown;
    try {
      openProjectStore(storePath("low-version"), { readSqliteVersion: () => "3.50.99" });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(SqliteVersionError);
    expect((caught as SqliteVersionError).actual).toBe("3.50.99");
    expect((caught as SqliteVersionError).required).toBe(MIN_SQLITE_VERSION);
    expect((caught as SqliteVersionError).message).toContain("3.50.99");
    expect((caught as SqliteVersionError).message).toContain(MIN_SQLITE_VERSION);
  });

  it("§11.3 / §10: an insert violating a foreign key is rejected", () => {
    const connection = openProjectStore(storePath("fk"));
    try {
      runMigrations(connection);
      const insert = connection.db.prepare(
        "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
      );
      expect(() => insert.run("shot-1", "missing-project", 0, 0, 30)).toThrow(/foreign key/i);
    } finally {
      connection.close();
    }
  });

  it("§11.4 / §10: a UNC database path is rejected as unsafe", () => {
    let caught: unknown;
    try {
      openProjectStore("\\\\server\\share\\db.sqlite");
    } catch (error) {
      caught = error;
    }

    // The guard runs before DatabaseSync is constructed, so no file is created.
    expect(caught).toBeInstanceOf(UnsafeDatabasePathError);
    expect((caught as UnsafeDatabasePathError).dbPath).toBe("\\\\server\\share\\db.sqlite");
  });

  it("§10: no BLOB column type appears in any schema definition or in sqlite_master", () => {
    for (const migration of MIGRATIONS) {
      expect(migration.sql).not.toMatch(/\bBLOB\b/i);
    }

    const connection = openProjectStore(storePath("no-blob"));
    try {
      runMigrations(connection);
      const rows = connection.db
        .prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL")
        .all() as unknown as Array<{ sql: string }>;
      for (const row of rows) {
        expect(row.sql).not.toMatch(/\bBLOB\b/i);
      }
    } finally {
      connection.close();
    }
  });

  it("§9: compareSqliteVersions orders dotted versions correctly", () => {
    expect(compareSqliteVersions("3.51.3", "3.51.3")).toBe(0);
    expect(compareSqliteVersions("3.53.1", MIN_SQLITE_VERSION)).toBeGreaterThan(0);
    expect(compareSqliteVersions("3.7.0", MIN_SQLITE_VERSION)).toBeLessThan(0);
    expect(compareSqliteVersions("3.51.2", MIN_SQLITE_VERSION)).toBeLessThan(0);
  });

  it("§9: assertSqliteVersion accepts the boundary and rejects below it", () => {
    expect(() => assertSqliteVersion("3.51.3")).not.toThrow();
    expect(() => assertSqliteVersion("3.51.2")).toThrowError(SqliteVersionError);
  });

  it("§11.1: openProjectStore reports a runtime version at or above the minimum", () => {
    const connection = openProjectStore(storePath("runtime-version"));
    try {
      expect(compareSqliteVersions(connection.sqliteVersion, MIN_SQLITE_VERSION)).toBeGreaterThanOrEqual(
        0,
      );
    } finally {
      connection.close();
    }
  });
});
