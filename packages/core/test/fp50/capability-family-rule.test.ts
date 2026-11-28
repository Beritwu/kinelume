// FP50-command-layer-fixes §10.7/§10.8 — the single-instance capability-family
// rule (B4b).
//
// `camera_move` / `transition` are the two in-shot families the composition draws
// first-wins. Before the fix a second tool call APPENDED a duplicate (the
// composition drew only the first) and a `patch.capability` carrying two of a
// family was stored silently. These tests drive the REAL AgentFacade over a REAL
// SQLite store; the renderer adapter is a deterministic double (the rule is
// structural, and the observable render assertion lives in the REMOTION_E2E
// suite `fp50-family-first-wins.real.test.ts`).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createAgentFacade,
  createProjectCommandApi,
  resolveRendererAdapter,
  type AgentFacade,
  type ContentHash,
  type RendererAdapter,
  type SessionContext,
} from "@motion/core";
import { getProjectHead, openProjectStore, runMigrations, sha256Prefixed, type ProjectStoreConnection } from "@motion/project-store";

import {
  replaceFamilyInvocation,
} from "../../src/agent-facade/capability-families.js";

const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };
const FIXTURE_PROJECT_ID = "fp50-family-project";

let connection: ProjectStoreConnection;
let facade: AgentFacade;
let tempDir: string;

const adapter: RendererAdapter = resolveRendererAdapter({
  rendererId: "remotion",
  rendererVersion: "test-1.0.0",
  capabilities: { still: true, range: true, video: false },
  async renderStill(frame: number) {
    return {
      rendererId: "remotion",
      rendererVersion: "test-1.0.0",
      preview_mode: "same_pipeline_lowq",
      reference_eligible: true,
      diagnostics: [],
      kind: "still",
      frame,
      contentHash: sha256Prefixed(`still:${frame}`) as ContentHash,
      format: "png",
    };
  },
  async renderRange(startFrame: number, endFrame: number) {
    return {
      rendererId: "remotion",
      rendererVersion: "test-1.0.0",
      preview_mode: "same_pipeline_lowq",
      reference_eligible: true,
      diagnostics: [],
      kind: "frames",
      startFrame,
      endFrame,
      frames: [],
    };
  },
});

function headRevisionId(): string {
  const head = getProjectHead(connection, FIXTURE_PROJECT_ID);
  return head === null ? "" : head.revisionId;
}

function session(): SessionContext {
  return { projectId: FIXTURE_PROJECT_ID, headRevisionId: headRevisionId() };
}

async function capabilityRows(shotId: string): Promise<Array<{ capability_id: string; params_json: string; id: number }>> {
  return connection.db
    .prepare(
      "SELECT id, capability_id, params_json FROM capability_invocations WHERE shot_id = ? ORDER BY id ASC",
    )
    .all(shotId) as unknown as Array<{ capability_id: string; params_json: string; id: number }>;
}

const contentCode = {
  capabilityId: "content.code",
  version: "1",
  params: { width: 640, height: 360, source: "print('hi')", language: "python" },
  time: { atFrame: 0, durationInFrames: 30 },
};

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp50-family-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  await createProjectCommandApi(connection).createProject({
    id: FIXTURE_PROJECT_ID,
    composition: COMPOSITION,
    seed: 7,
  });
  facade = createAgentFacade({
    connection,
    adapters: [adapter],
    exportInvoker: async () => {
      throw new Error("export is not expected in the family-rule test");
    },
    artifactProbe: async () => {
      throw new Error("probe is not expected in the family-rule test");
    },
    outputSpec: { outputPath: join(tempDir, "out.mp4"), format: "mp4" },
    finalArtifactDirectory: tempDir,
    toolchainVersion: "test-toolchain",
    now: () => 0,
    contentComponentAllowList: new Set(["content.code"]),
  });
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP50 §10.7 family rule, tools (B4b)", () => {
  it("a second camera_move replaces the first in place, keeping siblings byte-identical", async () => {
    const created = await facade.createShot(session(), { durationFrames: 30 });
    const shotId = created.shot.id;
    let ctx: SessionContext = { projectId: FIXTURE_PROJECT_ID, headRevisionId: created.headRevisionId };

    await facade.updateShot(ctx, {
      shotId,
      patch: {
        capability: [
          { capabilityId: "transition", version: "1.0.0", params: { style: "fade", durationInFrames: 12 }, time: { atFrame: 0, durationInFrames: 12 } },
        ],
      },
    });
    ctx = session();
    await facade.cameraMove(ctx, { shotId, direction: "push", durationFrames: 15 });
    ctx = session();
    const before = await capabilityRows(shotId);
    expect(before.map((row) => row.capability_id)).toEqual(["transition", "camera.move"]);

    const result = await facade.cameraMove(ctx, { shotId, direction: "pull", durationFrames: 15 });
    expect(result.resolution.status).toBe("resolved");

    const after = await capabilityRows(shotId);
    expect(after).toHaveLength(2);
    // Exactly one camera.move row, holding the SECOND call's parameters.
    const cameraRows = after.filter((row) => row.capability_id === "camera.move");
    expect(cameraRows).toHaveLength(1);
    expect(JSON.parse(cameraRows[0]!.params_json)).toMatchObject({ direction: "pull", durationInFrames: 15 });
    // The camera.move stays in the first call's array position (index 1).
    expect(after[1]!.capability_id).toBe("camera.move");
    // The preceding sibling is byte-for-byte unchanged.
    expect(after[0]!.params_json).toBe(before[0]!.params_json);
  });

  it("the replace helper passes every non-family invocation through by reference (content.code byte-identical)", () => {
    const content = { capabilityId: "content.code", version: "1", params: { source: "print(1)" } };
    const transition = { capabilityId: "transition", version: "1.0.0", params: { style: "fade" } };
    const first = { capabilityId: "camera.move", version: "1.0.0", params: { direction: "push" } };
    const second = { capabilityId: "camera.move", version: "1.0.0", params: { direction: "pull" } };

    const next = replaceFamilyInvocation([transition, content, first], second);

    expect(next).toHaveLength(3);
    expect(next[2]).toBe(second);
    // Non-family entries are the very same objects (byte-for-byte identical).
    expect(next[0]).toBe(transition);
    expect(next[1]).toBe(content);
    // Appending a family that is absent keeps the array and adds one entry.
    const appended = replaceFamilyInvocation([content], transition);
    expect(appended).toHaveLength(2);
    expect(appended[0]).toBe(content);
    expect(appended[1]).toBe(transition);
  });

  it("a second transition replaces the first in place", async () => {
    const created = await facade.createShot(session(), { durationFrames: 30 });
    const shotId = created.shot.id;
    await facade.transition({ projectId: FIXTURE_PROJECT_ID, headRevisionId: created.headRevisionId }, {
      shotId,
      kind: "fade",
      durationFrames: 12,
    });
    await facade.transition(session(), { shotId, kind: "wipe", durationFrames: 10 });

    const rows = await capabilityRows(shotId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.capability_id).toBe("transition");
    expect(JSON.parse(rows[0]!.params_json)).toMatchObject({ style: "wipe", durationInFrames: 10 });
  });

  it("keeps two different families and many content layers side by side", async () => {
    const created = await facade.createShot(session(), { durationFrames: 30 });
    const shotId = created.shot.id;
    await facade.cameraMove(
      { projectId: FIXTURE_PROJECT_ID, headRevisionId: created.headRevisionId },
      { shotId, direction: "push", durationFrames: 15 },
    );
    await facade.transition(session(), { shotId, kind: "fade", durationFrames: 12 });
    await facade.updateShot(session(), {
      shotId,
      patch: {
        capability: [
          { capabilityId: "camera.move", version: "1.0.0", params: { direction: "orbit", durationInFrames: 15 }, time: { atFrame: 0, durationInFrames: 15 } },
          { capabilityId: "transition", version: "1.0.0", params: { style: "slide", durationInFrames: 12 }, time: { atFrame: 0, durationInFrames: 12 } },
          contentCode,
          { ...contentCode, params: { ...contentCode.params, source: "print(2)" } },
        ],
      },
    });
    const rows = await capabilityRows(shotId);
    expect(rows.map((row) => row.capability_id)).toEqual([
      "camera.move",
      "transition",
      "content.code",
      "content.code",
    ]);
  });
});

describe("FP50 §10.8 family rule, patch (B4b)", () => {
  it("refuses a patch with two camera.move entries, names both paths and writes nothing", async () => {
    const created = await facade.createShot(session(), { durationFrames: 30 });
    const shotId = created.shot.id;
    const beforeHead = created.headRevisionId;
    const beforeRows = await capabilityRows(shotId);

    const error = await facade
      .updateShot({ projectId: FIXTURE_PROJECT_ID, headRevisionId: beforeHead }, {
        shotId,
        patch: {
          capability: [
            { capabilityId: "camera.move", version: "1.0.0", params: { direction: "push", durationInFrames: 15 } },
            { capabilityId: "camera.move", version: "1.0.0", params: { direction: "pull", durationInFrames: 15 } },
          ],
        },
      })
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ name: "CommandValidationError" });
    const issues = (error as { issues: readonly string[] }).issues;
    expect(issues.some((issue) => issue.includes("/capability/0"))).toBe(true);
    expect(issues.some((issue) => issue.includes("/capability/1"))).toBe(true);
    expect(issues.some((issue) => issue.includes("CAPABILITY_FAMILY_DUPLICATE"))).toBe(true);
    // Nothing written; the head is unchanged.
    expect(await capabilityRows(shotId)).toEqual(beforeRows);
    expect(headRevisionId()).toBe(beforeHead);
  });

  it("refuses a patch with two transition entries", async () => {
    const created = await facade.createShot(session(), { durationFrames: 30 });
    await expect(
      facade.updateShot(
        { projectId: FIXTURE_PROJECT_ID, headRevisionId: created.headRevisionId },
        {
          shotId: created.shot.id,
          patch: {
            capability: [
              { capabilityId: "transition", version: "1.0.0", params: { style: "fade", durationInFrames: 10 } },
              { capabilityId: "transition", version: "1.0.0", params: { style: "wipe", durationInFrames: 10 } },
            ],
          },
        },
      ),
    ).rejects.toMatchObject({ name: "CommandValidationError" });
  });

  it("accepts one of each family plus several content layers", async () => {
    const created = await facade.createShot(session(), { durationFrames: 30 });
    const updated = await facade.updateShot(
      { projectId: FIXTURE_PROJECT_ID, headRevisionId: created.headRevisionId },
      {
        shotId: created.shot.id,
        patch: {
          capability: [
            { capabilityId: "camera.move", version: "1.0.0", params: { direction: "push", durationInFrames: 15 }, time: { atFrame: 0, durationInFrames: 15 } },
            { capabilityId: "transition", version: "1.0.0", params: { style: "fade", durationInFrames: 12 }, time: { atFrame: 0, durationInFrames: 12 } },
            contentCode,
            { ...contentCode, params: { ...contentCode.params, source: "print(2)" } },
          ],
        },
      },
    );
    expect(updated.shot?.capability).toHaveLength(4);
  });

  it("keeps the whole-array replacement rule: a patch carrying only a transition removes an earlier camera.move", async () => {
    const created = await facade.createShot(session(), { durationFrames: 30 });
    const shotId = created.shot.id;
    await facade.cameraMove(
      { projectId: FIXTURE_PROJECT_ID, headRevisionId: created.headRevisionId },
      { shotId, direction: "push", durationFrames: 15 },
    );
    // Handbook `update_shot.md`: "the array is replaced whole on each call".
    await facade.updateShot(session(), {
      shotId,
      patch: {
        capability: [
          { capabilityId: "transition", version: "1.0.0", params: { style: "fade", durationInFrames: 12 }, time: { atFrame: 0, durationInFrames: 12 } },
        ],
      },
    });
    const rows = await capabilityRows(shotId);
    expect(rows.map((row) => row.capability_id)).toEqual(["transition"]);
  });

  it("accepts a still-legal single camera.move patch", async () => {
    const created = await facade.createShot(session(), { durationFrames: 30 });
    const updated = await facade.updateShot(
      { projectId: FIXTURE_PROJECT_ID, headRevisionId: created.headRevisionId },
      {
        shotId: created.shot.id,
        patch: {
          capability: [
            { capabilityId: "camera.move", version: "1.0.0", params: { direction: "push", durationInFrames: 15 }, time: { atFrame: 0, durationInFrames: 15 } },
          ],
        },
      },
    );
    expect(updated.shot?.capability).toHaveLength(1);
  });
});
