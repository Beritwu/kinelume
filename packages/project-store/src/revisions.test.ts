// N02-03 project store revision model — tests.
//
// Covers node document §10 (Tests Required) and §11 (Acceptance Criteria).
// Proof category for a project-store/state node is Code + Test + State
// (PROOF_PROTOCOL.md §3); the schema/migration state is asserted here.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LATEST_SCHEMA_VERSION,
  canonicalizeProjectSnapshot,
  computeSnapshotHash,
  getLatestRevision,
  getRevision,
  insertRevision,
  listRevisionHistory,
  openProjectStore,
  runMigrations,
  type ProjectSnapshot,
  type ProjectStoreConnection,
} from "./index.js";
import * as revisionModule from "./revisions.js";

const PROJECT_ID = "proj-1";
const ASSET_REF = `sha256:${"a".repeat(64)}`;

const BASE_SNAPSHOT: ProjectSnapshot = {
  schemaVersion: "0.1",
  id: PROJECT_ID,
  composition: { width: 1920, height: 1080, fps: 30, durationInFrames: 90 },
  seed: 42,
  assets: [],
  shots: [
    {
      id: "shot-1",
      order: 0,
      time: { startFrame: 0, durationInFrames: 90 },
      renderer: {
        rendererId: "canvas",
        document: { kind: "canvas", ref: ASSET_REF },
      },
      acceptance: [],
    },
  ],
};

let tempDir: string;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

function openStoreWithProject(name: string): ProjectStoreConnection {
  const connection = openProjectStore(storePath(name));
  runMigrations(connection);
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT_ID, "0.1", "{}", 42);
  return connection;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-03-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("N02-03 project store revision model", () => {
  it("§11.1: the first revision has a null parent and is read back by getRevision/getLatestRevision", () => {
    const connection = openStoreWithProject("first");
    try {
      const created = insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: BASE_SNAPSHOT,
        createdAt: "2026-01-01T00:00:00.000Z",
      });

      expect(created.parentRevisionId).toBeNull();
      expect(created.revisionId).toBe(computeSnapshotHash(BASE_SNAPSHOT));
      expect(created.revisionId).toMatch(/^sha256:[0-9a-f]{64}$/);

      const readBack = getRevision(connection, created.revisionId);
      expect(readBack).toEqual(created);

      const latest = getLatestRevision(connection, PROJECT_ID);
      expect(latest?.revisionId).toBe(created.revisionId);
    } finally {
      connection.close();
    }
  });

  it("§11.2 / §9: a child revision links to its parent and listRevisionHistory is newest→oldest", () => {
    const connection = openStoreWithProject("chain");
    try {
      const first = insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: BASE_SNAPSHOT,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      const second = insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: { ...BASE_SNAPSHOT, seed: 43 },
        parentRevisionId: first.revisionId,
        createdAt: "2026-01-02T00:00:00.000Z",
      });

      const history = listRevisionHistory(connection, PROJECT_ID);
      expect(history).toHaveLength(2);
      expect(history[0]?.revisionId).toBe(second.revisionId);
      expect(history[1]?.revisionId).toBe(first.revisionId);

      // §9 invariant: each element's parent is the next element (last is null).
      expect(history[0]?.parentRevisionId).toBe(history[1]?.revisionId);
      expect(history[1]?.parentRevisionId).toBeNull();

      expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(second.revisionId);
    } finally {
      connection.close();
    }
  });

  it("§11.3: identical logical snapshots with different key order hash identically", () => {
    const orderedA: ProjectSnapshot = {
      schemaVersion: "0.1",
      id: PROJECT_ID,
      composition: { width: 1920, height: 1080, fps: 30, durationInFrames: 90 },
      seed: 42,
      assets: [{ id: ASSET_REF, kind: "image", meta: { width: 10, height: 20 } }],
      shots: [],
    };
    // Same content, every object's keys written in a different runtime order.
    const orderedB: ProjectSnapshot = {
      shots: [],
      assets: [{ kind: "image", meta: { height: 20, width: 10 }, id: ASSET_REF }],
      seed: 42,
      composition: { durationInFrames: 90, fps: 30, height: 1080, width: 1920 },
      id: PROJECT_ID,
      schemaVersion: "0.1",
    };

    expect(computeSnapshotHash(orderedA)).toBe(computeSnapshotHash(orderedB));
    expect(canonicalizeProjectSnapshot(orderedA)).toBe(canonicalizeProjectSnapshot(orderedB));
    expect(computeSnapshotHash(orderedA)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("§10: a non-object snapshot is rejected by canonicalization", () => {
    expect(() => canonicalizeProjectSnapshot(42)).toThrow(TypeError);
    expect(() => canonicalizeProjectSnapshot(null)).toThrow(TypeError);
  });

  it("§11.4 / §10: a parent_revision_id pointing at a missing revision is rejected by the foreign key", () => {
    const connection = openStoreWithProject("fk");
    try {
      expect(() =>
        insertRevision(connection, {
          projectId: PROJECT_ID,
          snapshot: { ...BASE_SNAPSHOT, seed: 7 },
          parentRevisionId: `sha256:${"0".repeat(64)}`,
          createdAt: "2026-01-03T00:00:00.000Z",
        }),
      ).toThrow(/foreign key/i);
    } finally {
      connection.close();
    }
  });

  it("§10: getRevision returns null for an unknown id and history is empty for an unknown project", () => {
    const connection = openStoreWithProject("empty");
    try {
      expect(getRevision(connection, `sha256:${"f".repeat(64)}`)).toBeNull();
      expect(listRevisionHistory(connection, "no-such-project")).toEqual([]);
      expect(getLatestRevision(connection, "no-such-project")).toBeNull();
    } finally {
      connection.close();
    }
  });

  it("§10/§8: no update/delete code path is exposed; append-only is a code-layer, not DB-layer, guarantee", () => {
    const exportedNames = Object.keys(revisionModule);
    expect(exportedNames.some((name) => /update|delete|drop|remove|mutate|set/i.test(name))).toBe(
      false,
    );

    const connection = openStoreWithProject("immutable");
    try {
      const revision = insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: BASE_SNAPSHOT,
        createdAt: "2026-01-01T00:00:00.000Z",
      });

      // A raw SQL UPDATE is still observable: SQLite has no built-in immutability
      // constraint. Immutability is guaranteed because `revisions.ts` exposes no
      // such path (asserted above), per node §8/§10.
      connection.db
        .prepare("UPDATE project_revisions SET snapshot_json = ? WHERE revision_id = ?")
        .run("{}", revision.revisionId);
      expect(getRevision(connection, revision.revisionId)?.snapshot).toEqual({});
    } finally {
      connection.close();
    }
  });

  it("§10/§11: a second run of migrations leaves the revision chain intact (schema version stays at latest)", () => {
    const connection = openStoreWithProject("idempotent");
    try {
      insertRevision(connection, {
        projectId: PROJECT_ID,
        snapshot: BASE_SNAPSHOT,
        createdAt: "2026-01-01T00:00:00.000Z",
      });

      const rerun = runMigrations(connection);
      expect(rerun.applied).toEqual([]);
      expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(
        computeSnapshotHash(BASE_SNAPSHOT),
      );

      const versionRow = connection.db
        .prepare("SELECT MAX(version) AS version FROM schema_meta")
        .get() as unknown as { version: number };
      expect(versionRow.version).toBe(LATEST_SCHEMA_VERSION);
    } finally {
      connection.close();
    }
  });
});
