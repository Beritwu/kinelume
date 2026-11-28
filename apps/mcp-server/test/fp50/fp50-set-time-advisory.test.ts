// FP50-command-layer-fixes §10.9 — `set_time` is an ADVISORY session cursor (B4c).
//
// Through the REAL gateway translation the cursor changes no Project truth, no
// head, and no render; removing the shot drops the cursor so no stale frame is
// left behind. Before the fix `setTime` then `updateShot op="remove"` left the
// stale frame in `currentTime`.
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
  type PreviewRenderRequest,
  type PreviewRenderResult,
  type RendererAdapter,
  type SessionContext,
} from "@motion/core";
import { getProjectHead, sha256Prefixed, type ProjectStoreConnection } from "@motion/project-store";
import {
  buildMinimalProjectInput,
  createTestDbConnection,
  disposeTestDbConnection,
  FIXTURE_PROJECT_ID,
} from "@motion/test-support";

import { callTool } from "../../src/gateway/translate/invoke.js";

let connection: ProjectStoreConnection;
let facade: AgentFacade;
let tempDir: string;
let previewCalls: number;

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

// The preview frame hash folds the resolved effect props: if `set_time` changed
// anything a preview consumed, the hashes would move (they must not).
const previewRender = async (request: PreviewRenderRequest): Promise<PreviewRenderResult> => {
  previewCalls += 1;
  const props = JSON.stringify(request.effectInputProps ?? null);
  return {
    output: {
      rendererId: "remotion",
      rendererVersion: "test-1.0.0",
      preview_mode: request.preview_mode,
      reference_eligible: false,
      diagnostics: [],
      kind: "frames",
      startFrame: 0,
      endFrame: request.durationInFrames,
      frames: Array.from({ length: request.durationInFrames }, (_unused, frame) => ({
        frame,
        contentHash: sha256Prefixed(`frame:${frame}:${props}`) as ContentHash,
        format: "png",
        diagnostics: [],
      })),
    },
    workDirectory: join(tempDir, `preview-${previewCalls}`),
  };
};

function headRevisionId(): string {
  const head = getProjectHead(connection, FIXTURE_PROJECT_ID);
  return head === null ? "" : head.revisionId;
}

function ctx(head: string): SessionContext {
  return { projectId: FIXTURE_PROJECT_ID, headRevisionId: head };
}

interface PreviewFrames {
  readonly ok: boolean;
  readonly frames?: readonly { readonly frame: number; readonly contentHash: string }[];
}

async function renderPreview(head: string, shotId: string): Promise<PreviewFrames> {
  const outcome = await callTool(facade, ctx(head), "render", {
    targetRef: `shot:${shotId}`,
    mode: "preview",
  });
  expect(outcome.isError).toBe(false);
  return outcome.result as PreviewFrames;
}

async function createShot(): Promise<{ shotId: string; head: string }> {
  const created = await callTool(facade, ctx(headRevisionId()), "create_shot", { durationFrames: 12 });
  expect(created.isError).toBe(false);
  const result = created.result as { shot: { id: string }; headRevisionId: string };
  return { shotId: result.shot.id, head: result.headRevisionId };
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp50-settime-"));
  connection = createTestDbConnection();
  await createProjectCommandApi(connection).createProject(buildMinimalProjectInput());
  previewCalls = 0;
  facade = createAgentFacade({
    connection,
    adapters: [adapter],
    exportInvoker: async () => {
      throw new Error("export is not expected in the set_time advisory test");
    },
    artifactProbe: async () => {
      throw new Error("probe is not expected in the set_time advisory test");
    },
    outputSpec: { outputPath: join(tempDir, "out.mp4"), format: "mp4" },
    finalArtifactDirectory: tempDir,
    toolchainVersion: "test-toolchain",
    previewRender,
    now: () => 0,
  });
});

afterEach(() => {
  disposeTestDbConnection(connection);
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP50 §10.9 set_time is advisory (B4c)", () => {
  it("returns the cursor without changing the head, the stored shot or the render", async () => {
    const { shotId, head } = await createShot();
    const storedBefore = connection.db
      .prepare("SELECT order_index, start_frame, duration_frames FROM shots WHERE id = ?")
      .get(shotId);
    const before = await renderPreview(head, shotId);

    const set = await callTool(facade, ctx(head), "set_time", { shotId, frame: 5 });
    expect(set.isError).toBe(false);
    expect(set.result).toEqual({ cursor: { shotId, frame: 5 } });

    // No Project truth moved: head, stored row, and a fresh render are identical.
    expect(headRevisionId()).toBe(head);
    expect(
      connection.db
        .prepare("SELECT order_index, start_frame, duration_frames FROM shots WHERE id = ?")
        .get(shotId),
    ).toEqual(storedBefore);
    const after = await renderPreview(head, shotId);
    expect(after.frames).toEqual(before.frames);
  });

  it("drops the cursor when the shot is removed (no stale frame survives)", async () => {
    const first = await createShot();
    // A second shot keeps the post-removal snapshot distinct from an earlier
    // revision (the v2 revision-id collision on returning to a prior state is
    // explicitly out of FP50 scope).
    const second = await callTool(facade, ctx(first.head), "create_shot", { durationFrames: 12 });
    if (second.isError) throw new Error(second.message);
    const head = (second.result as { headRevisionId: string }).headRevisionId;
    const shotId = first.shotId;

    await callTool(facade, ctx(head), "set_time", { shotId, frame: 5 });
    expect(facade.currentTime(ctx(head), shotId)).toBe(5);

    const removed = await callTool(facade, ctx(head), "update_shot", { shotId, op: "remove" });
    if (removed.isError) throw new Error(removed.message);
    expect(removed.isError).toBe(false);

    expect(facade.currentTime({ projectId: FIXTURE_PROJECT_ID, headRevisionId: headRevisionId() }, shotId)).toBeUndefined();
  });
});
