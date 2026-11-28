// N08-02-gateway-command-translation — §10 tests 3 + AC3/AC5/AC7.
//
// The invoke boundary is exercised against a recording fake of the Core Agent
// Facade. This proves the gateway calls exactly one facade operation with the
// translated input, passes only `{projectId, headRevisionId}` as the Core
// SessionContext, and returns downstream errors unchanged.
import { describe, expect, it } from "vitest";

import type { ShotEntity } from "@motion/core";
import type {
  AgentFacade,
  CameraMoveToolInput,
  CapabilityWriteResult,
  CreateShotResult,
  CreateShotToolInput,
  FindRecipeResult,
  FindRecipeToolInput,
  ListShotsResult,
  ListShotsToolInput,
  RenderToolInput,
  SessionContext,
  SetTimeResult,
  SetTimeToolInput,
  TransitionToolInput,
  UpdateShotResult,
  UpdateShotToolInput,
  ValidateToolInput,
} from "@motion/core/agent-facade";

import type { TranslationContext } from "./contract.js";
import { callTool } from "./invoke.js";

type RenderResult = Awaited<ReturnType<AgentFacade["renderTarget"]>>;
type ValidateResult = Awaited<ReturnType<AgentFacade["validateTarget"]>>;

const sampleShot: ShotEntity = {
  id: "proj-1:shot-1",
  order: 0,
  time: { startFrame: 0, durationInFrames: 30 },
  renderer: { rendererId: "canvas", document: { kind: "canvas-scene", ref: "sha256:deadbeef" } },
  acceptance: [],
};

interface RecordedCall {
  readonly operation: string;
  readonly ctx: SessionContext;
  readonly input: unknown;
}

class RecordingFacade implements AgentFacade {
  public readonly calls: RecordedCall[] = [];
  public failOn: string | null = null;
  public failCode = "stale-revision";
  public failUncoded = false;

  private record(operation: string, ctx: SessionContext, input: unknown): void {
    this.calls.push({ operation, ctx, input });
    if (this.failOn === operation) {
      if (this.failUncoded) {
        throw new Error(`${operation}: uncoded failure`);
      }
      const error = new Error(`${operation}: downstream refused`) as Error & { code: string };
      error.code = this.failCode;
      throw error;
    }
  }

  public async createShot(ctx: SessionContext, input: CreateShotToolInput): Promise<CreateShotResult> {
    this.record("createShot", ctx, input);
    return { shot: sampleShot, headRevisionId: "rev-2" };
  }

  public async updateShot(ctx: SessionContext, input: UpdateShotToolInput): Promise<UpdateShotResult> {
    this.record("updateShot", ctx, input);
    return { shot: sampleShot, removed: false, headRevisionId: "rev-2" };
  }

  public async listShots(ctx: SessionContext, input?: ListShotsToolInput): Promise<ListShotsResult> {
    this.record("listShots", ctx, input ?? {});
    return { shots: [sampleShot], headRevisionId: "rev-1" };
  }

  public readSessionHead(ctx: SessionContext): string {
    // The recording double reports the claimed head as current, so session
    // admission (ACR-FACTORY-FP01-001 §6.1) passes and each test observes only
    // the dispatch path it targets. This is not a business operation and is
    // deliberately not pushed onto `calls`.
    return ctx.headRevisionId;
  }

  public async renderTarget(ctx: SessionContext, input: RenderToolInput): Promise<RenderResult> {
    this.record("renderTarget", ctx, input);
    return undefined as unknown as RenderResult;
  }

  public async validateTarget(ctx: SessionContext, input: ValidateToolInput): Promise<ValidateResult> {
    this.record("validateTarget", ctx, input);
    return undefined as unknown as ValidateResult;
  }

  public async cameraMove(ctx: SessionContext, input: CameraMoveToolInput): Promise<CapabilityWriteResult> {
    this.record("cameraMove", ctx, input);
    return undefined as unknown as CapabilityWriteResult;
  }

  public async transition(
    ctx: SessionContext,
    input: TransitionToolInput,
  ): Promise<CapabilityWriteResult> {
    this.record("transition", ctx, input);
    return undefined as unknown as CapabilityWriteResult;
  }

  public async findRecipe(ctx: SessionContext, input: FindRecipeToolInput): Promise<FindRecipeResult> {
    this.record("findRecipe", ctx, input);
    return { recipes: [] };
  }

  public async setTime(ctx: SessionContext, input: SetTimeToolInput): Promise<SetTimeResult> {
    this.record("setTime", ctx, input);
    return { cursor: { shotId: input.shotId, frame: input.frame } };
  }

  public currentTime(): number | undefined {
    return undefined;
  }
}

const ctx: TranslationContext = {
  projectId: "proj-1",
  headRevisionId: "rev-1",
  currentShotId: "proj-1:shot-1",
};

describe("§10.1 — callTool dispatches each frozen tool to one facade operation", () => {
  it("create_shot → facade.createShot with the translated input", async () => {
    const facade = new RecordingFacade();
    const outcome = await callTool(facade, ctx, "create_shot", { durationFrames: 30 });
    expect(outcome).toMatchObject({ isError: false, tool: "create_shot", operation: "createShot" });
    expect(facade.calls).toEqual([
      { operation: "createShot", ctx: { projectId: "proj-1", headRevisionId: "rev-1" }, input: { durationFrames: 30 } },
    ]);
  });

  it("passes only the Core SessionContext to the facade (no currentShotId leak)", async () => {
    const facade = new RecordingFacade();
    await callTool(facade, ctx, "camera_move", { direction: "push", durationFrames: 15 });
    expect(facade.calls[0]?.ctx).toEqual({ projectId: "proj-1", headRevisionId: "rev-1" });
    expect(facade.calls[0]?.input).toEqual({
      shotId: "proj-1:shot-1",
      direction: "push",
      durationFrames: 15,
    });
  });

  it("render keeps renderer absent when the tool omits it (AC2)", async () => {
    const facade = new RecordingFacade();
    await callTool(facade, ctx, "render", { targetRef: "shot:s", mode: "export" });
    const input = facade.calls[0]?.input as Record<string, unknown>;
    expect("renderer" in input).toBe(false);
  });

  it("validate forwards targetRef verbatim (no gateway parsing)", async () => {
    const facade = new RecordingFacade();
    await callTool(facade, ctx, "validate", { targetRef: "artifact:sha256:abc" });
    expect(facade.calls[0]?.input).toEqual({ targetRef: "artifact:sha256:abc" });
    expect(facade.calls[0]?.operation).toBe("validateTarget");
  });

  it("covers list_shots / set_time / transition / find_recipe", async () => {
    const facade = new RecordingFacade();
    await callTool(facade, ctx, "list_shots", {});
    await callTool(facade, ctx, "set_time", { shotId: "s1", frame: 7 });
    await callTool(facade, ctx, "transition", { kind: "fade", durationFrames: 12 });
    await callTool(facade, ctx, "find_recipe", { query: "title" });
    expect(facade.calls.map((call) => call.operation)).toEqual([
      "listShots",
      "setTime",
      "transition",
      "findRecipe",
    ]);
  });
});

describe("§10.3 / AC3 — downstream errors propagate unchanged", () => {
  it("a facade error keeps its original code and message", async () => {
    const facade = new RecordingFacade();
    facade.failOn = "createShot";
    facade.failCode = "stale-revision";
    const outcome = await callTool(facade, ctx, "create_shot", { durationFrames: 30 });
    expect(outcome).toMatchObject({
      isError: true,
      tool: "create_shot",
      code: "stale-revision",
    });
    if (outcome.isError) {
      expect(outcome.message).toContain("downstream refused");
    }
  });

  it("an uncoded thrown value becomes `unknown-error`, never a silent success", async () => {
    const facade = new RecordingFacade();
    facade.failOn = "listShots";
    facade.failUncoded = true;
    const outcome = await callTool(facade, ctx, "list_shots", {});
    expect(outcome).toMatchObject({ isError: true, code: "unknown-error" });
  });
});

describe("§10.1 — gateway-local failures are explicit", () => {
  it("rejects a schema-invalid input with `invalid-arguments`", async () => {
    const facade = new RecordingFacade();
    const outcome = await callTool(facade, ctx, "create_shot", { durationFrames: 0 });
    expect(outcome).toMatchObject({ isError: true, tool: "create_shot", code: "invalid-arguments" });
    expect(facade.calls).toHaveLength(0);
  });

  it("rejects an unknown/withheld tool with `unknown-tool`", async () => {
    const facade = new RecordingFacade();
    const outcome = await callTool(facade, ctx, "compose_recipe", { recipeId: "x" });
    expect(outcome).toMatchObject({ isError: true, code: "unknown-tool" });
    expect(facade.calls).toHaveLength(0);
  });

  it("rejects camera_move with no selected shot before touching the facade", async () => {
    const facade = new RecordingFacade();
    const noShot: TranslationContext = { projectId: "proj-1", headRevisionId: "rev-1" };
    const outcome = await callTool(facade, noShot, "camera_move", {
      direction: "push",
      durationFrames: 15,
    });
    expect(outcome).toMatchObject({ isError: true, code: "no-current-shot" });
    expect(facade.calls).toHaveLength(0);
  });

  it("rejects a stale session before any dispatch (fail-closed admission)", async () => {
    let dispatched = false;
    const staleFacade = {
      readSessionHead: () => "rev-2",
      createShot: async () => {
        dispatched = true;
        return { shot: sampleShot, headRevisionId: "rev-3" };
      },
    } as unknown as AgentFacade;
    const outcome = await callTool(staleFacade, ctx, "create_shot", { durationFrames: 30 });
    expect(outcome).toMatchObject({
      isError: true,
      tool: "create_shot",
      code: "stale-revision",
    });
    expect(dispatched).toBe(false);
  });
});
