// FP50-command-layer-fixes §10 items 1-5 — `removeShot` hard-deletes the whole
// subgraph of the removed Shot (ACR-FACTORY-FP50-001, owner "批准a": Option A).
//
// Before the fix a Shot that owns an acceptance set (created with acceptance or
// patched in) or a `shot_media_bindings` row could not be removed: the command
// never deleted `shot_acceptance_refs` / `shot_media_bindings`, so with
// `PRAGMA foreign_keys = ON` the first DELETE failed with
// `FOREIGN KEY constraint failed`, the transaction rolled back and the Shot
// stayed, on every retry. These tests exercise the REAL command API over a REAL
// `node:sqlite` store: no mock is the unit under test.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  appendSceneJournalEntry,
  bindShotMedia,
  bindShotScene,
  getProjectHead,
  ingestAsset,
  listShotMediaBindings,
  openProjectStore,
  runMigrations,
  upsertSceneAiBase,
  upsertSceneShotState,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  ShotNotFoundError,
  StaleRevisionError,
  createProjectCommandApi,
  type ProjectCommandApi,
} from "../../src/index.js";

const PROJECT_ID = "proj-fp50-remove";
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };
const DOC_REF = `sha256:${"b".repeat(64)}`;

let tempDir: string;
let casRoot: string;
let sourceDir: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;

function countRows(table: string): number {
  const row = connection.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as unknown as {
    n: number;
  };
  return row.n;
}

function headRevisionId(): string {
  const head = getProjectHead(connection, PROJECT_ID);
  return head === null ? "" : head.revisionId;
}

function shotExists(shotId: string): boolean {
  return connection.db.prepare("SELECT 1 FROM shots WHERE id = ?").get(shotId) !== undefined;
}

function acceptanceEntityIds(shotId: string): number[] {
  return (
    connection.db
      .prepare("SELECT id FROM acceptance_refs WHERE shot_id = ? ORDER BY id")
      .all(shotId) as unknown as Array<{ id: number }>
  ).map((row) => row.id);
}

function acceptanceLinkCount(shotId: string): number {
  const row = connection.db
    .prepare("SELECT COUNT(*) AS n FROM shot_acceptance_refs WHERE shot_id = ?")
    .get(shotId) as unknown as { n: number };
  return row.n;
}

function rowsNamingShot(table: string, shotId: string): number {
  const row = connection.db
    .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE shot_id = ?`)
    .get(shotId) as unknown as { n: number };
  return row.n;
}

/** Every table that carries a foreign key to `shots(id)` (discovered, not hard-coded). */
function tablesReferencingShots(): string[] {
  const tables = (
    connection.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as unknown as Array<{ name: string }>
  ).map((row) => row.name);
  const found: string[] = [];
  for (const table of tables) {
    const fks = connection.db
      .prepare(`PRAGMA foreign_key_list(${table})`)
      .all() as unknown as Array<{ table: string }>;
    if (fks.some((fk) => fk.table === "shots")) {
      found.push(table);
    }
  }
  return found.sort();
}

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(8 + 4 + 4 + 4 + 4 + 4 + 12);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 33);
  return bytes;
}

function ingest(name: string): string {
  const path = join(sourceDir, name);
  writeFileSync(path, png(16, 16));
  return ingestAsset(
    connection,
    casRoot,
    { projectId: PROJECT_ID, source: path, declaredKind: "image" },
    { allowedSourceRoots: [sourceDir] },
  ).ref;
}

async function createShot(
  id: string,
  order: number,
  acceptance: ReadonlyArray<{ specId: string }>,
): Promise<void> {
  await api.createShot({
    projectId: PROJECT_ID,
    id,
    order,
    time: { startFrame: order * 30, durationInFrames: 30 },
    renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: DOC_REF } },
    acceptance,
  });
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp50-remove-"));
  casRoot = join(tempDir, "cas");
  sourceDir = join(tempDir, "sources");
  mkdirSync(sourceDir, { recursive: true });
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
  await api.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 7 });
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP50 §10.1 removeShot with acceptance (B1)", () => {
  it("removes a Shot created with a non-empty acceptance set and empties its tables", async () => {
    await createShot(`${PROJECT_ID}:shot-1`, 0, [{ specId: "A" }, { specId: "B" }]);
    expect(countRows("shot_acceptance_refs")).toBe(2);

    const removed = await api.removeShot({ projectId: PROJECT_ID, shotId: `${PROJECT_ID}:shot-1` });
    expect(removed.shotId).toBe(`${PROJECT_ID}:shot-1`);

    expect(shotExists(`${PROJECT_ID}:shot-1`)).toBe(false);
    expect(countRows("acceptance_refs")).toBe(0);
    expect(countRows("shot_acceptance_refs")).toBe(0);
    expect(countRows("renderer_bindings")).toBe(0);
  });

  it("removes a Shot whose acceptance was patched in through updateShot", async () => {
    await createShot(`${PROJECT_ID}:shot-1`, 0, []);
    await api.updateShot({
      shotId: `${PROJECT_ID}:shot-1`,
      patch: { acceptance: [{ specId: "patched" }] },
    });
    expect(countRows("shot_acceptance_refs")).toBe(1);

    await api.removeShot({ projectId: PROJECT_ID, shotId: `${PROJECT_ID}:shot-1` });
    expect(shotExists(`${PROJECT_ID}:shot-1`)).toBe(false);
    expect(countRows("acceptance_refs")).toBe(0);
    expect(countRows("shot_acceptance_refs")).toBe(0);
  });

  it("deletes every entity row of the Shot, including entities unlinked by a later patch", async () => {
    await createShot(`${PROJECT_ID}:shot-1`, 0, [{ specId: "first" }]);
    await api.updateShot({
      shotId: `${PROJECT_ID}:shot-1`,
      patch: { acceptance: [{ specId: "second" }] },
    });
    // Two entity rows exist (the first is unlinked but append-only history).
    expect(countRows("acceptance_refs")).toBe(2);

    await api.removeShot({ projectId: PROJECT_ID, shotId: `${PROJECT_ID}:shot-1` });
    expect(countRows("acceptance_refs")).toBe(0);
    expect(countRows("shot_acceptance_refs")).toBe(0);
  });
});

describe("FP50 §10.2 removeShot with a media binding (B1)", () => {
  it("removes the Shot and its binding rows, leaving an unrelated Shot untouched", async () => {
    const otherShot = `${PROJECT_ID}:shot-2`;
    await createShot(`${PROJECT_ID}:shot-1`, 0, []);
    await createShot(otherShot, 1, [{ specId: "other-acceptance" }]);
    const ref = ingest("clip.png");
    const revisionId = headRevisionId();
    bindShotMedia(connection, {
      projectId: PROJECT_ID,
      shotId: `${PROJECT_ID}:shot-1`,
      revisionId,
      assetRef: ref,
    });
    bindShotMedia(connection, {
      projectId: PROJECT_ID,
      shotId: otherShot,
      revisionId,
      assetRef: ref,
    });
    expect(listShotMediaBindings(connection, `${PROJECT_ID}:shot-1`)).toHaveLength(1);
    expect(listShotMediaBindings(connection, otherShot)).toHaveLength(1);

    await api.removeShot({ projectId: PROJECT_ID, shotId: `${PROJECT_ID}:shot-1` });

    expect(shotExists(`${PROJECT_ID}:shot-1`)).toBe(false);
    expect(listShotMediaBindings(connection, `${PROJECT_ID}:shot-1`)).toHaveLength(0);
    // The other Shot keeps its binding and its acceptance rows.
    expect(listShotMediaBindings(connection, otherShot)).toHaveLength(1);
    expect(rowsNamingShot("acceptance_refs", otherShot)).toBe(1);
    expect(acceptanceLinkCount(otherShot)).toBe(1);
    expect(shotExists(otherShot)).toBe(true);
  });
});

describe("FP50 §10.3 table-coverage guard (B1)", () => {
  it("removeShot empties every table that has a foreign key to shots(id)", async () => {
    const shotId = `${PROJECT_ID}:shot-full`;
    await createShot(shotId, 0, [{ specId: "A" }, { specId: "B" }]);
    await api.updateShot({
      shotId,
      patch: {
        capability: [
          {
            capabilityId: "transition",
            version: "1.0.0",
            params: { style: "fade", durationInFrames: 10 },
          },
        ],
      },
    });
    // A legacy escape-hatch row (the admission path is exercised in
    // escape-hatch-admission.test.ts); the coverage guard only needs the table
    // populated.
    connection.db
      .prepare("INSERT INTO escape_hatches (shot_id, renderer_id, document_ref) VALUES (?, ?, ?)")
      .run(shotId, "remotion", `sha256:${"c".repeat(64)}`);
    const ref = ingest("bound.png");
    const revId = headRevisionId();
    bindShotMedia(connection, {
      projectId: PROJECT_ID,
      shotId,
      revisionId: revId,
      assetRef: ref,
    });
    // Populate migration-018/019 shot-scoped Scene & Studio tables so the dynamic
    // FK table-coverage guard verifies `removeShot` empties them too.
    bindShotScene(connection, {
      projectId: PROJECT_ID,
      shotId,
      revisionId: revId,
      sceneRef: ref,
      sceneVersion: "1",
      sceneBytes: 64,
    });
    appendSceneJournalEntry(connection, {
      projectId: PROJECT_ID,
      shotId,
      compositionId: "main",
      opId: "cov-op-1",
      actor: "human",
      groupId: "cov-g-1",
      baseRevisionId: revId,
      resultRevisionId: revId,
      recsJson: "[]",
      epochsJson: "{}",
    });
    upsertSceneAiBase(connection, {
      projectId: PROJECT_ID,
      shotId,
      revisionId: revId,
      sceneRef: ref,
    });
    upsertSceneShotState(connection, {
      projectId: PROJECT_ID,
      shotId,
      epochsJson: "{}",
      redoStackJson: "[]",
    });

    const referencing = tablesReferencingShots();
    // The guard is only meaningful if it discovers the real referencing tables.
    expect(referencing).toEqual(
      expect.arrayContaining([
        "renderer_bindings",
        "capability_invocations",
        "acceptance_refs",
        "escape_hatches",
        "shot_acceptance_refs",
        "shot_media_bindings",
        "shot_scene_bindings",
        "scene_edit_journal",
        "scene_ai_bases",
        "scene_shot_state",
      ]),
    );
    for (const table of referencing) {
      expect(
        rowsNamingShot(table, shotId),
        `${table} must be populated before removal`,
      ).toBeGreaterThan(0);
    }

    await api.removeShot({ projectId: PROJECT_ID, shotId });

    for (const table of referencing) {
      expect(rowsNamingShot(table, shotId), `${table} still names the removed Shot`).toBe(0);
    }
    expect(countRows("provenance_edges")).toBe(0);
  });
});

describe("FP50 §10.4 append-only identity preserved (B1)", () => {
  it("never reuses a freed acceptance id and leaves no dangling acceptance edge", async () => {
    await createShot(`${PROJECT_ID}:shot-1`, 0, [{ specId: "A" }]);
    const [freedId] = acceptanceEntityIds(`${PROJECT_ID}:shot-1`);
    expect(freedId).toBeDefined();

    await api.removeShot({ projectId: PROJECT_ID, shotId: `${PROJECT_ID}:shot-1` });

    // No provenance edge may still name a deleted acceptance entity.
    const dangling = connection.db
      .prepare(
        "SELECT COUNT(*) AS n FROM provenance_edges WHERE " +
          "(from_node_kind = 'acceptance_ref' AND from_node_id = ?) OR " +
          "(to_node_kind = 'acceptance_ref' AND to_node_id = ?)",
      )
      .get(String(freedId), String(freedId)) as unknown as { n: number };
    expect(dangling.n).toBe(0);

    // A new acceptance reference receives an id greater than the freed one.
    await createShot(`${PROJECT_ID}:shot-2`, 0, [{ specId: "B" }]);
    const [newId] = acceptanceEntityIds(`${PROJECT_ID}:shot-2`);
    expect(newId).toBeGreaterThan(freedId as number);
  });

  it("rolls back everything when a failure occurs inside the delete transaction", async () => {
    await createShot(`${PROJECT_ID}:shot-1`, 0, [{ specId: "A" }]);
    const before = {
      shots: countRows("shots"),
      acceptance: countRows("acceptance_refs"),
      links: countRows("shot_acceptance_refs"),
      edges: countRows("provenance_edges"),
    };
    connection.db.exec(
      "CREATE TRIGGER fp50_force_rollback BEFORE DELETE ON shots " +
        "BEGIN SELECT RAISE(ABORT, 'fp50 forced rollback'); END;",
    );

    await expect(
      api.removeShot({ projectId: PROJECT_ID, shotId: `${PROJECT_ID}:shot-1` }),
    ).rejects.toThrow(/fp50 forced rollback/);

    expect(countRows("shots")).toBe(before.shots);
    expect(countRows("acceptance_refs")).toBe(before.acceptance);
    expect(countRows("shot_acceptance_refs")).toBe(before.links);
    expect(countRows("provenance_edges")).toBe(before.edges);
  });
});

describe("FP50 §10.5 removeShot CAS and not-found unchanged", () => {
  it("rejects a stale expected head and keeps the Shot", async () => {
    await createShot(`${PROJECT_ID}:shot-1`, 0, []);
    await expect(
      api.removeShot({
        projectId: PROJECT_ID,
        shotId: `${PROJECT_ID}:shot-1`,
        expectedHeadRevisionId: "sha256:stale",
      }),
    ).rejects.toBeInstanceOf(StaleRevisionError);
    expect(shotExists(`${PROJECT_ID}:shot-1`)).toBe(true);
  });

  it("raises ShotNotFoundError on a second removal of the same Shot", async () => {
    await createShot(`${PROJECT_ID}:shot-1`, 0, []);
    await api.removeShot({ projectId: PROJECT_ID, shotId: `${PROJECT_ID}:shot-1` });
    await expect(
      api.removeShot({ projectId: PROJECT_ID, shotId: `${PROJECT_ID}:shot-1` }),
    ).rejects.toBeInstanceOf(ShotNotFoundError);
  });
});
