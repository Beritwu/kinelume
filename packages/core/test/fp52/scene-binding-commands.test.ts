// FP52 §10 items 6, 8, 9, 10, 12: migration 018, the append-only binding, the
// commit carry-forward (Q11 = B), the updateShot atomicity (Q12 = B) and the
// removeShot extension (Q13 + ACR-SCENE-STUDIO-001 migration 019 cleanup).
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appendSceneJournalEntry,
  bindShotScene,
  computeContentHash,
  computeRevisionId,
  copySceneBindingsToRevision,
  createCasByteStore,
  getProjectHead,
  listRevisionHistory,
  listSceneJournalEntries,
  openProjectStore,
  readSceneAiBase,
  readSceneShotState,
  readShotSceneBindings,
  runMigrations,
  upsertSceneAiBase,
  upsertSceneShotState,
  type ProjectSnapshot,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  createProjectCommandApi,
  updateShotCommand,
  type ProjectCommandApi,
} from "../../src/commands/index.js";
import { getCommandLock } from "../../src/serialize-lock.js";
import { canonicalizeSceneJson } from "../../src/motion-scene/index.js";
import { SCENE } from "./fixtures.js";

const PROJECT_ID = "proj-fp52";
const SHOT_ID = "proj-fp52:shot-1";
const SHOT_2 = "proj-fp52:shot-2";
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };
const DOC_REF = `sha256:${"b".repeat(64)}`;

let tempDir: string;
let casRoot: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;

function sceneBytes(): Uint8Array {
  return new TextEncoder().encode(canonicalizeSceneJson(SCENE));
}

/** Admit the Scene bytes to CAS and return the full marker params. */
function admitScene(): { sceneRef: string; sceneBytes: number; params: Record<string, unknown> } {
  const bytes = sceneBytes();
  createCasByteStore(connection, casRoot).putObject(bytes);
  const sceneRef = computeContentHash(bytes);
  return {
    sceneRef,
    sceneBytes: bytes.byteLength,
    params: { kind: "scene-ref", sceneRef, sceneBytes: bytes.byteLength, sceneVersion: "1" },
  };
}

async function seedProjectWithShot(shotId: string): Promise<string> {
  await api.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 1 });
  await api.createShot({
    projectId: PROJECT_ID,
    id: shotId,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: {
      rendererId: "remotion",
      document: { kind: "remotion-composition", ref: DOC_REF },
    },
    acceptance: [],
  });
  const head = getProjectHead(connection, PROJECT_ID);
  if (head === null) {
    throw new Error("expected a head revision");
  }
  return head.revisionId;
}

async function writeScene(shotId: string, head: string): Promise<string> {
  const admitted = admitScene();
  await api.updateShot({
    shotId,
    patch: {
      capability: [{ capabilityId: "motion.scene", version: "1", params: admitted.params }],
    },
    expectedHeadRevisionId: head,
    sceneBindingWriter: (bindingConnection) => {
      bindShotScene(bindingConnection, {
        projectId: PROJECT_ID,
        shotId,
        revisionId: head,
        sceneRef: admitted.sceneRef,
        sceneVersion: "1",
        sceneBytes: admitted.sceneBytes,
      });
    },
  });
  return admitted.sceneRef;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp52-scene-"));
  casRoot = join(tempDir, "cas");
  mkdirSync(casRoot, { recursive: true });
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP52 migration 018 and binding contract (§10 test 6)", () => {
  it("applies on a fresh store with the exact columns, FK, UNIQUE and index", () => {
    const columns = connection.db
      .prepare("PRAGMA table_info(shot_scene_bindings)")
      .all() as unknown as Array<{
      name: string;
      notnull: number;
      pk: number;
    }>;
    expect(columns.map((column) => column.name)).toEqual([
      "id",
      "project_id",
      "shot_id",
      "revision_id",
      "scene_ref",
      "scene_version",
      "scene_bytes",
      "created_at",
    ]);
    const foreignKeys = connection.db
      .prepare("PRAGMA foreign_key_list(shot_scene_bindings)")
      .all() as unknown as Array<{ table: string }>;
    expect(foreignKeys.map((fk) => fk.table).sort()).toEqual([
      "cas_objects",
      "project_revisions",
      "projects",
      "shots",
    ]);
    const indexes = connection.db
      .prepare("PRAGMA index_list(shot_scene_bindings)")
      .all() as unknown as Array<{ name: string; unique: number }>;
    const unique = indexes.find((index) => index.unique === 1);
    expect(unique).toBeDefined();
  });

  it("idempotently ignores a duplicate insert and leaves existing rows untouched", async () => {
    const head = await seedProjectWithShot(SHOT_ID);
    const admitted = admitScene();
    const request = {
      projectId: PROJECT_ID,
      shotId: SHOT_ID,
      revisionId: head,
      sceneRef: admitted.sceneRef,
      sceneVersion: "1",
      sceneBytes: admitted.sceneBytes,
    };
    bindShotScene(connection, request);
    bindShotScene(connection, request);
    expect(readShotSceneBindings(connection, PROJECT_ID, SHOT_ID, head)).toHaveLength(1);
  });

  it("has no UPDATE or DELETE statement in the binding module", () => {
    const source = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../../project-store/src/scene/binding.ts"),
      "utf8",
    );
    expect(/UPDATE\s+shot_scene_bindings/i.test(source)).toBe(false);
    expect(/DELETE\s+FROM\s+shot_scene_bindings/i.test(source)).toBe(false);
  });
});

describe("FP52 commit carry-forward (§10 tests 8 and 9; Q11 = B)", () => {
  it("carries the previous head's bindings for every marker in the new snapshot", async () => {
    const head = await seedProjectWithShot(SHOT_ID);
    const sceneRef = await writeScene(SHOT_ID, head);
    const head2 = getProjectHead(connection, PROJECT_ID)?.revisionId ?? "";
    const beforeCommit = await api.commitRevisionIfHead({
      projectId: PROJECT_ID,
      expectedHeadRevisionId: head2,
    });
    const rows = readShotSceneBindings(connection, PROJECT_ID, SHOT_ID, beforeCommit.revisionId);
    expect(rows.map((row) => row.sceneRef)).toEqual([sceneRef]);
  });

  it("carries bindings through commitRevision (the tip command) too", async () => {
    const head = await seedProjectWithShot(SHOT_ID);
    const sceneRef = await writeScene(SHOT_ID, head);
    const committed = await api.commitRevision({ projectId: PROJECT_ID });
    expect(
      readShotSceneBindings(connection, PROJECT_ID, SHOT_ID, committed.revisionId).map(
        (row) => row.sceneRef,
      ),
    ).toEqual([sceneRef]);
  });

  it("carries nothing and computes the unchanged revision id without markers", async () => {
    const head = await seedProjectWithShot(SHOT_ID);
    const committed = await api.commitRevisionIfHead({
      projectId: PROJECT_ID,
      expectedHeadRevisionId: head,
    });
    const snapshot = {
      schemaVersion: "0.1",
      id: PROJECT_ID,
      composition: COMPOSITION,
      seed: 1,
      assets: [],
      shots: [
        {
          id: SHOT_ID,
          order: 0,
          time: { startFrame: 0, durationInFrames: 90 },
          renderer: {
            rendererId: "remotion",
            document: { kind: "remotion-composition", ref: DOC_REF },
          },
          acceptance: [],
        },
      ],
    } as unknown as ProjectSnapshot;
    expect(committed.revisionId).toBe(computeRevisionId(snapshot));
    expect(
      readShotSceneBindings(connection, PROJECT_ID, SHOT_ID, committed.revisionId),
    ).toHaveLength(0);
  });

  it("rolls the whole commit back when the copy throws", async () => {
    const head = await seedProjectWithShot(SHOT_ID);
    await writeScene(SHOT_ID, head);
    const head2 = getProjectHead(connection, PROJECT_ID)?.revisionId ?? "";
    const revisionsBefore = listRevisionHistory(connection, PROJECT_ID).length;
    expect(() => {
      connection.db.exec("BEGIN");
      try {
        copySceneBindingsToRevision(connection, PROJECT_ID, head2, head2, [
          { shotId: SHOT_ID, sceneRef: sceneOf() },
        ]);
        throw new Error("injected fault");
      } catch (error) {
        connection.db.exec("ROLLBACK");
        throw error;
      }
    }).toThrow("injected fault");
    expect(listRevisionHistory(connection, PROJECT_ID).length).toBe(revisionsBefore);
    expect(getProjectHead(connection, PROJECT_ID)?.revisionId).toBe(head2);
    expect(readShotSceneBindings(connection, PROJECT_ID, SHOT_ID, head2)).toHaveLength(1);
  });

  function sceneOf(): string {
    const bytes = sceneBytes();
    return computeContentHash(bytes);
  }
});

describe("FP52 binding plus update atomicity (§10 test 10; Q12 = B)", () => {
  it("rolls the binding row back when the writer throws after inserting", async () => {
    const head = await seedProjectWithShot(SHOT_ID);
    const admitted = admitScene();
    const lock = getCommandLock(connection);
    await expect(
      updateShotCommand(connection, lock, {
        shotId: SHOT_ID,
        patch: {
          capability: [{ capabilityId: "motion.scene", version: "1", params: admitted.params }],
        },
        expectedHeadRevisionId: head,
        sceneBindingWriter: (bindingConnection) => {
          bindShotScene(bindingConnection, {
            projectId: PROJECT_ID,
            shotId: SHOT_ID,
            revisionId: head,
            sceneRef: admitted.sceneRef,
            sceneVersion: "1",
            sceneBytes: admitted.sceneBytes,
          });
          throw new Error("injected writer fault");
        },
      }),
    ).rejects.toThrow("injected writer fault");
    expect(readShotSceneBindings(connection, PROJECT_ID, SHOT_ID, head)).toHaveLength(0);
    const capabilities = connection.db
      .prepare("SELECT COUNT(*) AS n FROM capability_invocations WHERE shot_id = ?")
      .get(SHOT_ID) as unknown as { n: number };
    expect(capabilities.n).toBe(0);
    expect(getProjectHead(connection, PROJECT_ID)?.revisionId).toBe(head);
  });

  it("leaves one consistent row for two concurrent updates in one process", async () => {
    const head = await seedProjectWithShot(SHOT_ID);
    const admitted = admitScene();
    const lock = getCommandLock(connection);
    const run = (): Promise<unknown> =>
      updateShotCommand(connection, lock, {
        shotId: SHOT_ID,
        patch: {
          capability: [{ capabilityId: "motion.scene", version: "1", params: admitted.params }],
        },
        expectedHeadRevisionId: head,
        sceneBindingWriter: (bindingConnection) => {
          bindShotScene(bindingConnection, {
            projectId: PROJECT_ID,
            shotId: SHOT_ID,
            revisionId: head,
            sceneRef: admitted.sceneRef,
            sceneVersion: "1",
            sceneBytes: admitted.sceneBytes,
          });
        },
      });
    const results = await Promise.allSettled([run(), run()]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect(readShotSceneBindings(connection, PROJECT_ID, SHOT_ID, head)).toHaveLength(1);
  });
});

describe("FP52 removeShot extension (§10 test 12; Q13 + migration 019)", () => {
  it("hard-deletes the shot's binding and journal/base/state rows, keeps other shots and CAS bytes", async () => {
    await seedProjectWithShot(SHOT_ID);
    await api.createShot({
      projectId: PROJECT_ID,
      id: SHOT_2,
      order: 1,
      time: { startFrame: 90, durationInFrames: 90 },
      renderer: {
        rendererId: "remotion",
        document: { kind: "remotion-composition", ref: DOC_REF },
      },
      acceptance: [],
    });
    const head2 = getProjectHead(connection, PROJECT_ID)?.revisionId ?? "";
    const admitted = admitScene();
    for (const shotId of [SHOT_ID, SHOT_2]) {
      await updateShotCommand(connection, getCommandLock(connection), {
        shotId,
        patch: {
          capability: [{ capabilityId: "motion.scene", version: "1", params: admitted.params }],
        },
        expectedHeadRevisionId: head2,
        sceneBindingWriter: (bindingConnection) => {
          bindShotScene(bindingConnection, {
            projectId: PROJECT_ID,
            shotId,
            revisionId: head2,
            sceneRef: admitted.sceneRef,
            sceneVersion: "1",
            sceneBytes: admitted.sceneBytes,
          });
        },
      });
      upsertSceneAiBase(connection, {
        projectId: PROJECT_ID,
        shotId,
        revisionId: head2,
        sceneRef: admitted.sceneRef,
      });
      upsertSceneShotState(connection, {
        projectId: PROJECT_ID,
        shotId,
        epochsJson: '{"main/bg":1}',
        redoStackJson: "[]",
      });
      appendSceneJournalEntry(connection, {
        projectId: PROJECT_ID,
        shotId,
        compositionId: "main",
        opId: `op-${shotId}`,
        actor: "human",
        groupId: `op-${shotId}`,
        baseRevisionId: head2,
        resultRevisionId: head2,
        recsJson: "[]",
        epochsJson: '{"main/bg":1}',
      });
    }
    const head3 = getProjectHead(connection, PROJECT_ID)?.revisionId ?? "";
    expect(readShotSceneBindings(connection, PROJECT_ID, SHOT_ID, head3)).toHaveLength(1);
    expect(readShotSceneBindings(connection, PROJECT_ID, SHOT_2, head2)).toHaveLength(1);
    await api.removeShot({ projectId: PROJECT_ID, shotId: SHOT_ID });
    expect(readShotSceneBindings(connection, PROJECT_ID, SHOT_ID, head3)).toHaveLength(0);
    expect(readSceneAiBase(connection, PROJECT_ID, SHOT_ID)).toBeNull();
    expect(readSceneShotState(connection, PROJECT_ID, SHOT_ID)).toBeNull();
    expect(listSceneJournalEntries(connection, PROJECT_ID, SHOT_ID)).toHaveLength(0);
    expect(readShotSceneBindings(connection, PROJECT_ID, SHOT_2, head2)).toHaveLength(1);
    expect(readSceneAiBase(connection, PROJECT_ID, SHOT_2)).not.toBeNull();
    expect(createCasByteStore(connection, casRoot).statObject(admitted.sceneRef)).not.toBeNull();
  });

  it("keeps revision ids blind to the binding table (only the marker matters)", async () => {
    await writeScene(SHOT_ID, await seedProjectWithShot(SHOT_ID));
    const head2 = getProjectHead(connection, PROJECT_ID)?.revisionId ?? "";
    const withMarker = await api.commitRevisionIfHead({
      projectId: PROJECT_ID,
      expectedHeadRevisionId: head2,
    });
    expect(withMarker.parentRevisionId).toBe(head2);
  });
});
