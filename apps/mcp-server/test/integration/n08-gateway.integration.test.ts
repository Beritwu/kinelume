// N08-06-gateway-mcp-test-harness — N08 major-node end-to-end integration suite.
//
// Implements docs/construction/N08-mcp-app-gateway/README.md "Completion
// Condition" as a repeatable, automated assertion set (node §6/§10/§11):
//
//   1. tools/list regression: exactly 9 tools (AI-04 upper bound 16) and no
//      Renderer name in any tool name (S1/S2).
//   2. real tool invocation end-to-end: `create_shot` (P-layer write) and
//      `render` (render trigger) traverse MCP tool input → N08-02 translation →
//      Core Agent Facade and return a real result (schema + invocation + result,
//      PROOF_PROTOCOL.md §3).
//   3. UI state zero-revision regression: the full N08-03 U/S/M/H action set
//      produces no Project revision (AI-02), with a P action as positive control.
//   4. escape-hatch invisibility regression: no dangerous capability is
//      model-visible and the V1 escape-hatch set is empty (I-1/S4).
//
// The suite drives the frozen public surfaces only; it adds no product behavior
// (node §8). All Core seams (adapters, export invoker, artifact probe) are
// injected, so the run is deterministic and needs no Chrome/Remotion/kinocut.
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createAgentFacade,
  createProjectCommandApi,
  type AgentFacade,
  type ArtifactProbePort,
  type SessionContext,
} from "@motion/core";
import { createRouter, type UiAction } from "@motion/mcp-app";
import { getProjectHead, getRevision, type ProjectStoreConnection } from "@motion/project-store";
import {
  createRendererDocumentRegistry,
  createRendererDocumentStore,
} from "@motion/project-store";
import {
  FIXTURE_PROJECT_ID,
  buildMinimalProjectInput,
  createTestDbConnection,
  disposeTestDbConnection,
} from "@motion/test-support";
import {
  N05_E2E_ASSET_HASH,
  N05_E2E_CONFIG,
  createHarnessCanvasAdapter,
  createHarnessExportInvoker,
  createHarnessRemotionAdapter,
  createHarnessRenderStep,
} from "@motion/test-support/n05-e2e";

import { callTool, createGatewayProjectSink } from "../../src/gateway/index.js";
import {
  APP_ONLY_ESCAPE_HATCH_ENTRIES,
  FORBIDDEN_RENDERER_NAME_PATTERN,
  assertNoAppOnlyEscapeHatches,
  isDangerousCapability,
  modelVisibleToolsListResponse,
  toolsListResponse,
} from "../../src/tools/index.js";
import {
  N08_FROZEN_TOOL_NAMES,
  N08_TOOL_SURFACE_UPPER_BOUND,
  N08_U_LAYER_ACTION_KINDS,
  assertN08ModelVisibility,
  assertN08ToolSurfaceFrozen,
  n08ModelVisibleTools,
} from "../fixtures/n08-shared/index.js";

const TOOLS_ROOT = join(import.meta.dirname, "..", "..", "src", "tools");

const unusedProbe: ArtifactProbePort = async () => {
  throw new Error("artifact probe is not expected in the N08-06 integration harness");
};

let connection: ProjectStoreConnection;
let facade: AgentFacade;
let rootDir: string;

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

  rootDir = mkdtempSync(join(tmpdir(), "motion-n08-06-"));
  const renderDir = join(rootDir, "render");
  const outputRoot = join(rootDir, "remotion");
  const finalDir = join(rootDir, "final");
  mkdirSync(finalDir, { recursive: true });

  const canvas = createHarnessCanvasAdapter({ outputDir: renderDir, config: N05_E2E_CONFIG });
  const remotion = createHarnessRemotionAdapter({
    outputRoot,
    config: N05_E2E_CONFIG,
    compositionId: "n08-06-composition",
    documentRef: N05_E2E_ASSET_HASH as `sha256:${string}`,
    entryPoint: join(outputRoot, "entry.tsx"),
  });
  const exportInvoker = createHarnessExportInvoker("n08-06");

  // ACR-FACTORY-FP03-001 §6.1: a Shot must bind to a known asset reference to be
  // rendered. Admit one document per renderer through the real FP02 store and
  // bind new Shots to it via the facade seam (the harness render step echoes the
  // declared ref, so the executed identity equals the declaration).
  const documentRegistry = createRendererDocumentRegistry();
  documentRegistry.register({
    rendererId: "canvas",
    kind: "canvas-scene",
    versions: ["1"],
    validate: () => undefined,
  });
  documentRegistry.register({
    rendererId: "remotion",
    kind: "remotion-composition",
    versions: ["1"],
    validate: () => undefined,
  });
  mkdirSync(join(rootDir, "cas"), { recursive: true });
  const documentStore = createRendererDocumentStore(
    connection,
    join(rootDir, "cas"),
    documentRegistry,
  );
  const canvasDocumentRef = documentStore.putRendererDocument({
    projectId: FIXTURE_PROJECT_ID,
    rendererId: "canvas",
    kind: "canvas-scene",
    version: "1",
    bytes: Buffer.from("n08-06-canvas-document"),
    trustedSource: "n08-06-test",
  }).ref;
  const remotionDocumentRef = documentStore.putRendererDocument({
    projectId: FIXTURE_PROJECT_ID,
    rendererId: "remotion",
    kind: "remotion-composition",
    version: "1",
    bytes: Buffer.from("n08-06-remotion-document"),
    trustedSource: "n08-06-test",
  }).ref;

  facade = createAgentFacade({
    connection,
    adapters: [canvas.adapter, remotion.adapter],
    exportInvoker: exportInvoker.invoker,
    renderStep: createHarnessRenderStep({ canvas, remotion }),
    outputSpec: { outputPath: join(finalDir, "delivery.mp4"), format: "mp4" },
    finalArtifactDirectory: finalDir,
    toolchainVersion: "n08-06-toolchain",
    artifactProbe: unusedProbe,
    defaultRendererBindingFor: ({ rendererId }) => ({
      rendererId,
      document:
        rendererId === "remotion"
          ? { kind: "remotion-composition", ref: remotionDocumentRef }
          : { kind: "canvas-scene", ref: canvasDocumentRef },
    }),
    now: () => 0,
  });
});

afterEach(() => {
  disposeTestDbConnection(connection);
  rmSync(rootDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Group 1 — tools/list freeze regression (AC1)
// ---------------------------------------------------------------------------

describe("N08 Completion Condition — tools/list freeze (AC1)", () => {
  it("returns exactly 9 tools (within the <=16 bound) with no Renderer name", () => {
    const response = toolsListResponse();
    expect(response.tools).toHaveLength(N08_FROZEN_TOOL_NAMES.length);
    expect(response.tools.length).toBeLessThanOrEqual(N08_TOOL_SURFACE_UPPER_BOUND);
    for (const tool of response.tools) {
      expect(FORBIDDEN_RENDERER_NAME_PATTERN.test(tool.name), tool.name).toBe(false);
    }
  });

  it("the machine-readable freeze report is clean (count/unique/renderer/free-payload)", () => {
    const report = assertN08ToolSurfaceFrozen();
    expect(report.toolCount).toBe(9);
    expect(report.countOk).toBe(true);
    expect(report.unique).toBe(true);
    expect(report.rendererNameViolations).toEqual([]);
    expect(report.freePayloadViolations).toEqual([]);
    expect(report.frozen).toBe(true);
  });

  it("the enforced model-visible surface is exactly the frozen 9", () => {
    const names = n08ModelVisibleTools().map((tool) => tool.name);
    expect(names).toEqual([...N08_FROZEN_TOOL_NAMES]);
    expect(modelVisibleToolsListResponse().tools).toHaveLength(9);
  });
});

// ---------------------------------------------------------------------------
// Group 2 — real tool invocation end-to-end (AC2)
// ---------------------------------------------------------------------------

describe("N08 Completion Condition — real tool invocation end-to-end (AC2)", () => {
  it("create_shot translates to a real Core command and advances the canonical head", async () => {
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
      expect(list.shots.map((shot) => shot.id)).toEqual([result.shot.id]);
    }
  });

  it("render translates to a real export and yields a provenance receipt", async () => {
    const created = await callTool(facade, baseSession(), "create_shot", { durationFrames: 30 });
    expect(created.isError).toBe(false);
    if (created.isError) return;
    const createdResult = created.result as { shot: { id: string }; headRevisionId: string };

    const rendered = await callTool(
      facade,
      {
        projectId: FIXTURE_PROJECT_ID,
        headRevisionId: createdResult.headRevisionId,
        currentShotId: createdResult.shot.id,
      },
      "render",
      { targetRef: `shot:${createdResult.shot.id}`, mode: "export" },
    );
    expect(rendered.isError).toBe(false);
    if (rendered.isError) return;
    expect(rendered.operation).toBe("renderTarget");

    const outcome = rendered.result as {
      ok: boolean;
      receipt?: {
        shotId: string;
        revisionId: string;
        finalArtifact: { path: string; contentHash: string };
      };
    };
    expect(outcome.ok).toBe(true);
    const receipt = outcome.receipt;
    expect(receipt).toBeDefined();
    if (receipt === undefined) return;
    expect(receipt.shotId).toBe(createdResult.shot.id);
    expect(receipt.finalArtifact.contentHash).toMatch(/^sha256:/);
    expect(existsSync(receipt.finalArtifact.path)).toBe(true);
    // N05 render record is queryable: the publication revision anchor exists.
    expect(getRevision(connection, receipt.revisionId)).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Group 3 — UI state zero-revision regression (AC3)
// ---------------------------------------------------------------------------

describe("N08 Completion Condition — UI state zero-revision (AC3)", () => {
  it("every U/S/M/H action leaves the Project revision unchanged; a P action advances it", async () => {
    const before = headRevisionId();
    const messages: string[] = [];
    const displayModeRequests: string[] = [];

    const sink = createGatewayProjectSink(facade, () => baseSession());
    const router = createRouter({
      applyProject: (invocation) => sink(invocation),
      sendMessage: (message) => messages.push(message.text),
      requestDisplayMode: (mode) => displayModeRequests.push(mode),
    });

    // U layer — the full N08-03 U-layer action set (R1/R5/R7). No command.
    for (const kind of N08_U_LAYER_ACTION_KINDS) {
      const action: UiAction = { kind };
      const outcome = await router.dispatch(action);
      expect(outcome.layer, kind).toBe("U");
      expect(outcome.commandEmitted, kind).toBe(false);
    }
    expect(router.snapshot().commandCount).toBe(0);
    expect(headRevisionId()).toBe(before);

    // S overlay, H host channel, M conversational channel — none is a command.
    await router.dispatch({ kind: "slider-drag", draftKey: "opacity", draftValue: 0.5 });
    await router.dispatch({ kind: "request-display-mode", displayMode: "pip" });
    await router.dispatch({ kind: "repair-feedback", message: "make it pop" });
    await router.dispatch({ kind: "sync-model-context" });
    expect(router.snapshot().commandCount).toBe(0);
    expect(headRevisionId()).toBe(before);
    expect(messages).toHaveLength(2);
    expect(displayModeRequests).toEqual(["pip"]);

    // Positive control: a P-layer action with a real tool invocation writes.
    const pOutcome = await router.dispatch({
      kind: "shot-add",
      invocation: { tool: "create_shot", input: { durationFrames: 30 } },
    });
    expect(pOutcome.layer).toBe("P");
    expect(pOutcome.commandEmitted).toBe(true);
    expect(router.snapshot().commandCount).toBe(1);
    expect(headRevisionId()).not.toBe(before);
  });
});

// ---------------------------------------------------------------------------
// Group 4 — escape-hatch invisibility regression (AC4)
// ---------------------------------------------------------------------------

describe("N08 Completion Condition — escape hatch invisible to the model (AC4)", () => {
  it("no dangerous capability is model-visible and the V1 escape-hatch set is empty", () => {
    const report = assertN08ModelVisibility();
    expect(report.enforced).toBe(true);
    expect(report.dangerousModelVisible).toEqual([]);
    expect(report.appOnlyNames).toEqual([]);
    expect(report.modelVisibleNames).toEqual([...N08_FROZEN_TOOL_NAMES]);

    expect(APP_ONLY_ESCAPE_HATCH_ENTRIES).toHaveLength(0);
    expect(() => assertNoAppOnlyEscapeHatches()).not.toThrow();
    for (const tool of n08ModelVisibleTools()) {
      expect(isDangerousCapability(tool), tool.name).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Group 5 — Repair placeholder (node §6.4; N07-repair not DONE)
// ---------------------------------------------------------------------------

describe("N08 Completion Condition — repair path deferred (node §6.4)", () => {
  it.skip("undo/redo gateway translation — awaiting N07-repair implementation", () => {
    // N08-06 §6.4: N07-repair is not DONE, so the Repair gateway-translation
    // assertions are explicitly skipped with a reason instead of being silently
    // omitted. The frozen surface intentionally exposes no undo/redo tool yet.
    expect(TOOLS_ROOT).toBeTruthy();
  });
});
