// FP50-FIX-01-capability-tool-batch §10 item 7 — the tool path fix is OBSERVABLE
// through the REAL MCP root over the REAL Chrome native CDP stack.
//
// A shot gets one `content.code` layer through `update_shot`; then `camera_move`
// is called through the frozen nine-tool surface. Before the fix the tool call
// fails (the stored `content.*` invocation is handed to the N03 resolver, which
// names no such family); after the fix it succeeds, the shot carries
// `[content.code, camera.move]`, the project renders, the rendered frames still
// show the content component's characteristic pixels, and they DIFFER from the
// no-move render (the camera transform is drawn).
//
// Env-gated on `REMOTION_E2E=1` (register: REQUIRED-EVIDENCE.json), run ALONE.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import {
  CORE_HOST_ID,
  createEffectModuleRegistry,
  resolveCapabilityEffects,
  type CapabilityInvocationLike,
} from "@motion/core";
import type { FramesAdapterOutput } from "@motion/core/renderer-adapter";
import {
  createNativeCapabilityEffectModule,
  createNativeRendererAdapter,
  createDefaultNativeHostDocument,
  nativeFrameFileName,
} from "@motion/renderer-native";
import { decodePngRgba, type DecodedPng } from "@motion/renderer-native/testing/png";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createMcpServerRuntime,
  serveStdioJsonRpc,
  type McpServerRuntime,
  type StdioServer,
} from "../../src/index.js";

const enabled = process.env["REMOTION_E2E"] === "1";

const CONFIG = { fps: 25, durationInFrames: 8, width: 320, height: 240 } as const;
const SEED = 7;
const LAST_FRAME = CONFIG.durationInFrames - 1;

const registry = createEffectModuleRegistry([
  createNativeCapabilityEffectModule({ bindingId: CORE_HOST_ID }),
]);

const CODE_INVOCATION = {
  capabilityId: "content.code",
  version: "1",
  params: {
    width: CONFIG.width,
    height: CONFIG.height,
    source: "def f():\n  return 1",
    language: "python",
  },
  time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
};

/* ------------------------------------------------ the MCP root over stdio */

interface RpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}
interface RpcClient {
  readonly input: PassThrough;
  readonly output: PassThrough;
  request(method: string, params?: unknown): Promise<RpcResponse>;
}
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
      if (line.trim().length === 0) continue;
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
      const promise = new Promise<RpcResponse>((resolve) => pending.set(id, resolve));
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return promise;
    },
  };
}
function toolEnvelope(response: RpcResponse): {
  readonly isError: boolean;
  readonly text: string;
  readonly parsed: unknown;
} {
  const result = response.result as
    { content: readonly { type: string; text: string }[]; isError?: boolean } | undefined;
  const text = result?.content[0]?.text ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { isError: result?.isError === true, text, parsed };
}
function toolResult(response: RpcResponse): unknown {
  const envelope = toolEnvelope(response);
  return (envelope.parsed as { result?: unknown })?.result ?? envelope.parsed;
}

interface ProductionRoot {
  readonly runtime: McpServerRuntime;
  readonly server: StdioServer;
  readonly rpc: RpcClient;
  readonly dir: string;
}

async function openProductionRoot(): Promise<ProductionRoot> {
  const dir = mkdtempSync(join(tmpdir(), "fp50-fix-01-mcp-"));
  const runtime = await createMcpServerRuntime({
    dataDir: dir,
    dbPath: join(dir, "store.sqlite"),
    outputDirectory: join(dir, "artifacts"),
    projectComposition: { ...CONFIG },
    projectSeed: SEED,
  });
  const rpc = createRpcClient();
  const server = serveStdioJsonRpc({
    dispatcher: runtime.dispatcher,
    input: rpc.input,
    output: rpc.output,
  });
  return { runtime, server, rpc, dir };
}

async function closeProductionRoot(root: ProductionRoot): Promise<void> {
  root.server.stop();
  await root.runtime.close();
  rmSync(root.dir, { recursive: true, force: true });
}

async function createShotViaMcp(rpc: RpcClient): Promise<string> {
  const envelope = toolEnvelope(
    await rpc.request("tools/call", {
      name: "create_shot",
      arguments: { durationFrames: CONFIG.durationInFrames },
    }),
  );
  expect(envelope.isError, envelope.text).toBe(false);
  return (envelope.parsed as { result: { shot: { id: string } } }).result.shot.id;
}

async function updateCapabilityViaMcp(
  rpc: RpcClient,
  shotId: string,
  capability: readonly unknown[],
): Promise<void> {
  const envelope = toolEnvelope(
    await rpc.request("tools/call", {
      name: "update_shot",
      arguments: { shotId, patch: { capability } },
    }),
  );
  expect(envelope.isError, envelope.text).toBe(false);
}

/* ------------------------------------------------ the direct render harness */

let renderRoot: string;
let outputRoot: string;
let adapter: ReturnType<typeof createNativeRendererAdapter>;

async function renderCase(
  label: string,
  invocations: readonly CapabilityInvocationLike[],
): Promise<{ readonly frameHashes: readonly string[]; readonly frames: readonly DecodedPng[] }> {
  const resolved = resolveCapabilityEffects({
    invocations,
    bindingId: CORE_HOST_ID,
    registry,
  });
  const output = (await adapter.renderRange(0, CONFIG.durationInFrames, {
    config: CONFIG,
    seed: SEED,
    effectInputProps: resolved.inputProps,
  })) as FramesAdapterOutput;
  const ordered = [...output.frames].sort((a, b) => a.frame - b.frame);
  const frameDir = join(outputRoot, "frames-0-8");
  return {
    frameHashes: ordered.map((frame) => frame.contentHash),
    frames: ordered.map((frame) =>
      decodePngRgba(readFileSync(join(frameDir, nativeFrameFileName(frame.frame)))),
    ),
  };
}

function countNear(image: DecodedPng, rgb: readonly [number, number, number], tol: number): number {
  let count = 0;
  for (let i = 0; i < image.rgba.length; i += 4) {
    if (
      Math.abs((image.rgba[i] as number) - rgb[0]) <= tol &&
      Math.abs((image.rgba[i + 1] as number) - rgb[1]) <= tol &&
      Math.abs((image.rgba[i + 2] as number) - rgb[2]) <= tol
    ) {
      count += 1;
    }
  }
  return count;
}

beforeAll(() => {
  renderRoot = mkdtempSync(join(tmpdir(), "fp50-fix-01-render-"));
  outputRoot = join(renderRoot, "render-output");
  mkdirSync(outputRoot, { recursive: true });
  adapter = createNativeRendererAdapter({
    outputRoot,
    document: createDefaultNativeHostDocument(),
  });
});

afterAll(() => {
  rmSync(renderRoot, { recursive: true, force: true });
});

describe.skipIf(!enabled)("FP50-FIX-01 real MCP -> Core -> Remotion content + camera_move", () => {
  it("a content shot accepts camera_move through the tool, renders content pixels, and the move changes the frames", async () => {
    const productionRoot = await openProductionRoot();
    try {
      const { runtime, rpc } = productionRoot;
      const shotId = await createShotViaMcp(rpc);

      // The content layer is written through the existing `update_shot`.
      await updateCapabilityViaMcp(rpc, shotId, [CODE_INVOCATION]);

      // Baseline: the content-only invocation set, rendered directly.
      const contentOnly = await renderCase("content-only", [CODE_INVOCATION]);

      // THE TOOL PATH: `camera_move` on the content shot must succeed.
      const moved = toolEnvelope(
        await rpc.request("tools/call", {
          name: "camera_move",
          arguments: { direction: "push", durationFrames: CONFIG.durationInFrames },
          _meta: { currentShotId: shotId },
        }),
      );
      expect(moved.isError, moved.text).toBe(false);

      // The tool persisted [content.code, camera.move].
      const listed = toolResult(
        await rpc.request("tools/call", { name: "list_shots", arguments: {} }),
      ) as { shots: readonly { id: string; capability?: readonly { capabilityId: string }[] }[] };
      const shot = listed.shots.find((entry) => entry.id === shotId);
      expect(shot).toBeDefined();
      const persisted = (shot?.capability ?? []) as readonly CapabilityInvocationLike[];
      expect(persisted.map((entry) => entry.capabilityId)).toEqual(["content.code", "camera.move"]);

      // The project renders through the MCP root (no refusal for the content shot).
      const head =
        runtime.facade.readSessionHead({ projectId: runtime.projectId, headRevisionId: "" }) ?? "";
      const project = (await runtime.facade.exportProject?.({
        projectId: runtime.projectId,
        headRevisionId: head,
      })) as
        { readonly ok: boolean; readonly stage?: string; readonly reason?: string } | undefined;
      expect(project?.ok, `${project?.stage ?? ""} ${project?.reason ?? ""}`).toBe(true);

      // The rendered frames show the content component's characteristic pixels...
      const withMove = await renderCase("with-move", persisted);
      expect(
        countNear(contentOnly.frames[LAST_FRAME] as DecodedPng, [199, 146, 234], 40),
      ).toBeGreaterThanOrEqual(5);
      expect(
        countNear(withMove.frames[LAST_FRAME] as DecodedPng, [199, 146, 234], 40),
      ).toBeGreaterThanOrEqual(5);

      // ...and the camera transform changes the pixels versus the no-move render.
      const contentOnlyHashes = contentOnly.frameHashes.join(",");
      const withMoveHashes = withMove.frameHashes.join(",");
      expect(withMoveHashes).not.toBe(contentOnlyHashes);

      process.stdout.write(
        `[FP50-FIX-01-E2E] ${JSON.stringify({
          capabilityIds: persisted.map((entry) => entry.capabilityId),
          contentPixelsContentOnly: countNear(
            contentOnly.frames[LAST_FRAME] as DecodedPng,
            [199, 146, 234],
            40,
          ),
          contentPixelsWithMove: countNear(
            withMove.frames[LAST_FRAME] as DecodedPng,
            [199, 146, 234],
            40,
          ),
          framesDiffer: withMoveHashes !== contentOnlyHashes,
        })}\n`,
      );
    } finally {
      await closeProductionRoot(productionRoot);
    }
  }, 900_000);
});
