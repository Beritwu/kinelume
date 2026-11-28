// N08-02-gateway-command-translation — end-to-end seam test (PROOF_PROTOCOL §3
// "schema + invocation + result").
//
// Unlike the unit tests, this drives `callTool` against a *real* Core Agent Facade
// over a migrated test database, proving the translation layer is a genuine seam:
// a frozen MCP tool input becomes a real Core command/revision, and a read returns
// real Project truth. No business logic lives in the gateway.
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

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

import type { TranslationContext } from "./contract.js";
import { callTool } from "./invoke.js";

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
  throw new Error("export is not expected in this seam test");
};

const unusedProbe: ArtifactProbePort = async () => {
  throw new Error("artifact probe is not expected in this seam test");
};

let connection: ProjectStoreConnection;
let facade: AgentFacade;

function headRevisionId(): string {
  const head = getProjectHead(connection, FIXTURE_PROJECT_ID);
  return head === null ? "" : head.revisionId;
}

function baseSession(): SessionContext {
  return { projectId: FIXTURE_PROJECT_ID, headRevisionId: headRevisionId() };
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

describe("N08-02 end-to-end seam (real facade)", () => {
  it("create_shot → real Core createShot → real revision; list_shots returns it", async () => {
    const before = headRevisionId();
    const created = await callTool(facade, baseSession(), "create_shot", { durationFrames: 30 });
    expect(created.isError).toBe(false);
    if (created.isError) return;
    expect(created.operation).toBe("createShot");
    const result = created.result as { shot: { id: string }; headRevisionId: string };
    expect(result.shot.id).toBe(`${FIXTURE_PROJECT_ID}:shot-1`);
    expect(result.headRevisionId).not.toBe(before);
    expect(headRevisionId()).toBe(result.headRevisionId);

    const listed = await callTool(
      facade,
      { projectId: FIXTURE_PROJECT_ID, headRevisionId: result.headRevisionId },
      "list_shots",
      {},
    );
    expect(listed.isError).toBe(false);
    if (!listed.isError) {
      const list = listed.result as { shots: readonly { id: string }[] };
      expect(list.shots.map((shot) => shot.id)).toEqual([`${FIXTURE_PROJECT_ID}:shot-1`]);
    }
  });

  it("camera_move → real N03-04 resolution persisted on the shot", async () => {
    const created = await callTool(facade, baseSession(), "create_shot", { durationFrames: 30 });
    if (created.isError) throw new Error(created.message);
    const createdResult = created.result as { shot: { id: string }; headRevisionId: string };

    const moved = await callTool(
      facade,
      {
        projectId: FIXTURE_PROJECT_ID,
        headRevisionId: createdResult.headRevisionId,
        currentShotId: createdResult.shot.id,
      },
      "camera_move",
      { direction: "push", durationFrames: 15 },
    );
    expect(moved.isError).toBe(false);
    if (!moved.isError) {
      const result = moved.result as { resolution: { status: string }; headRevisionId: string };
      expect(result.resolution.status).toBe("resolved");
      expect(result.headRevisionId).not.toBe(createdResult.headRevisionId);
    }
  });

  it("set_time is a U-layer cursor: no Project revision change", async () => {
    const created = await callTool(facade, baseSession(), "create_shot", { durationFrames: 30 });
    if (created.isError) throw new Error(created.message);
    const createdResult = created.result as { shot: { id: string }; headRevisionId: string };
    const headBefore = headRevisionId();

    const timed = await callTool(
      facade,
      {
        projectId: FIXTURE_PROJECT_ID,
        headRevisionId: createdResult.headRevisionId,
        currentShotId: createdResult.shot.id,
      },
      "set_time",
      { shotId: createdResult.shot.id, frame: 12 },
    );
    expect(timed.isError).toBe(false);
    if (!timed.isError) {
      expect(timed.result).toEqual({ cursor: { shotId: createdResult.shot.id, frame: 12 } });
    }
    expect(headRevisionId()).toBe(headBefore);
  });

  it("find_recipe → real N03-05 retrieval", async () => {
    const found = await callTool(facade, baseSession(), "find_recipe", { query: "title" });
    expect(found.isError).toBe(false);
    if (!found.isError) {
      const result = found.result as { recipes: readonly { id: string }[] };
      expect(result.recipes.map((recipe) => recipe.id)).toContain("soft-title-intro");
    }
  });

  it("a stale SessionContext surfaces `stale-revision` through the gateway envelope", async () => {
    const stale: TranslationContext = {
      projectId: FIXTURE_PROJECT_ID,
      headRevisionId: "sha256:stale",
    };
    const outcome = await callTool(facade, stale, "create_shot", { durationFrames: 30 });
    expect(outcome).toMatchObject({ isError: true, code: "stale-revision" });
  });
});
