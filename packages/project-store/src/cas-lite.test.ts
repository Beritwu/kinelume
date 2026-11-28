// N02-04 CAS-lite content addressing — tests.
//
// Covers node document §10 (Tests Required) and §11 (Acceptance Criteria).
// Proof category for a project-store/state node is Code + Test + State
// (PROOF_PROTOCOL.md §3); the three CAS reference tables are asserted here.
//
// The per-node test files live under `src/**` (not the `test/` directory named
// in node §7) because the frozen root `vitest.config.ts` discovers only
// `packages/*/src/**/*.test.ts` (N01-03). Recorded as a deviation in §14.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CAS_CATEGORIES,
  computeCapabilityParamsHash,
  computeCasPath,
  computeProjectRevisionRef,
  computeSnapshotHash,
  LATEST_SCHEMA_VERSION,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "./index.js";
import * as casModule from "./cas/index.js";
import * as derivedCacheKeyModule from "./cas/derived-cache-key.js";

const HASH_A = `sha256:${"ab".repeat(32)}`; // first two hex chars "ab"
const HASH_B = `sha256:${"cd".repeat(32)}`; // first two hex chars "cd"

let tempDir: string;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

function openMigratedStore(name: string): ProjectStoreConnection {
  const connection = openProjectStore(storePath(name));
  runMigrations(connection);
  return connection;
}

function primaryKeyColumns(connection: ProjectStoreConnection, table: string): string[] {
  const rows = connection.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{
    name: string;
    pk: number;
  }>;
  return rows
    .filter((row) => row.pk === 1)
    .map((row) => row.name)
    .sort();
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-04-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("N02-04 CAS-lite content addressing", () => {
  it("§10: computeCasPath is deterministic for the same hash+category and differs for different hashes", () => {
    for (const category of Object.values(CAS_CATEGORIES)) {
      const first = computeCasPath(HASH_A, category);
      const second = computeCasPath(HASH_A, category);
      expect(first).toBe(second);
      expect(computeCasPath(HASH_B, category)).not.toBe(first);
    }
  });

  it("§10: computeCasPath follows <category>/<first2>/<last62> with a two-char bucket", () => {
    const path = computeCasPath(HASH_A, CAS_CATEGORIES.assets);
    const segments = path.split("/");
    expect(segments).toHaveLength(3);
    expect(segments[0]).toBe("assets");
    expect(segments[1]).toBe("ab");
    expect(segments[2]).toHaveLength(62);
    expect(segments[2]).toBe(HASH_A.slice("sha256:".length + 2));
    expect(path).toMatch(/^assets\/ab\/[0-9a-f]{62}$/);
  });

  it("§10: computeCasPath rejects a malformed hash or category", () => {
    expect(() => computeCasPath("not-a-hash", "assets")).toThrow(TypeError);
    expect(() => computeCasPath(`sha256:${"A".repeat(64)}`, "assets")).toThrow(TypeError);
    expect(() => computeCasPath(HASH_A, "../escape")).toThrow(TypeError);
    expect(() => computeCasPath(HASH_A, "nested/category")).toThrow(TypeError);
  });

  it("§11.3 / §10: capability params hash is order-independent, for flat and nested params", () => {
    const flatA = { fps: 30, width: 1920, height: 1080 };
    const flatB = { height: 1080, fps: 30, width: 1920 };
    expect(computeCapabilityParamsHash(flatA)).toBe(computeCapabilityParamsHash(flatB));

    const nestedA = { codec: "h264", filters: { gamma: 1.2, bright: 0.1 } };
    const nestedB = { filters: { bright: 0.1, gamma: 1.2 }, codec: "h264" };
    expect(computeCapabilityParamsHash(nestedA)).toBe(computeCapabilityParamsHash(nestedB));

    expect(computeCapabilityParamsHash(flatA)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("§10: a changed capability param value changes the hash", () => {
    expect(computeCapabilityParamsHash({ fps: 30 })).not.toBe(
      computeCapabilityParamsHash({ fps: 60 }),
    );
  });

  it("§9 / §10: the project revision reference reuses N02-03 computeSnapshotHash verbatim", () => {
    const snapshot = {
      schemaVersion: "0.1",
      id: "proj-1",
      composition: { width: 1920, height: 1080, fps: 30, durationInFrames: 90 },
      seed: 42,
      assets: [],
      shots: [],
    };
    expect(computeProjectRevisionRef(snapshot)).toBe(computeSnapshotHash(snapshot));
    expect(computeProjectRevisionRef(snapshot)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("§11.4 / §10: after migration the three CAS tables exist with content_hash as primary key", () => {
    const connection = openMigratedStore("tables");
    try {
      const names = (
        connection.db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as unknown as Array<{ name: string }>
      ).map((row) => row.name);

      for (const table of ["cas_assets", "cas_renderer_documents", "cas_capability_params"]) {
        expect(names).toContain(table);
        expect(primaryKeyColumns(connection, table)).toEqual(["content_hash"]);
      }

      const versionRow = connection.db
        .prepare("SELECT MAX(version) AS version FROM schema_meta")
        .get() as unknown as { version: number };
      expect(versionRow.version).toBe(LATEST_SCHEMA_VERSION);
      // Was 4 under N02-05; N02-06-FIX-01 appends migration
      // 005-acceptance-ref-identity and ACR-001's line appends 006-project-heads,
      // FP02's ACR-FACTORY-FP02-001 appends 007-renderer-document-registry and
      // FP31 appends 008-cost-governance, each necessarily raising the highest
      // schema version. Registered as maintenance (Finding AF-N02-06-001;
      // migration-005 fork resolved by AGG-ACR-INTEGRATION-01, project-heads
      // renumbered 005 -> 006); FP14's ACR-FACTORY-FP14-001 appends
      // 011-evidence-cas.
      expect(LATEST_SCHEMA_VERSION).toBe(27);
    } finally {
      connection.close();
    }
  });

  it("§10 / AI-10: no CAS table declares a BLOB column", () => {
    const connection = openMigratedStore("no-blob");
    try {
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

  it("§11.5 / §8: the CAS surface exposes no cache-hit / lookup / file-IO function", () => {
    const forbidden = /(hit|lookup|skip|reuse)/i;
    const exported = [...Object.keys(casModule), ...Object.keys(derivedCacheKeyModule)];
    expect(exported.filter((name) => forbidden.test(name))).toEqual([]);
  });
});
