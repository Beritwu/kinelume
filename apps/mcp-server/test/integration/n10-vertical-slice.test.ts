// N10-01-e2e-vertical-slice-wiring — assembly / process-lifecycle suite.
//
// Directly exercises docs/construction/N10-integration-closure/
// N10-01-e2e-vertical-slice-wiring.md §10 (build + package tests + a scripted
// process-startup `tools/list` round-trip + graceful close) and §11 Acceptance
// Criteria 1–4:
//
//   1. the composition root starts a single runtime with no uncaught exception;
//   2. `tools/list` is the frozen 9-tool renderer-neutral surface (AI-04);
//   3. a Canvas-capability `tools/call` traverses Project Store → Capability
//      Runtime → Browser Runtime → Renderer selection → export and returns a
//      non-error response (content correctness is N10-02's concern);
//   4. termination closes the single Project Store and leaves no residual child
//      process (the harness substitutes the external Chrome/Remotion/kinocut
//      processes for this environment-independent assembly smoke test).
//
// The real, environment-heavy seams (Canvas browser, Remotion engine, kinocut
// process, artifact probe) are injected through the same public seams N08-06
// used, so only those external processes are substituted; every N02–N09
// production code path is exercised.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import type { ArtifactProbePort } from "@motion/core";
import { createNativeCapabilityEffectModule } from "@motion/renderer-native";
import {
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  openProjectStore,
} from "@motion/project-store";
import {
  N05_E2E_ASSET_HASH,
  N05_E2E_COMPOSITION,
  N05_E2E_CONFIG,
  N05_E2E_SEED,
  createHarnessCanvasAdapter,
  createHarnessExportInvoker,
  createHarnessRemotionAdapter,
  createHarnessRenderStep,
} from "@motion/test-support/n05-e2e";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createMcpServerRuntime,
  serveStdioJsonRpc,
  type McpServerRuntime,
  type StdioServer,
} from "../../src/index.js";
import { FORBIDDEN_RENDERER_NAME_PATTERN } from "../../src/tools/index.js";

interface RpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

/** A minimal newline-framed JSON-RPC client over a PassThrough pair. */
interface RpcClient {
  readonly input: PassThrough;
  readonly output: PassThrough;
  request(method: string, params?: unknown): Promise<RpcResponse>;
  notify(method: string, params?: unknown): void;
}

const unusedProbe: ArtifactProbePort = async () => {
  throw new Error("artifact probe is not expected in the N10-01 assembly suite");
};

function createRpcClient(): RpcClient {
  const input = new PassThrough();
  const output = new PassThrough();
  let buffer = "";
  let nextId = 1;
  const pending = new Map<number, (response: RpcResponse) => void>();

  output.on("data", (chunk: Buffer | string) => {
    buffer += chunk.toString("utf8");
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (line.trim().length === 0) {
        continue;
      }
      const message = JSON.parse(line) as RpcResponse;
      if (typeof message.id === "number") {
        const resolve = pending.get(message.id);
        if (resolve !== undefined) {
          pending.delete(message.id);
          resolve(message);
        }
      }
    }
  });

  return {
    input,
    output,
    request(method, params) {
      const id = nextId;
      nextId += 1;
      const promise = new Promise<RpcResponse>((resolve) => {
        pending.set(id, resolve);
      });
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return promise;
    },
    notify(method, params) {
      input.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
  };
}

function resultOf<T>(response: RpcResponse): T {
  if (response.error !== undefined) {
    throw new Error(`JSON-RPC error ${response.error.code}: ${response.error.message}`);
  }
  return response.result as T;
}

function toolCallPayload(response: RpcResponse): {
  readonly text: string;
  readonly isError: boolean;
} {
  const result = resultOf<{
    content: readonly { type: string; text: string }[];
    isError?: boolean;
  }>(response);
  const block = result.content[0];
  expect(block).toBeDefined();
  return { text: block?.text ?? "", isError: result.isError === true };
}

let dataDir: string;
let runtime: McpServerRuntime;
let server: StdioServer;
let client: RpcClient;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "motion-n10-01-"));
  const canvas = createHarnessCanvasAdapter({
    outputDir: join(dataDir, "render"),
    config: N05_E2E_CONFIG,
  });
  const remotion = createHarnessRemotionAdapter({
    outputRoot: join(dataDir, "remotion"),
    config: N05_E2E_CONFIG,
    compositionId: "n10-01",
    documentRef: N05_E2E_ASSET_HASH as `sha256:${string}`,
    entryPoint: join(dataDir, "remotion", "entry.tsx"),
  });
  const exportInvoker = createHarnessExportInvoker("n10-01");

  // ACR-FACTORY-FP03-001 §6.1: a new Shot must bind to a known asset reference
  // to be rendered. Admit one document per renderer and bind through the runtime
  // binding seam; the harness render step echoes the declared ref.
  let admittedRefs: { readonly canvas: string; readonly remotion: string } | null = null;
  runtime = await createMcpServerRuntime({
    dataDir,
    dbPath: join(dataDir, "store.sqlite"),
    projectComposition: N05_E2E_COMPOSITION,
    projectSeed: N05_E2E_SEED,
    adapters: [canvas.adapter, remotion.adapter],
    renderStep: createHarnessRenderStep({ canvas, remotion }),
    // FP07: a harness assembly that renders a Shot with a capability invocation
    // must register the effect module that wires it; otherwise the render fails
    // closed (the unsupported capability × binding refusal).
    effectModules: [createNativeCapabilityEffectModule({ bindingId: "remotion" })],
    exportInvoker: exportInvoker.invoker,
    artifactProbe: unusedProbe,
    outputDirectory: join(dataDir, "artifacts"),
    defaultRendererBindingFor: ({ rendererId }) =>
      admittedRefs === null
        ? null
        : {
            rendererId,
            document:
              rendererId === "remotion"
                ? { kind: "remotion-composition", ref: admittedRefs.remotion }
                : { kind: "canvas-scene", ref: admittedRefs.canvas },
          },
    now: () => 0,
  });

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
  mkdirSync(join(dataDir, "cas"), { recursive: true });
  const setupConnection = openProjectStore(join(dataDir, "store.sqlite"));
  try {
    const documentStore = createRendererDocumentStore(
      setupConnection,
      join(dataDir, "cas"),
      documentRegistry,
    );
    admittedRefs = {
      canvas: documentStore.putRendererDocument({
        projectId: runtime.projectId,
        rendererId: "canvas",
        kind: "canvas-scene",
        version: "1",
        bytes: Buffer.from("n10-01-canvas-document"),
        trustedSource: "n10-01-test",
      }).ref,
      remotion: documentStore.putRendererDocument({
        projectId: runtime.projectId,
        rendererId: "remotion",
        kind: "remotion-composition",
        version: "1",
        bytes: Buffer.from("n10-01-remotion-document"),
        trustedSource: "n10-01-test",
      }).ref,
    };
  } finally {
    setupConnection.close();
  }

  client = createRpcClient();
  server = serveStdioJsonRpc({
    dispatcher: runtime.dispatcher,
    input: client.input,
    output: client.output,
  });
});

afterEach(async () => {
  server.stop();
  await runtime.close();
  rmSync(dataDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// AC1 — the process starts as one single-entry runtime (AI-02/AI-03/I-5/I-14)
// ---------------------------------------------------------------------------

describe("N10-01 AC1 — the assembled process starts", () => {
  it("exposes exactly one stdio runtime with the loopback-safe default binding", () => {
    const status = runtime.status();
    expect(status.binding.transport).toBe("stdio");
    expect(status.binding.host).toBe("127.0.0.1");
    expect(status.adapterCount).toBe(2);
    // N07 Repair is reachable in-process through the @motion/core surface.
    expect(status.hasRepairApi).toBe(true);
    expect(status.closed).toBe(false);
  });

  it("answers `initialize` with the configured server identity", async () => {
    const response = await client.request("initialize", {});
    const result = resultOf<{ protocolVersion: string; serverInfo: { name: string } }>(response);
    expect(result.protocolVersion).toBe("2024-11-05");
    expect(result.serverInfo.name).toBe("@motion/mcp-server");
  });

  it("rejects an un-secure network binding fail-closed (I-5)", async () => {
    await expect(
      createMcpServerRuntime({ env: { MOTION_MCP_GATEWAY_TRANSPORT: "network" } }),
    ).rejects.toThrow(/loopback|auth token|network gateway/i);
  });
});

// ---------------------------------------------------------------------------
// AC2 — tools/list is the frozen renderer-neutral surface (AI-04)
// ---------------------------------------------------------------------------

describe("N10-01 AC2 — tools/list over JSON-RPC", () => {
  it("returns the frozen 9 tools with no Renderer name", async () => {
    const response = await client.request("tools/list", {});
    const result = resultOf<{ tools: readonly { name: string }[] }>(response);
    expect(result.tools).toHaveLength(9);
    expect(result.tools.length).toBeLessThanOrEqual(16);
    for (const tool of result.tools) {
      expect(FORBIDDEN_RENDERER_NAME_PATTERN.test(tool.name), tool.name).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// AC3 — a Canvas-capability tools/call traverses the wired chain
// ---------------------------------------------------------------------------

describe("N10-01 AC3 — Canvas-capability tools/call reaches the wired chain", () => {
  it("create_shot → camera_move → render return non-error responses", async () => {
    const created = await client.request("tools/call", {
      name: "create_shot",
      arguments: { durationFrames: 30 },
    });
    const createdOutcome = toolCallPayload(created);
    expect(createdOutcome.isError).toBe(false);
    const createResult = JSON.parse(createdOutcome.text) as {
      result: { shot: { id: string }; headRevisionId: string };
    };
    const shotId = createResult.result.shot.id;

    const moved = await client.request("tools/call", {
      name: "camera_move",
      arguments: { direction: "push", durationFrames: 30 },
      _meta: { currentShotId: shotId },
    });
    const movedOutcome = toolCallPayload(moved);
    expect(movedOutcome.isError).toBe(false);

    const rendered = await client.request("tools/call", {
      name: "render",
      arguments: { targetRef: `shot:${shotId}`, mode: "export" },
    });
    const renderedOutcome = toolCallPayload(rendered);
    expect(renderedOutcome.isError).toBe(false);
    const renderResult = JSON.parse(renderedOutcome.text) as {
      result: { ok: boolean; receipt?: { finalArtifact: { contentHash: string } } };
    };
    expect(renderResult.result.ok).toBe(true);
    expect(renderResult.result.receipt?.finalArtifact.contentHash).toMatch(/^sha256:/);
  });
});

// ---------------------------------------------------------------------------
// AC4 — graceful termination (single store closed, no residual child process)
// ---------------------------------------------------------------------------

describe("N10-01 AC4 — graceful termination", () => {
  it("closes within a bounded time, closes the single store and is idempotent", async () => {
    const statusBefore = runtime.status();
    expect(statusBefore.closed).toBe(false);

    server.stop();
    await Promise.race([
      runtime.close(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("runtime.close() did not settle in time")), 5_000),
      ),
    ]);

    expect(runtime.status().closed).toBe(true);
    // Idempotent: a second close is a no-op.
    await runtime.close();
    expect(runtime.status().closed).toBe(true);
  });

  it("stops serving after the stdio server is stopped", async () => {
    server.stop();
    expect(server.stopped).toBe(true);
    await runtime.close();
  });
});
