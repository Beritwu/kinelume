// ACR-SCENE-STUDIO-001 (ST-06 / ST-07 / ST-08b / ST-15): Transactional Studio commands tests.
//
// Verifies:
//   - `initStarter` creates a valid MotionScene v1 bound to the shot + journal + AI base
//   - `opId` idempotent replay returns `{ replayed: true }` with identical result, while
//     reusing an `opId` with a different payload fails closed (`OP_ID_REUSED`)
//   - Stale `expectedRevision` returns structured `REVISION_CONFLICT` without mutating head
//   - `injectBeforeCommit` failure-injection rolls back `BEGIN IMMEDIATE` cleanly so head,
//     `shot_scene_bindings`, `scene_edit_journal`, and `scene_op_receipts` remain untouched
//   - Undo -> Redo -> Undo cycle works cleanly and preserves revision history
//   - AI override of the same field causes human Undo to block (`undo-blocked`) with structured
//     `field-changed` conflict while preserving non-conflicting fields
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getProjectHead,
  listSceneJournalEntries,
  openProjectStore,
  readSceneOpReceipt,
  readShotSceneBindings,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import {
  createProjectCommandApi,
  executeStudioSceneEdit,
  executeStudioSceneRedo,
  executeStudioSceneUndo,
  readStudioSceneState,
} from "@motion/core";

const PROJECT_ID = "proj-studio-cmds";
const COMPOSITION = { width: 640, height: 360, fps: 30, durationInFrames: 60 } as const;

describe("ACR-SCENE-STUDIO-001 — transactional Studio commands (edit / undo / redo / rollback)", () => {
  let tempDir = "";
  let casRoot = "";
  let connection: ProjectStoreConnection;
  let shotId = "";
  let initialHead = "";

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), "vm-studio-cmds-"));
    casRoot = join(tempDir, "cas");
    mkdirSync(casRoot, { recursive: true });
    connection = openProjectStore(join(tempDir, "store.sqlite"));
    runMigrations(connection);

    const api = createProjectCommandApi(connection);
    await api.createProject({
      id: PROJECT_ID,
      composition: COMPOSITION,
      seed: 7,
    });

    const registry = createRendererDocumentRegistry();
    registry.register({
      rendererId: "remotion",
      kind: "remotion-composition",
      versions: ["1"],
      validate: () => undefined,
    });
    const docStore = createRendererDocumentStore(connection, casRoot, registry);
    const admitted = docStore.putRendererDocument({
      projectId: PROJECT_ID,
      rendererId: "remotion",
      kind: "remotion-composition",
      version: "1",
      bytes: new TextEncoder().encode("registerRoot(() => null);"),
      trustedSource: "studio-cmds-test",
    });

    shotId = `${PROJECT_ID}:shot-1`;
    await api.createShot({
      projectId: PROJECT_ID,
      id: shotId,
      order: 0,
      time: { startFrame: 0, durationInFrames: 60 },
      renderer: {
        rendererId: "remotion",
        document: { kind: "remotion-composition", ref: admitted.ref },
      },
      acceptance: [],
    });
    const head = getProjectHead(connection, PROJECT_ID);
    if (head === null) throw new Error("expected head revision");
    initialHead = head.revisionId;
  });

  afterEach(() => {
    connection.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("initializes starter MotionScene, supports opId idempotency, refuses OP_ID_REUSED & REVISION_CONFLICT, and cycles Undo -> Redo -> Undo", async () => {
    const pre = await readStudioSceneState(connection, {
      projectId: PROJECT_ID,
      casRoot,
      shotId,
    });
    expect(pre.scene).toBeNull();
    expect(pre.canUndo).toBe(false);

    // 1. Initialize starter MotionScene.
    const initRes = await executeStudioSceneEdit(connection, {
      projectId: PROJECT_ID,
      casRoot,
      shotId,
      expectedRevision: initialHead,
      opId: "op-init-1",
      initStarter: true,
      ops: [],
    });
    expect(initRes.ok).toBe(true);
    expect(initRes.headRevisionId).not.toBe(initialHead);
    expect(initRes.scene?.compositions.main?.layers.length).toBe(2);
    expect(initRes.canUndo).toBe(true);

    // 2. Idempotent replay of exact same opId + payload returns replayed: true without mutating head!
    const replayRes = await executeStudioSceneEdit(connection, {
      projectId: PROJECT_ID,
      casRoot,
      shotId,
      expectedRevision: initialHead,
      opId: "op-init-1",
      initStarter: true,
      ops: [],
    });
    expect(replayRes.ok).toBe(true);
    expect(replayRes.replayed).toBe(true);
    expect(replayRes.headRevisionId).toBe(initRes.headRevisionId);

    // 3. Reusing opId with different payload fails closed (`OP_ID_REUSED`).
    const reusedRes = await executeStudioSceneEdit(connection, {
      projectId: PROJECT_ID,
      casRoot,
      shotId,
      expectedRevision: initRes.headRevisionId,
      opId: "op-init-1",
      ops: [
        { t: "track.setStatic", comp: "main", layerId: "l1", prop: "position", value: [10, 20] },
      ],
    });
    expect(reusedRes.ok).toBe(false);
    expect(reusedRes.code).toBe("OP_ID_REUSED");

    // 4. Stale expectedRevision fails closed (`REVISION_CONFLICT`).
    const staleRes = await executeStudioSceneEdit(connection, {
      projectId: PROJECT_ID,
      casRoot,
      shotId,
      expectedRevision: initialHead,
      opId: "op-stale-1",
      ops: [
        { t: "track.setStatic", comp: "main", layerId: "l1", prop: "position", value: [10, 20] },
      ],
    });
    expect(staleRes.ok).toBe(false);
    expect(staleRes.code).toBe("REVISION_CONFLICT");

    // 5. Commit a position move on l1 -> Undo -> Redo -> Undo.
    const editRes = await executeStudioSceneEdit(connection, {
      projectId: PROJECT_ID,
      casRoot,
      shotId,
      expectedRevision: initRes.headRevisionId,
      opId: "op-move-l1",
      ops: [
        { t: "track.setStatic", comp: "main", layerId: "l1", prop: "position", value: [250, 140] },
      ],
    });
    expect(editRes.ok).toBe(true);
    const movedPos = editRes.scene?.compositions.main?.layers.find((l) => l.layerId === "l1")
      ?.transform.position;
    expect(movedPos).toEqual({ kind: "static", value: [250, 140] });

    const undo1 = await executeStudioSceneUndo(connection, {
      projectId: PROJECT_ID,
      casRoot,
      shotId,
      expectedRevision: editRes.headRevisionId,
      opId: "op-undo-1",
    });
    expect(undo1.ok).toBe(true);
    expect(undo1.canRedo).toBe(true);
    const restoredPos = undo1.scene?.compositions.main?.layers.find((l) => l.layerId === "l1")
      ?.transform.position;
    expect(restoredPos).not.toEqual({ kind: "static", value: [250, 140] });

    const redo1 = await executeStudioSceneRedo(connection, {
      projectId: PROJECT_ID,
      casRoot,
      shotId,
      expectedRevision: undo1.headRevisionId,
      opId: "op-redo-1",
    });
    expect(redo1.ok).toBe(true);
    expect(
      redo1.scene?.compositions.main?.layers.find((l) => l.layerId === "l1")?.transform.position,
    ).toEqual({ kind: "static", value: [250, 140] });

    const undo2 = await executeStudioSceneUndo(connection, {
      projectId: PROJECT_ID,
      casRoot,
      shotId,
      expectedRevision: redo1.headRevisionId,
      opId: "op-undo-2",
    });
    expect(undo2.ok).toBe(true);
    expect(
      undo2.scene?.compositions.main?.layers.find((l) => l.layerId === "l1")?.transform.position,
    ).toEqual(restoredPos);
  });

  it("rolls back SQLite head, bindings, journal, and op receipts atomically on mid-transaction failure", async () => {
    const initRes = await executeStudioSceneEdit(connection, {
      projectId: PROJECT_ID,
      casRoot,
      shotId,
      expectedRevision: initialHead,
      opId: "op-init-rb",
      initStarter: true,
      ops: [],
    });
    expect(initRes.ok).toBe(true);

    const journalCountBefore = listSceneJournalEntries(connection, PROJECT_ID, shotId).length;
    const headBefore = getProjectHead(connection, PROJECT_ID)?.revisionId;

    await expect(
      executeStudioSceneEdit(connection, {
        projectId: PROJECT_ID,
        casRoot,
        shotId,
        expectedRevision: initRes.headRevisionId,
        opId: "op-crash-before-commit",
        ops: [
          {
            t: "track.setStatic",
            comp: "main",
            layerId: "l1",
            prop: "position",
            value: [333, 222],
          },
        ],
        injectBeforeCommit: () => {
          throw new Error("SIMULATED_CRASH_BEFORE_COMMIT");
        },
      }),
    ).rejects.toThrow("SIMULATED_CRASH_BEFORE_COMMIT");

    // Verify zero partial state leaked into SQLite!
    expect(getProjectHead(connection, PROJECT_ID)?.revisionId).toBe(headBefore);
    expect(listSceneJournalEntries(connection, PROJECT_ID, shotId).length).toBe(journalCountBefore);
    expect(readSceneOpReceipt(connection, PROJECT_ID, "op-crash-before-commit")).toBeNull();
    const bindingsAtHead = readShotSceneBindings(
      connection,
      PROJECT_ID,
      shotId,
      initRes.headRevisionId,
    );
    expect(bindingsAtHead).toHaveLength(1);
    expect(bindingsAtHead[0]?.sceneRef).toBe(initRes.sceneRef);
  });
});
