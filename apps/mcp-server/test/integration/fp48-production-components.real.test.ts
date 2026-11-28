// FP48-production-component-wiring — the real-stack acceptance suite.
//
// Authority: docs/construction/VM-FACTORY-001/FP48-production-component-wiring.md
// §10/§11; ACR-FACTORY-FP48-001 §6 items 1–5.
//
// Env-gated on `REMOTION_E2E=1` (like FP07/FP08/FP09). Part A renders each of the
// six FP37 content components through the REAL shipped document + REAL FP07
// effect seam + REAL Chrome native CDP adapter and asserts REAL decoded pixels.
// Part B drives the ZERO-ARGUMENT production root over stdio MCP and proves:
// a content shot renders an export AND a project-level export keeps the layers
// (pre-transition frame hashes equal the single-shot export), that `camera.move`
// and `transition` change the pixels through `exportProject`, that an unsupported
// capability fails the whole project export closed, that a not-ready layer fails
// closed with `FRAME_COMPONENT_NOT_READY` publishing no artifact, and that each
// render records the FP35 selection provenance (FP48-AUDIT-004).
//
// Run ALONE: REMOTION_E2E=1 + KINOCUT_BIN + the pinned Chrome for Testing.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import {
  CORE_HOST_ID,
  createEffectModuleRegistry,
  resolveCapabilityEffects,
  type CapabilityInvocationLike,
} from "@motion/core";
import { CapabilityPackError, createCapabilityPackHost } from "@motion/core/pack-manifest";
import { getEdgesFrom, openProjectStore } from "@motion/project-store";
import type { FramesAdapterOutput } from "@motion/core/renderer-adapter";
import {
  createDefaultNativeHostDocument,
  createNativeCapabilityEffectModule,
  createNativeRendererAdapter,
  nativeFrameFileName,
} from "@motion/renderer-native";
import { FP37_CHECKER_HASH } from "@motion/renderer-native/content-components";
import { decodePngRgba, type DecodedPng } from "@motion/renderer-native/testing/png";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildContentComponentPackManifest } from "../../src/composition/content-component-pack.js";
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

function contentInvocation(
  capabilityId: string,
  params: Record<string, unknown>,
): CapabilityInvocationLike {
  return {
    capabilityId,
    version: "1",
    params: { width: CONFIG.width, height: CONFIG.height, ...params },
    time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
  };
}

let root: string;
let outputRoot: string;
let adapter: ReturnType<typeof createNativeRendererAdapter>;

async function renderCase(
  label: string,
  invocations: readonly CapabilityInvocationLike[],
): Promise<{
  readonly label: string;
  readonly frameHashes: readonly string[];
  readonly frames: readonly DecodedPng[];
}> {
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
    label,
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

function countRedDominant(image: DecodedPng): number {
  let count = 0;
  for (let i = 0; i < image.rgba.length; i += 4) {
    const r = image.rgba[i] as number;
    const g = image.rgba[i + 1] as number;
    const b = image.rgba[i + 2] as number;
    if (r > 120 && g < 80 && b < 80) count += 1;
  }
  return count;
}

/* ------------------------------------------------ Part B: the MCP production root */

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
function toolResult(response: RpcResponse): unknown {
  const result = response.result as { content: readonly { text: string }[]; isError?: boolean };
  const parsed = JSON.parse(result.content[0]?.text ?? "{}") as { result?: unknown };
  return parsed.result;
}
function toolEnvelope(response: RpcResponse): {
  readonly isError: boolean;
  readonly text: string;
  readonly parsed: unknown;
} {
  const result = response.result as
    { content: readonly { text: string }[]; isError?: boolean } | undefined;
  const text = result?.content[0]?.text ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { isError: result?.isError === true, text, parsed };
}

const CODE_INVOCATION = {
  capabilityId: "content.code",
  version: "1",
  params: { width: 320, height: 240, source: "def f():\n  return 1", language: "python" },
  time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
};

interface ProductionRoot {
  readonly runtime: McpServerRuntime;
  readonly server: StdioServer;
  readonly rpc: RpcClient;
  readonly dir: string;
}

async function openProductionRoot(): Promise<ProductionRoot> {
  const dir = mkdtempSync(join(tmpdir(), "fp48-mcp-"));
  const runtime = await createMcpServerRuntime({
    dataDir: dir,
    dbPath: join(dir, "store.sqlite"),
    outputDirectory: join(dir, "artifacts"),
    projectComposition: { width: 320, height: 240, fps: 25, durationInFrames: 8 },
    projectSeed: 7,
  });
  const rpc = createRpcClient();
  const server = serveStdioJsonRpc({
    dispatcher: runtime.dispatcher,
    input: rpc.input,
    output: rpc.output,
  });
  return { runtime, server, rpc, dir };
}

async function closeProductionRoot(productionRoot: ProductionRoot): Promise<void> {
  productionRoot.server.stop();
  await productionRoot.runtime.close();
  rmSync(productionRoot.dir, { recursive: true, force: true });
}

async function createShotViaMcp(rpc: RpcClient): Promise<string> {
  const envelope = toolEnvelope(
    await rpc.request("tools/call", { name: "create_shot", arguments: { durationFrames: 8 } }),
  );
  const parsed = envelope.parsed as { result: { shot: { id: string } } };
  return parsed.result.shot.id;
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

function currentHead(runtime: McpServerRuntime): string {
  return runtime.facade.readSessionHead({ projectId: runtime.projectId, headRevisionId: "" }) ?? "";
}

/** Export the whole project and return the single shot's rendered-frame hashes. */
async function projectShotHashes(
  productionRoot: ProductionRoot,
  shotId: string,
): Promise<readonly string[]> {
  const { runtime } = productionRoot;
  const head = currentHead(runtime);
  const project = (await runtime.facade.exportProject?.({
    projectId: runtime.projectId,
    headRevisionId: head,
  })) as
    | {
        readonly ok: boolean;
        readonly stage?: string;
        readonly reason?: string;
        readonly receipt?: {
          readonly shots: readonly {
            readonly shotId: string;
            readonly renderedArtifacts: readonly string[];
          }[];
        };
      }
    | undefined;
  expect(project?.ok, `${project?.stage ?? ""} ${project?.reason ?? ""}`).toBe(true);
  const shot = project?.receipt?.shots.find((entry) => entry.shotId === shotId);
  expect(shot, "project receipt carries the shot").toBeDefined();
  return shot?.renderedArtifacts ?? [];
}

describe.skipIf(!enabled)("FP48 real MCP -> Core -> native CDP host -> kinocut path", () => {
  it("keeps the layer in a project export; project frames equal the single-shot export; the render records the FP35 selection", async () => {
    const productionRoot = await openProductionRoot();
    try {
      const { rpc, dir } = productionRoot;
      const shotId = await createShotViaMcp(rpc);
      await updateCapabilityViaMcp(rpc, shotId, [CODE_INVOCATION]);

      const exported = toolResult(
        await rpc.request("tools/call", {
          name: "render",
          arguments: { targetRef: `shot:${shotId}`, mode: "export" },
        }),
      ) as {
        readonly ok: boolean;
        readonly stage?: string;
        readonly reason?: string;
        readonly receipt?: { readonly renderedArtifacts: readonly string[] };
      };
      expect(exported.ok, `${exported.stage ?? ""} ${exported.reason ?? ""}`).toBe(true);
      const singleHashes = exported.receipt?.renderedArtifacts ?? [];
      expect(singleHashes).toHaveLength(CONFIG.durationInFrames);

      // §10 item 3: the project-level export's pre-transition frame hashes equal
      // the single-shot export (this fails if `exportProject` drops the effects).
      const projectHashes = await projectShotHashes(productionRoot, shotId);
      expect(projectHashes).toEqual(singleHashes);

      // §6 item 7 / FP48-AUDIT-004: the render recorded the FP35 selection
      // provenance, so FP36 `PACK_REFERENCED_BY_REVISION` protection is real.
      const db = openProjectStore(join(dir, "store.sqlite"));
      try {
        const edges = getEdgesFrom(db, "renderer_toolchain", "component:content.code@1");
        expect(edges.length).toBeGreaterThan(0);
        const host = createCapabilityPackHost({ connection: db });
        host.installPack(buildContentComponentPackManifest());
        let thrown: unknown = null;
        try {
          host.uninstallPack("content-component-pack-v1");
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(CapabilityPackError);
        expect((thrown as CapabilityPackError).code).toBe("PACK_REFERENCED_BY_REVISION");
      } finally {
        db.close();
      }
    } finally {
      await closeProductionRoot(productionRoot);
    }
  }, 900_000);

  it("camera.move and transition change the pixels through exportProject", async () => {
    const productionRoot = await openProductionRoot();
    try {
      const { rpc } = productionRoot;
      const shotId = await createShotViaMcp(rpc);
      await updateCapabilityViaMcp(rpc, shotId, [CODE_INVOCATION]);
      const baseline = await projectShotHashes(productionRoot, shotId);

      // camera.move (a layer-stack transform) MUST move the pixels.
      await updateCapabilityViaMcp(rpc, shotId, [
        CODE_INVOCATION,
        {
          capabilityId: "camera.move",
          version: "1.0.0",
          params: { direction: "push", durationInFrames: CONFIG.durationInFrames, amount: 0.5 },
          time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
        },
      ]);
      const withCamera = await projectShotHashes(productionRoot, shotId);
      expect(withCamera).not.toEqual(baseline);

      // transition (a full-frame overlay) MUST move the pixels too.
      await updateCapabilityViaMcp(rpc, shotId, [
        CODE_INVOCATION,
        {
          capabilityId: "transition",
          version: "1.0.0",
          params: { style: "fade", durationInFrames: CONFIG.durationInFrames },
          time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
        },
      ]);
      const withTransition = await projectShotHashes(productionRoot, shotId);
      expect(withTransition).not.toEqual(baseline);
      expect(withTransition).not.toEqual(withCamera);
    } finally {
      await closeProductionRoot(productionRoot);
    }
  }, 900_000);

  it("fails the whole project export closed for an unsupported capability pair, naming it", async () => {
    const productionRoot = await openProductionRoot();
    try {
      const { runtime, rpc } = productionRoot;
      const shotId = await createShotViaMcp(rpc);
      await updateCapabilityViaMcp(rpc, shotId, [
        CODE_INVOCATION,
        {
          capabilityId: "camera.tilt",
          version: "1",
          params: { direction: "left", durationInFrames: CONFIG.durationInFrames },
          time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
        },
      ]);

      const project = (await runtime.facade.exportProject?.({
        projectId: runtime.projectId,
        headRevisionId: currentHead(runtime),
      })) as
        { readonly ok: boolean; readonly stage?: string; readonly reason?: string } | undefined;
      expect(project?.ok).toBe(false);
      expect(project?.stage).toBe("selection");
      expect(JSON.stringify(project)).toContain("camera.tilt");
    } finally {
      await closeProductionRoot(productionRoot);
    }
  }, 900_000);

  it("fails closed with FRAME_COMPONENT_NOT_READY for a not-ready layer, publishing no artifact", async () => {
    const productionRoot = await openProductionRoot();
    try {
      const { rpc, dir } = productionRoot;
      const shotId = await createShotViaMcp(rpc);
      await updateCapabilityViaMcp(rpc, shotId, [
        { ...CODE_INVOCATION, params: { ...CODE_INVOCATION.params, assetsLoaded: false } },
      ]);

      const outcome = toolResult(
        await rpc.request("tools/call", {
          name: "render",
          arguments: { targetRef: `shot:${shotId}`, mode: "export" },
        }),
      ) as { readonly ok: boolean; readonly stage?: string; readonly reason?: string };
      expect(outcome.ok).toBe(false);
      // No fallback to the toy scene: the render fails with the component's code.
      expect(JSON.stringify(outcome)).toContain("FRAME_COMPONENT_NOT_READY");

      const artifactDir = join(dir, "artifacts");
      const published = existsSync(artifactDir)
        ? readdirSync(artifactDir).filter((name) => name.endsWith(".mp4"))
        : [];
      expect(published).toEqual([]);
    } finally {
      await closeProductionRoot(productionRoot);
    }
  }, 900_000);
});

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "fp48-production-"));
  outputRoot = join(root, "render-output");
  mkdirSync(outputRoot, { recursive: true });
  adapter = createNativeRendererAdapter({
    outputRoot,
    document: createDefaultNativeHostDocument(),
  });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!enabled)(
  "FP48 real Chrome + native CDP host six content components (direct adapter)",
  () => {
    it("renders each content component with its real pixels, distinct from the toy baseline", async () => {
      const baseline = await renderCase("baseline", []);
      const cases: readonly {
        readonly label: string;
        readonly invocation: CapabilityInvocationLike;
        readonly assert: (f: DecodedPng) => number;
        readonly min: number;
      }[] = [
        {
          label: "content.code",
          invocation: contentInvocation("content.code", {
            source: "def f():\n  return 1",
            language: "python",
          }),
          assert: (f) => countNear(f, [199, 146, 234], 40),
          min: 5,
        },
        {
          label: "content.terminal",
          invocation: contentInvocation("content.terminal", {
            entries: [{ command: "pytest -q", output: "1 failed", exitCode: 1 }],
          }),
          assert: (f) => countNear(f, [229, 115, 115], 40),
          min: 5,
        },
        {
          label: "content.chart",
          invocation: contentInvocation("content.chart", {
            chartType: "bar",
            series: [{ name: "y", values: [1, 3, 2] }],
            axis: { xLabel: "x", yLabel: "y" },
          }),
          assert: (f) => countNear(f, [79, 195, 247], 40),
          min: 5,
        },
        {
          label: "content.architecture",
          invocation: contentInvocation("content.architecture", {
            nodes: [{ id: "a", label: "Client", x: 20, y: 20, width: 120, height: 48 }],
            edges: [],
          }),
          assert: (f) => countNear(f, [16, 35, 63], 24),
          min: 100,
        },
        {
          label: "content.image",
          invocation: contentInvocation("content.image", {
            assetHash: FP37_CHECKER_HASH,
            fit: "cover",
          }),
          assert: countRedDominant,
          min: 100,
        },
        {
          label: "content.css3d",
          invocation: contentInvocation("content.css3d", {
            plane: { text: "3D", background: "#10233f" },
            transforms: [{ rotateY: 40 }],
          }),
          assert: (f) => countNear(f, [16, 35, 63], 24),
          min: 100,
        },
      ];

      for (const testCase of cases) {
        const rendered = await renderCase(testCase.label, [testCase.invocation]);
        expect(rendered.frameHashes).toHaveLength(CONFIG.durationInFrames);
        for (const hash of rendered.frameHashes) expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/);
        // The layer changes every frame versus the toy baseline.
        expect(rendered.frameHashes.join(","), testCase.label).not.toBe(
          baseline.frameHashes.join(","),
        );
        const last = rendered.frames[LAST_FRAME] as DecodedPng;
        expect(
          testCase.assert(last),
          `${testCase.label} characteristic pixels`,
        ).toBeGreaterThanOrEqual(testCase.min);
        process.stdout.write(
          `[FP48-E2E] ${testCase.label} characteristicPixels=${testCase.assert(last)} hash=${rendered.frameHashes[LAST_FRAME]}\n`,
        );
      }
    }, 900_000);

    it("two invocations differing only in JSON key order render byte-identical frames", async () => {
      const a = await renderCase("order-a", [
        contentInvocation("content.chart", {
          chartType: "bar",
          series: [{ name: "y", values: [1, 3, 2] }],
          axis: { xLabel: "x", yLabel: "y" },
        }),
      ]);
      const b = await renderCase("order-b", [
        {
          capabilityId: "content.chart",
          version: "1",
          params: {
            axis: { yLabel: "y", xLabel: "x" },
            series: [{ values: [1, 3, 2], name: "y" }],
            chartType: "bar",
            height: CONFIG.height,
            width: CONFIG.width,
          },
          time: { durationInFrames: CONFIG.durationInFrames, atFrame: 0 },
        },
      ]);
      expect(a.frameHashes.join(",")).toBe(b.frameHashes.join(","));
    }, 300_000);

    it("FP48-AUDIT-006: a not-ready layer fails closed with FRAME_COMPONENT_NOT_READY (direct adapter)", async () => {
      await expect(
        renderCase("not-ready", [
          contentInvocation("content.code", {
            source: "def f():\n  return 1",
            language: "python",
            assetsLoaded: false,
          }),
        ]),
      ).rejects.toThrow(/FRAME_COMPONENT_NOT_READY/);
    }, 300_000);
  },
);
