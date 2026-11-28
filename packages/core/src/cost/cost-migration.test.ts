// FP31-cost-events-paid-governance — migration 008 evidence.
//
// The migration number IS its execution order (INDEX.md "Migration number
// reservations"): this suite applies the full lower chain first, then migrates
// 008 on top of it, then re-opens the store to prove a restart is a no-op.
// When FP02's 007 is present in the integrated tree, the same assertions read
// "008 applies on top of 007"; with 007 absent they read "on top of the lower
// chain", which is the same fact at the pre-integration stage.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

const COST_TABLES = [
  "paid_call_intent",
  "cost_estimate",
  "approval",
  "reservation",
  "call_attempt",
  "call_receipt",
  "ledger_entry",
  "cost_event",
  "project_budget",
  "cost_governance_event",
] as const;

let tempDir: string;
let connection: ProjectStoreConnection;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp31-migration-"));
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

function tableNames(): readonly string[] {
  const rows = connection.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all() as unknown as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

describe("FP31 migration 008", () => {
  // A migration number IS its execution order (INDEX.md): 008 must follow FP02's
  // 007 on the integrated tree. These assertions pin that order and the fact
  // that 001-007 are untouched and only ever append.
  it("a real store recorded at version 7 upgrades to 8 by applying only 008", () => {
    const dbPath = join(tempDir, "from-7.sqlite");
    connection = openProjectStore(dbPath);

    // FP02's 007 must be part of the integrated list for this node to finish.
    expect(MIGRATIONS.some((migration) => migration.version === 7)).toBe(true);
    // FP14's ACR-FACTORY-FP14-001 appends 011-evidence-cas; S3 appends
    // 024-library-installations, S4 appends 025-shot-library-bindings and S5 appends 026-production-fencing-and-stages.
    expect(LATEST_SCHEMA_VERSION).toBe(27);

    const upToSeven = runMigrations(
      connection,
      MIGRATIONS.filter((migration) => migration.version <= 7),
    );
    expect(upToSeven.toVersion).toBe(7);
    expect(tableNames()).not.toContain("paid_call_intent");

    // Isolate FP31's 008 on a version-7 database; FP03's 009 follows 008 in the
    // integrated list but is out of scope for this probe.
    const upgraded = runMigrations(
      connection,
      MIGRATIONS.filter((migration) => migration.version <= 8),
    );
    expect(upgraded.fromVersion).toBe(7);
    expect(upgraded.toVersion).toBe(8);
    expect(upgraded.applied).toEqual(["008-cost-governance"]);

    for (const table of COST_TABLES) {
      expect(tableNames()).toContain(table);
    }
    const versionRow = connection.db
      .prepare("SELECT MAX(version) AS version FROM schema_meta")
      .get() as unknown as { version: number };
    expect(versionRow.version).toBe(8);
  });

  it("a store at version 6 upgrades through 007 then 008, in ascending order", () => {
    const dbPath = join(tempDir, "from-6.sqlite");
    connection = openProjectStore(dbPath);

    const upToSix = runMigrations(
      connection,
      MIGRATIONS.filter((migration) => migration.version <= 6),
    );
    expect(upToSix.toVersion).toBe(6);
    expect(tableNames()).not.toContain("paid_call_intent");

    const upgraded = runMigrations(connection);
    expect(upgraded.fromVersion).toBe(6);
    expect(upgraded.toVersion).toBe(27);
    // 007 (FP02), 008 (FP31), 009 (FP03), 010 (FP09), 011 (FP14) and 012 (FP12) are applied
    // in ascending order: the number is the order.
    expect(upgraded.applied).toEqual([
      "007-renderer-document-registry",
      "008-cost-governance",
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

    const appliedVersions = upgraded.applied.map((name) => {
      const migration = MIGRATIONS.find((candidate) => candidate.name === name);
      if (!migration) {
        throw new Error(`applied migration ${name} is not registered`);
      }
      return migration.version;
    });
    expect([...appliedVersions].sort((left, right) => left - right)).toEqual(appliedVersions);

    for (const table of COST_TABLES) {
      expect(tableNames()).toContain(table);
    }
  });

  it("a restart at version 8 is a no-op (008 is idempotent)", () => {
    const dbPath = join(tempDir, "restart.sqlite");
    connection = openProjectStore(dbPath);
    runMigrations(connection);

    connection.close();
    connection = openProjectStore(dbPath);
    const restarted = runMigrations(connection);
    expect(restarted.applied).toEqual([]);
    expect(restarted.fromVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(restarted.toVersion).toBe(LATEST_SCHEMA_VERSION);
    for (const table of COST_TABLES) {
      expect(tableNames()).toContain(table);
    }
  });

  it("the cost tables keep integer-money and blame-free invariants (no BLOB, CHECKed states)", () => {
    connection = openProjectStore(join(tempDir, "shape.sqlite"));
    runMigrations(connection);

    const ddlRows = connection.db
      .prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL")
      .all() as unknown as Array<{ name: string; sql: string }>;
    for (const row of ddlRows) {
      expect(row.sql).not.toMatch(/\bBLOB\b/i);
    }

    const attemptDdl = ddlRows.find((row) => row.name === "call_attempt")?.sql ?? "";
    expect(attemptDdl).toMatch(
      /state IN \('APPROVED', 'DISPATCHING', 'SUCCEEDED', 'FAILED_DEFINITE', 'UNKNOWN'\)/,
    );
    expect(attemptDdl).toMatch(/provider_idempotency_key TEXT NOT NULL/);

    const reservationDdl = ddlRows.find((row) => row.name === "reservation")?.sql ?? "";
    expect(reservationDdl).toMatch(/state IN \('OPEN', 'SETTLED', 'RELEASED'\)/);

    const budgetDdl = ddlRows.find((row) => row.name === "project_budget")?.sql ?? "";
    expect(budgetDdl).toMatch(/PRIMARY KEY \(project_id, currency\)/);

    const approvalDdl = ddlRows.find((row) => row.name === "approval")?.sql ?? "";
    expect(approvalDdl).toMatch(
      /approver_kind TEXT NOT NULL CHECK \(approver_kind = 'local_human_operator'\)/,
    );
    expect(approvalDdl).toMatch(/channel TEXT NOT NULL CHECK \(channel = 'local_cli'\)/);
  });
});
