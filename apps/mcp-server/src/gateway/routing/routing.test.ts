// N08-03-ups-state-model — §10.4 R-P4 isolation + P-layer sink tests.
//
// Proves that the render/validate path reads only the committed P revision and
// never an S-layer optimistic overlay, and that every UI P-layer action is
// written strictly through N08-02 `callTool` (with the ACR-002 SessionContext CAS
// guard) so no Project field is computed in the gateway.
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createAgentFacade,
  createProjectCommandApi,
  resolveRendererAdapter,
  type AgentFacade,
  type ArtifactProbePort,
  type ContentHash,
  type ExportInvoker,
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

import {
  createSessionProjection,
  sessionContextOf,
  setOptimisticOverlay,
} from "../session/index.js";
import { callTool } from "../translate/index.js";
import { createGatewayProjectSink } from "./binding.js";
import {
  assertNoDraftLeak,
  CommittedInputError,
  committedRenderContext,
  committedRenderInput,
} from "./committed-input.js";

function recordingFacade() {
  const validateTarget = vi.fn<(ctx: unknown, input: unknown) => Promise<never>>(
    async () => ({}) as never,
  );
  const renderTarget = vi.fn<(ctx: unknown, input: unknown) => Promise<never>>(
    async () => ({}) as never,
  );
  const facade = {
    createShot: vi.fn(async () => ({}) as never),
    updateShot: vi.fn(async () => ({}) as never),
    listShots: vi.fn(async () => ({}) as never),
    readSessionHead: vi.fn(() => "sha256:head-1"),
    renderTarget,
    validateTarget,
    cameraMove: vi.fn(async () => ({}) as never),
    transition: vi.fn(async () => ({}) as never),
    findRecipe: vi.fn(async () => ({}) as never),
    setTime: vi.fn(async () => ({}) as never),
    currentTime: vi.fn(() => undefined),
  } as unknown as AgentFacade;
  return { facade, validateTarget, renderTarget };
}

function draftProjection() {
  const base = createSessionProjection({
    sessionKey: "sess-rp4",
    projectRef: { projectId: "proj-1", headRevisionId: "sha256:head-1" },
    readonlyProjection: { shots: [] },
  });
  return setOptimisticOverlay(base, "durationFrames", 999);
}

describe("N08-03 §10.4 R-P4: render/verify read only the committed P revision", () => {
  it("committedRenderContext drops the optimistic overlay", () => {
    const context = committedRenderContext(draftProjection(), "proj-1:shot-1");
    expect(context).toEqual({
      projectId: "proj-1",
      headRevisionId: "sha256:head-1",
      currentShotId: "proj-1:shot-1",
    });
    expect(context).not.toHaveProperty("optimisticOverlay");
    expect(() => assertNoDraftLeak(context)).not.toThrow();
  });

  it("validate receives only the committed context and the opaque targetRef", async () => {
    const { facade, validateTarget } = recordingFacade();
    const { context, input } = committedRenderInput(draftProjection(), {
      targetRef: "shot:proj-1:shot-1",
    });
    const outcome = await callTool(facade, context, "validate", input);
    expect(outcome.isError).toBe(false);
    expect(validateTarget).toHaveBeenCalledTimes(1);
    const recorded = validateTarget.mock.calls[0]![1];
    expect(recorded).toEqual({ targetRef: "shot:proj-1:shot-1" });
    expect(() => assertNoDraftLeak(recorded)).not.toThrow();
  });

  it("render receives only the committed context and the tool input", async () => {
    const { facade, renderTarget } = recordingFacade();
    const { context, input } = committedRenderInput(draftProjection(), {
      targetRef: "shot:proj-1:shot-1",
      mode: "export",
    });
    const outcome = await callTool(facade, context, "render", input);
    expect(outcome.isError).toBe(false);
    expect(renderTarget).toHaveBeenCalledTimes(1);
    expect(renderTarget.mock.calls[0]![1]).toEqual({
      targetRef: "shot:proj-1:shot-1",
      mode: "export",
    });
  });

  it("assertNoDraftLeak fails closed on any draft field", () => {
    expect(() => assertNoDraftLeak({ optimisticOverlay: {} })).toThrow(CommittedInputError);
    expect(() => assertNoDraftLeak({ nested: { previewParams: { a: 1 } } })).toThrow(
      CommittedInputError,
    );
  });
});

const RENDERER_VERSION = "test-1.0.0";

const remotionAdapter: RendererAdapter = resolveRendererAdapter({
  rendererId: "remotion",
  rendererVersion: RENDERER_VERSION,
  capabilities: { still: true, range: true, video: false },
  async renderStill(frame: number) {
    return {
      rendererId: "remotion",
      rendererVersion: RENDERER_VERSION,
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
      rendererVersion: RENDERER_VERSION,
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

const unusedExport: ExportInvoker = async () => {
  throw new Error("export is not expected in this sink test");
};

const unusedProbe: ArtifactProbePort = async () => {
  throw new Error("artifact probe is not expected in this sink test");
};

describe("N08-03 P-layer writes go strictly through N08-02", () => {
  let connection: ProjectStoreConnection;
  let facade: AgentFacade;

  function head(): string {
    const found = getProjectHead(connection, FIXTURE_PROJECT_ID);
    return found === null ? "" : found.revisionId;
  }

  beforeEach(async () => {
    connection = createTestDbConnection();
    await createProjectCommandApi(connection).createProject(buildMinimalProjectInput());
    facade = createAgentFacade({
      connection,
      adapters: [remotionAdapter],
      exportInvoker: unusedExport,
      artifactProbe: unusedProbe,
      outputSpec: { outputPath: join(dirname(connection.dbPath), "out.mp4"), format: "mp4" },
      finalArtifactDirectory: dirname(connection.dbPath),
      toolchainVersion: "test-toolchain",
      now: () => 0,
    });
  });

  afterEach(() => {
    disposeTestDbConnection(connection);
  });

  it("create_shot through the sink produces exactly one real revision", async () => {
    const before = head();
    const projection = createSessionProjection({
      sessionKey: "sess-p",
      projectRef: { projectId: FIXTURE_PROJECT_ID, headRevisionId: before },
      readonlyProjection: { shots: [] },
    });
    const sink = createGatewayProjectSink(facade, () => sessionContextOf(projection));

    const created = await sink({ tool: "create_shot", input: { durationFrames: 30 } });
    expect(created).toMatchObject({ isError: false, operation: "createShot" });
    const after = head();
    expect(after).not.toBe(before);
  });

  it("set_time through the sink is a U-layer cursor and produces no revision", async () => {
    const projection = createSessionProjection({
      sessionKey: "sess-p",
      projectRef: { projectId: FIXTURE_PROJECT_ID, headRevisionId: head() },
      readonlyProjection: { shots: [] },
    });
    const sink = createGatewayProjectSink(facade, () => sessionContextOf(projection));

    const created = await sink({ tool: "create_shot", input: { durationFrames: 30 } });
    expect(created.isError).toBe(false);
    const committedHead = head();

    // FP01: set_time is an ordinary-session tool call, so it is admitted
    // against the committed head (ACR-FACTORY-FP01-001 §6.1). The session is
    // re-projected on the new head; the cursor itself still writes no revision.
    const currentProjection = createSessionProjection({
      sessionKey: "sess-p",
      projectRef: { projectId: FIXTURE_PROJECT_ID, headRevisionId: committedHead },
      readonlyProjection: { shots: [] },
    });
    const currentSink = createGatewayProjectSink(facade, () =>
      sessionContextOf(currentProjection),
    );
    const timed = await currentSink({
      tool: "set_time",
      input: { shotId: `${FIXTURE_PROJECT_ID}:shot-1`, frame: 7 },
    });
    expect(timed.isError).toBe(false);
    expect(head()).toBe(committedHead);
  });

  it("a stale SessionContext is rejected (gateway admission and Core CAS agree on stale-revision)", async () => {
    const before = head();
    const staleProjection = createSessionProjection({
      sessionKey: "sess-stale",
      projectRef: { projectId: FIXTURE_PROJECT_ID, headRevisionId: "sha256:stale" },
      readonlyProjection: { shots: [] },
    });
    const sink = createGatewayProjectSink(facade, () => sessionContextOf(staleProjection));

    const outcome = await sink({ tool: "create_shot", input: { durationFrames: 30 } });
    expect(outcome).toMatchObject({ isError: true, code: "stale-revision" });
    expect(head()).toBe(before);
  });

  it("sink passes the exact SessionContext to Core (no Project-field injection)", async () => {
    const seen: SessionContext[] = [];
    const recording = {
      ...({} as AgentFacade),
      readSessionHead: () => "sha256:head-1",
      createShot: vi.fn(async (ctx: SessionContext) => {
        seen.push(ctx);
        return { headRevisionId: "sha256:next", shot: {} } as never;
      }),
    } as unknown as AgentFacade;
    const projection = createSessionProjection({
      sessionKey: "sess-ctx",
      projectRef: { projectId: FIXTURE_PROJECT_ID, headRevisionId: "sha256:head-1" },
      readonlyProjection: { shots: [] },
    });
    const sink = createGatewayProjectSink(recording, () => sessionContextOf(projection));
    await sink({ tool: "create_shot", input: { durationFrames: 30 } });
    expect(seen).toEqual([{ projectId: FIXTURE_PROJECT_ID, headRevisionId: "sha256:head-1" }]);
  });
});
