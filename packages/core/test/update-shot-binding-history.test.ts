// FP03-executed-document-receipt-fail-closed — Shot binding lineage and history
// (ACR-FACTORY-FP03-001 §6.3/§6.4).
//
// Proves, on a real SQLite store:
//   * a rebind records an append-only `data` edge `asset -> shot` (declared
//     lineage) and persists the Core-derived `provenance.parentShotRev` (the
//     string form of the previous binding edge's integer id);
//   * three rebinds A -> B -> C produce three distinguishable binding edges and
//     a reconstructable history chain;
//   * a caller-supplied `parentShotRev` on a rebind is refused;
//   * the anchor survives a process restart (it is a real column, not shadow
//     state).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getEdgesTo,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createProjectCommandApi, readShotBindingHistory } from "../src/index.js";
import { readShotEntity } from "../src/commands/read-model.js";
import { CommandValidationError } from "../src/commands/errors.js";

const PROJECT_ID = "proj-fp03-binding";
const SHOT_ID = "shot-fp03-binding";
const COMPOSITION = { width: 320, height: 240, fps: 30, durationInFrames: 30 };

let tempDir: string;
let connection: ProjectStoreConnection;
let dbPath: string;

function admitDocument(store: ReturnType<typeof createRendererDocumentStore>, label: string): string {
  return store.putRendererDocument({
    projectId: PROJECT_ID,
    rendererId: "remotion",
    kind: "remotion-composition",
    version: "1",
    bytes: Buffer.from(`fp03-document-${label}`),
    trustedSource: "fp03-binding-test",
  }).ref;
}

function makeDocumentStore(conn: ProjectStoreConnection): ReturnType<typeof createRendererDocumentStore> {
  const registry = createRendererDocumentRegistry();
  registry.register({
    rendererId: "remotion",
    kind: "remotion-composition",
    versions: ["1"],
    validate: () => undefined,
  });
  return createRendererDocumentStore(conn, join(tempDir, "cas"), registry);
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp03-binding-"));
  dbPath = join(tempDir, "store.sqlite");
  connection = openProjectStore(dbPath);
  runMigrations(connection);
  await createProjectCommandApi(connection).createProject({
    id: PROJECT_ID,
    composition: COMPOSITION,
    seed: 7,
  });
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP03 §6.3/§6.4 Shot binding lineage and history", () => {
  it("three rebinds A -> B -> C record three binding edges and a history chain", async () => {
    const store = makeDocumentStore(connection);
    const refA = admitDocument(store, "A");
    const refB = admitDocument(store, "B");
    const refC = admitDocument(store, "C");
    const api = createProjectCommandApi(connection);

    await api.createShot({
      projectId: PROJECT_ID,
      id: SHOT_ID,
      order: 0,
      time: { startFrame: 0, durationInFrames: 30 },
      renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: refA } },
      acceptance: [],
    });

    // Create records the declared edge for an admitted document.
    let edges = getEdgesTo(connection, "shot", SHOT_ID).filter((e) => e.fromNodeKind === "asset");
    expect(edges.map((e) => e.fromNodeId)).toEqual([refA]);
    const edgeA = edges[0];

    await api.updateShot({
      shotId: SHOT_ID,
      patch: { renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: refB } } },
    });
    edges = getEdgesTo(connection, "shot", SHOT_ID).filter((e) => e.fromNodeKind === "asset");
    expect(edges.map((e) => e.fromNodeId)).toEqual([refA, refB]);
    const edgeB = edges[1];

    await api.updateShot({
      shotId: SHOT_ID,
      patch: { renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: refC } } },
    });
    edges = getEdgesTo(connection, "shot", SHOT_ID).filter((e) => e.fromNodeKind === "asset");
    expect(edges.map((e) => e.fromNodeId)).toEqual([refA, refB, refC]);
    const edgeC = edges[2];

    // Distinct integer ids, ascending (append-only).
    expect(new Set([edgeA?.id, edgeB?.id, edgeC?.id]).size).toBe(3);
    expect(edgeA?.id).toBeLessThan(edgeB?.id ?? 0);
    expect(edgeB?.id).toBeLessThan(edgeC?.id ?? 0);

    // The anchor points at the PREVIOUS binding edge (B's edge after the C rebind).
    const shot = readShotEntity(connection, SHOT_ID);
    expect(shot?.provenance?.parentShotRev).toBe(String(edgeB?.id));

    // The history query returns the ordered chain of prior bindings.
    const history = readShotBindingHistory(connection, SHOT_ID);
    expect(history.map((entry) => entry.ref)).toEqual([refA, refB, refC]);
    expect(history.map((entry) => entry.edgeId)).toEqual([edgeA?.id, edgeB?.id, edgeC?.id]);
    for (const entry of history) {
      expect(entry.revisionId.length).toBeGreaterThan(0);
    }
  });

  it("refuses a caller-supplied provenance.parentShotRev on a rebind", async () => {
    const store = makeDocumentStore(connection);
    const refA = admitDocument(store, "A");
    const refB = admitDocument(store, "B");
    const api = createProjectCommandApi(connection);
    await api.createShot({
      projectId: PROJECT_ID,
      id: SHOT_ID,
      order: 0,
      time: { startFrame: 0, durationInFrames: 30 },
      renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: refA } },
      acceptance: [],
    });

    await expect(
      api.updateShot({
        shotId: SHOT_ID,
        patch: {
          renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: refB } },
          provenance: { parentShotRev: "999" },
        },
      }),
    ).rejects.toBeInstanceOf(CommandValidationError);
  });

  it("persists the anchor across a restart (a real column, not shadow state)", async () => {
    const store = makeDocumentStore(connection);
    const refA = admitDocument(store, "A");
    const refB = admitDocument(store, "B");
    const api = createProjectCommandApi(connection);
    await api.createShot({
      projectId: PROJECT_ID,
      id: SHOT_ID,
      order: 0,
      time: { startFrame: 0, durationInFrames: 30 },
      renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: refA } },
      acceptance: [],
    });
    await api.updateShot({
      shotId: SHOT_ID,
      patch: { renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: refB } } },
    });
    const before = readShotEntity(connection, SHOT_ID)?.provenance?.parentShotRev;
    expect(before).toBeDefined();

    connection.close();
    connection = openProjectStore(dbPath);
    runMigrations(connection);
    const after = readShotEntity(connection, SHOT_ID)?.provenance?.parentShotRev;
    expect(after).toBe(before);
  });
});
