// FP50-FIX-01-capability-tool-batch §10 items 1–6 — the tool path carries
// `content.*` (FP48) and `narration.speak` (FP49) invocations already on a shot
// through the single `camera_move` / `transition` write, instead of handing the
// whole stored array to the N03 resolver (which knows only the single-instance
// families and therefore rejected any `content.*` / `narration.speak`).
//
// These tests drive the REAL AgentFacade over a REAL SQLite store; the renderer
// adapter is a deterministic double (the behavior under test is structural, and
// the observable render assertion lives in the REMOTION_E2E suite
// `apps/mcp-server/test/fp50-fix-01/capability-tool-batch.real.test.ts`).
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
  type NarrationDeliveryPort,
  type RendererAdapter,
  type SessionContext,
} from "@motion/core";
import {
  getProjectHead,
  openProjectStore,
  runMigrations,
  sha256Prefixed,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { CapabilityRejectedError } from "../../src/agent-facade/index.js";

const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };
const FIXTURE_PROJECT_ID = "fp50-fix-01-core";
const SHOT_FRAMES = 30;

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

/** A write-time-only narration port: `isConfigured` is all `update_shot` needs. */
const narrationPort: NarrationDeliveryPort = {
  casRoot: "unused-in-this-suite",
  captionFormat: "srt",
  isConfigured: () => true,
  mixAndMuxInvoker: async () => {
    throw new Error("narration mux is not expected in this suite");
  },
  async synthesize() {
    throw new Error("narration synthesis is not expected in this suite");
  },
  async probeAudioDurationSeconds() {
    throw new Error("narration measurement is not expected in this suite");
  },
  resolveAssetPath() {
    throw new Error("narration asset resolution is not expected in this suite");
  },
};

function headRevisionId(): string {
  const head = getProjectHead(connection, FIXTURE_PROJECT_ID);
  return head === null ? "" : head.revisionId;
}

function session(): SessionContext {
  return { projectId: FIXTURE_PROJECT_ID, headRevisionId: headRevisionId() };
}

interface CapabilityRow {
  readonly id: number;
  readonly capability_id: string;
  readonly params_json: string;
  readonly time_json: string | null;
}

async function capabilityRows(shotId: string): Promise<readonly CapabilityRow[]> {
  return connection.db
    .prepare(
      "SELECT id, capability_id, params_json, time_json FROM capability_invocations " +
        "WHERE shot_id = ? ORDER BY id ASC",
    )
    .all(shotId) as unknown as readonly CapabilityRow[];
}

const contentCode = (source = "print('hi')") => ({
  capabilityId: "content.code",
  version: "1",
  params: { width: 640, height: 360, source, language: "python" },
  time: { atFrame: 0, durationInFrames: SHOT_FRAMES },
});

const narrationSpeak = {
  capabilityId: "narration.speak",
  version: "1",
  params: { text: "大家好。", voiceId: "melo-zh-default", language: "zh" },
  time: { atFrame: 0, durationInFrames: SHOT_FRAMES },
};

const transitionInvocation = {
  capabilityId: "transition",
  version: "1.0.0",
  params: { style: "fade", durationInFrames: 12 },
  time: { atFrame: 0, durationInFrames: 12 },
};

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "fp50-fix-01-core-"));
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
      throw new Error("export is not expected in this suite");
    },
    artifactProbe: async () => {
      throw new Error("probe is not expected in this suite");
    },
    outputSpec: { outputPath: join(tempDir, "out.mp4"), format: "mp4" },
    finalArtifactDirectory: tempDir,
    toolchainVersion: "test-toolchain",
    now: () => 0,
    contentComponentAllowList: new Set(["content.code"]),
    narrationDelivery: narrationPort,
  });
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

async function createShot(): Promise<{ shotId: string; ctx: SessionContext }> {
  const created = await facade.createShot(session(), { durationFrames: SHOT_FRAMES });
  return { shotId: created.shot.id, ctx: session() };
}

describe("FP50-FIX-01 §10 item 1 — camera_move on a content shot", () => {
  it("succeeds; the stored array is [content.code, camera.move] with the content invocation byte-identical", async () => {
    const { shotId, ctx } = await createShot();
    await facade.updateShot(ctx, { shotId, patch: { capability: [contentCode()] } });
    const before = await capabilityRows(shotId);
    expect(before.map((row) => row.capability_id)).toEqual(["content.code"]);

    const result = await facade.cameraMove(session(), {
      shotId,
      direction: "push",
      durationFrames: 15,
    });
    expect(result.resolution.status).toBe("resolved");

    const after = await capabilityRows(shotId);
    expect(after.map((row) => row.capability_id)).toEqual(["content.code", "camera.move"]);
    // The carried-through content invocation is byte-for-byte unchanged.
    expect(after[0]!.params_json).toBe(before[0]!.params_json);
    expect(after[0]!.time_json).toBe(before[0]!.time_json);
    expect(after[0]!.id).toBe(before[0]!.id);
  });
});

describe("FP50-FIX-01 §10 item 2 — transition on a content shot; a second move replaces in place", () => {
  it("transition succeeds on a content shot, content untouched", async () => {
    const { shotId, ctx } = await createShot();
    await facade.updateShot(ctx, { shotId, patch: { capability: [contentCode()] } });
    const before = await capabilityRows(shotId);

    const result = await facade.transition(session(), { shotId, kind: "fade", durationFrames: 12 });
    expect(result.resolution.status).toBe("resolved");

    const after = await capabilityRows(shotId);
    expect(after.map((row) => row.capability_id)).toEqual(["content.code", "transition"]);
    expect(after[0]!.params_json).toBe(before[0]!.params_json);
  });

  it("two content layers plus an existing camera.move: a second camera_move replaces it in place, content layers untouched", async () => {
    const { shotId, ctx } = await createShot();
    await facade.updateShot(ctx, {
      shotId,
      patch: { capability: [contentCode("print(1)"), contentCode("print(2)")] },
    });
    await facade.cameraMove(session(), { shotId, direction: "push", durationFrames: 15 });
    const before = await capabilityRows(shotId);
    expect(before.map((row) => row.capability_id)).toEqual([
      "content.code",
      "content.code",
      "camera.move",
    ]);

    const second = await facade.cameraMove(session(), {
      shotId,
      direction: "pull",
      durationFrames: 15,
    });
    expect(second.resolution.status).toBe("resolved");

    const after = await capabilityRows(shotId);
    expect(after).toHaveLength(3);
    expect(after.map((row) => row.capability_id)).toEqual([
      "content.code",
      "content.code",
      "camera.move",
    ]);
    // The camera.move stays in its original array position, holding the second call.
    expect(JSON.parse(after[2]!.params_json)).toMatchObject({ direction: "pull", durationInFrames: 15 });
    // Both content layers are byte-for-byte unchanged.
    expect(after[0]!.params_json).toBe(before[0]!.params_json);
    expect(after[1]!.params_json).toBe(before[1]!.params_json);
  });
});

describe("FP50-FIX-01 §10 item 3 — narration.speak shot, then camera_move and transition", () => {
  it("both succeed and the narration invocation is byte-identical", async () => {
    const { shotId, ctx } = await createShot();
    await facade.updateShot(ctx, { shotId, patch: { capability: [narrationSpeak] } });
    const before = await capabilityRows(shotId);
    expect(before.map((row) => row.capability_id)).toEqual(["narration.speak"]);

    const move = await facade.cameraMove(session(), {
      shotId,
      direction: "push",
      durationFrames: 15,
    });
    expect(move.resolution.status).toBe("resolved");
    const afterMove = await capabilityRows(shotId);
    expect(afterMove.map((row) => row.capability_id)).toEqual(["narration.speak", "camera.move"]);
    expect(afterMove[0]!.params_json).toBe(before[0]!.params_json);
    expect(afterMove[0]!.time_json).toBe(before[0]!.time_json);

    const trans = await facade.transition(session(), { shotId, kind: "fade", durationFrames: 12 });
    expect(trans.resolution.status).toBe("resolved");
    const afterTransition = await capabilityRows(shotId);
    expect(afterTransition.map((row) => row.capability_id)).toEqual([
      "narration.speak",
      "camera.move",
      "transition",
    ]);
    expect(afterTransition[0]!.params_json).toBe(before[0]!.params_json);
  });
});

describe("FP50-FIX-01 §10 item 4 — content + narration + transition, then camera_move", () => {
  it("all four are present and there is exactly one camera.move", async () => {
    const { shotId, ctx } = await createShot();
    await facade.updateShot(ctx, {
      shotId,
      patch: { capability: [contentCode(), narrationSpeak, transitionInvocation] },
    });
    const before = await capabilityRows(shotId);

    const result = await facade.cameraMove(session(), {
      shotId,
      direction: "orbit",
      durationFrames: 15,
    });
    expect(result.resolution.status).toBe("resolved");

    const after = await capabilityRows(shotId);
    expect(after.map((row) => row.capability_id)).toEqual([
      "content.code",
      "narration.speak",
      "transition",
      "camera.move",
    ]);
    expect(after.filter((row) => row.capability_id === "camera.move")).toHaveLength(1);
    expect(after[0]!.params_json).toBe(before[0]!.params_json);
    expect(after[1]!.params_json).toBe(before[1]!.params_json);
    expect(after[2]!.params_json).toBe(before[2]!.params_json);
  });
});

describe("FP50-FIX-01 §10 item 5 — an invalid family invocation writes nothing", () => {
  it("refuses an out-of-enum camera_move on a content shot and leaves the shot unchanged", async () => {
    const { shotId, ctx } = await createShot();
    await facade.updateShot(ctx, { shotId, patch: { capability: [contentCode()] } });
    const before = await capabilityRows(shotId);
    const beforeHead = headRevisionId();

    const error = await facade
      .cameraMove(session(), { shotId, direction: "spin", durationFrames: 15 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CapabilityRejectedError);
    // The refusal is the family's OWN param rejection, not the content layer: the
    // content invocation is carried through and the ONLY rejected invocation is
    // the invalid camera.move. (On the unfixed code the content layer is rejected
    // first and the camera.move is merely aborted — two rejected results.)
    const rejected = (error as CapabilityRejectedError).results.filter(
      (result) => result.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.invocationId.startsWith("camera.move")).toBe(true);
    expect(
      rejected.some((result) =>
        (result.errors ?? []).some((issue) => issue.message.includes("is not a registered capability family")),
      ),
    ).toBe(false);
    // Nothing written; the head is unchanged and the content layer survives alone.
    expect(await capabilityRows(shotId)).toEqual(before);
    expect(headRevisionId()).toBe(beforeHead);
  });
});

describe("FP50-FIX-01 §10 item 6 — an unknown capability id is still refused", () => {
  it("refuses the tool path and writes nothing when the shot carries an unknown non-content, non-narration id", async () => {
    const { shotId, ctx } = await createShot();
    await facade.updateShot(ctx, { shotId, patch: { capability: [contentCode()] } });
    // Insert an unknown id through the store fixture: it is neither an N03 family
    // nor an allow-listed `content.*` / `narration.speak`, so no blanket pass-through.
    connection.db
      .prepare(
        "INSERT INTO capability_invocations (shot_id, capability_id, version, params_json, target, time_json, seed) " +
          "VALUES (?, ?, ?, ?, NULL, ?, NULL)",
      )
      .run(shotId, "mystery.thing", "1", JSON.stringify({ x: 1 }), null);
    const before = await capabilityRows(shotId);
    const beforeHead = headRevisionId();
    expect(before.map((row) => row.capability_id)).toContain("mystery.thing");

    const error = await facade
      .cameraMove(session(), { shotId, direction: "push", durationFrames: 15 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CapabilityRejectedError);
    expect(await capabilityRows(shotId)).toEqual(before);
    expect(headRevisionId()).toBe(beforeHead);
  });
});
