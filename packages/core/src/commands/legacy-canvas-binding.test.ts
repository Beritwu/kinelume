// FP09-single-remotion-host — the read-only legacy canvas binding at the command
// layer (ACR-FACTORY-C-HOST-001 §6 item 3).
//
// Proves that on a real migrated store:
//   * `createShot` refuses a NEW canvas binding (fail-closed);
//   * `updateShot` refuses a rebind to canvas;
//   * a legacy canvas Shot stays READABLE and a non-renderer update on it still
//     succeeds, leaving its binding untouched.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LegacyRendererWriteError, openProjectStore, runMigrations } from "@motion/project-store";
import type { ProjectStoreConnection } from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createProjectCommandApi } from "./index.js";
import { readShotEntity } from "./read-model.js";
import type { ProjectCommandApi } from "./types.js";

const PROJECT_ID = "fp09-legacy";
const SHOT_ID = `${PROJECT_ID}:shot-1`;
const COMPOSITION = { width: 64, height: 64, fps: 30, durationInFrames: 30 };

let tempDir: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp09-command-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
  await api.createProject({ id: PROJECT_ID, composition: { ...COMPOSITION }, seed: 7 });
  // Seed a legacy canvas Shot directly (the shape a v1 database carries).
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 30);
  connection.db
    .prepare(
      "INSERT INTO renderer_bindings (shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
        "VALUES (?, ?, ?, ?, NULL)",
    )
    .run(SHOT_ID, "canvas", "canvas-scene", `sha256:${"a".repeat(64)}`);
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP09 §6 item 3 — read-only legacy canvas binding at the command layer", () => {
  it("refuses a NEW canvas binding at createShot", async () => {
    await expect(
      api.createShot({
        projectId: PROJECT_ID,
        id: `${PROJECT_ID}:shot-2`,
        order: 1,
        time: { startFrame: 30, durationInFrames: 30 },
        renderer: {
          rendererId: "canvas",
          document: { kind: "canvas-scene", ref: `sha256:${"a".repeat(64)}` },
        },
        acceptance: [],
      }),
    ).rejects.toBeInstanceOf(LegacyRendererWriteError);
  });

  it("refuses a rebind to canvas at updateShot", async () => {
    await expect(
      api.updateShot({
        shotId: SHOT_ID,
        patch: {
          renderer: {
            rendererId: "canvas",
            document: { kind: "canvas-scene", ref: `sha256:${"b".repeat(64)}` },
          },
        },
      }),
    ).rejects.toBeInstanceOf(LegacyRendererWriteError);
  });

  it("keeps the legacy canvas Shot readable and allows a non-renderer update", async () => {
    const before = readShotEntity(connection, SHOT_ID);
    expect(before?.renderer.rendererId).toBe("canvas");

    // A non-renderer patch is allowed; the legacy binding is untouched.
    const updated = await api.updateShot({ shotId: SHOT_ID, patch: { order: 3 } });
    expect(updated.order).toBe(3);
    expect(updated.renderer.rendererId).toBe("canvas");
    expect(readShotEntity(connection, SHOT_ID)?.renderer.rendererId).toBe("canvas");
  });
});
