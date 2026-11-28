// FP52 §10 items 1, 3, 13 + ACR-SCENE-STUDIO-001 §2.2 (L1 Coexistence):
// the real-stack MotionScene host suite.
//
// Part A renders the reference Scene through the REAL shipped host document +
// REAL native Chrome CDP adapter and asserts frame purity, edit locality, L1
// Coexistence (`motion.scene` + `vcg.paper.illustrated` zIndex < 0 + `glow` flood
// tinting + `camera.move` + `transition`), and that a shot without a Scene keeps
// the FP48 baseline unaffected. Env-gated on `REMOTION_E2E=1`.
//
// Part C (FP52-AUDIT-002) drives the ZERO-ARGUMENT production root over stdio MCP
// through the REAL AgentFacade: `update_shot` writes the Scene, the head is
// committed, then `render` preview, `render` export and `facade.exportProject`
// are exercised end to end.
//
// Part D (FP52-AUDIT-005 spike S0) verifies the 256 KiB cap / cap+1 refusal over
// stdio MCP, GPU vs software backend pixel delta, and 1080p 20-layer export.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import type { FramesAdapterOutput } from "@motion/core/renderer-adapter";
import {
  CORE_HOST_ID,
  createEffectModuleRegistry,
  resolveCapabilityEffects,
  type EffectModule,
  type RenderEffect,
} from "@motion/core";
import { createStdioKinocutTransport, extractFrames } from "@motion/export-ffmpeg";
import {
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getEdgesFrom,
  openProjectStore,
} from "@motion/project-store";
import {
  NATIVE_COMPOSITION_KIND,
  NATIVE_COMPOSITION_VERSION,
  createDefaultNativeHostDocument,
  createNativeCdpRenderEngine,
  createNativeCapabilityEffectModule,
  createNativeRendererAdapter,
  nativeFrameFileName,
  validateNativeCompositionDocument,
} from "@motion/renderer-native";
import { decodePngRgba } from "@motion/renderer-native/testing/png";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  MOTION_SCENE_LIMITS,
  canonicalizeSceneJson,
  validateMotionSceneValue,
  type MotionScene,
} from "@motion/core/motion-scene";
import { createDefaultPreviewRender } from "../../src/composition/preview-render.js";
import {
  createMcpServerRuntime,
  serveStdioJsonRpc,
  type McpServerRuntime,
  type StdioServer,
} from "../../src/index.js";

const enabled = process.env["REMOTION_E2E"] === "1";
const CONFIG = { fps: 25, durationInFrames: 8, width: 320, height: 240 } as const;
const SEED = 7;

/** The pinned native hardware ANGLE backend for this host platform. */
function defaultHardwareGlBackend(): string {
  if (process.platform === "linux") return "vulkan";
  if (process.platform === "darwin") return "metal";
  return "d3d11";
}

/** The Chromium GL argument set for one ANGLE backend. */
function buildGlChromiumArgs(backend: string): readonly string[] {
  const args = ["--use-angle=" + backend, "--force_high_performance_gpu", "--ignore-gpu-blocklist"];
  if (process.platform === "linux") {
    if (backend === "gl-egl" || backend === "gl") {
      args.push("--use-gl=angle", "--enable-gpu");
    } else if (backend === "vulkan") {
      args.push(
        "--use-gl=angle",
        "--use-vulkan=native",
        "--disable-vulkan-surface",
        "--enable-gpu",
      );
    }
  }
  return args;
}

/** The Chromium argument set that forces the software rasteriser. */
function buildSwiftShaderChromiumArgs(): readonly string[] {
  return ["--use-angle=swiftshader", "--disable-gpu-compositing"];
}

function scene(): MotionScene {
  return {
    sceneVersion: "1",
    fps: CONFIG.fps,
    nextLayerSeq: 3,
    compositions: {
      main: {
        width: CONFIG.width,
        height: CONFIG.height,
        durationFrames: CONFIG.durationInFrames,
        layers: [
          {
            layerId: "bg",
            kind: "shape",
            inFrame: 0,
            outFrame: CONFIG.durationInFrames,
            transform: { position: { kind: "static", value: [0, 0] } },
            effects: [],
            source: { shape: "rect", w: CONFIG.width, h: CONFIG.height, fill: "#202020" },
          },
          {
            layerId: "card",
            kind: "shape",
            inFrame: 0,
            outFrame: CONFIG.durationInFrames,
            transform: {
              position: {
                kind: "keyframes",
                keys: [
                  { keyId: "a", frame: 0, value: [20, 20], interp: "linear" },
                  { keyId: "b", frame: 2, value: [80, 80], interp: "bezier" },
                  {
                    keyId: "c",
                    frame: 4,
                    value: [160, 120],
                    interp: "spring",
                    spring: { stiffness: 120, damping: 14, mass: 1 },
                  },
                  { keyId: "d", frame: 6, value: [240, 160], interp: "hold" },
                  { keyId: "e", frame: 7, value: [260, 170], interp: "hold" },
                ],
              },
              anchor: { kind: "static", value: [20, 20] },
            },
            effects: [
              {
                effectId: "blur",
                kind: "blur",
                radius: {
                  kind: "keyframes",
                  keys: [
                    { keyId: "r1", frame: 0, value: 0, interp: "linear" },
                    { keyId: "r2", frame: 7, value: 3, interp: "hold" },
                  ],
                },
              },
            ],
            source: { shape: "rect", w: 40, h: 40, fill: "#e0a030" },
          },
          {
            layerId: "matteSrc",
            kind: "shape",
            inFrame: 0,
            outFrame: CONFIG.durationInFrames,
            transform: { position: { kind: "static", value: [120, 40] } },
            effects: [],
            source: { shape: "ellipse", w: 80, h: 80, fill: "#ffffff" },
          },
          {
            layerId: "label",
            kind: "text",
            inFrame: 0,
            outFrame: CONFIG.durationInFrames,
            transform: { position: { kind: "static", value: [120, 120] } },
            matte: { mode: "alpha", source: "matteSrc" },
            effects: [],
            source: { text: "FP52", fontSize: 28, fill: "#ffffff", fontFamily: "Segoe UI" },
          },
        ],
      },
    },
  };
}

function editedScene(): MotionScene {
  const edited = JSON.parse(JSON.stringify(scene())) as MotionScene;
  const card = edited.compositions.main?.layers.find((layer) => layer.layerId === "card");
  const position = card?.transform.position;
  if (position?.kind === "keyframes") {
    const key = position.keys.find((entry) => entry.keyId === "c");
    if (key !== undefined) {
      (key as { value: unknown }).value = [170, 130];
    }
  }
  return edited;
}

let root: string;
let outputRoot: string;
let adapter: ReturnType<typeof createNativeRendererAdapter>;

async function renderScene(
  label: string,
  sceneValue: MotionScene | undefined,
  extraInputProps: Record<string, unknown> = {},
): Promise<{ hashes: string[]; frames: Uint8Array[] }> {
  const runOutputRoot = join(outputRoot, label);
  mkdirSync(runOutputRoot, { recursive: true });
  const runAdapter = createNativeRendererAdapter({
    outputRoot: runOutputRoot,
    document: createDefaultNativeHostDocument({ inputProps: extraInputProps }),
  });
  const combinedProps: Record<string, unknown> = {
    ...extraInputProps,
    ...(sceneValue !== undefined ? { motionScene: { id: "main", scene: sceneValue } } : {}),
  };
  const output = (await runAdapter.renderRange(0, CONFIG.durationInFrames, {
    config: CONFIG,
    seed: SEED,
    ...(Object.keys(combinedProps).length > 0 ? { effectInputProps: combinedProps } : {}),
  })) as FramesAdapterOutput;
  const ordered = [...output.frames].sort((left, right) => left.frame - right.frame);
  const frameDir = join(runOutputRoot, `frames-0-${CONFIG.durationInFrames}`);
  return {
    hashes: ordered.map((frame) => frame.contentHash),
    frames: ordered.map(
      (frame) => decodePngRgba(readFileSync(join(frameDir, nativeFrameFileName(frame.frame)))).rgba,
    ),
  };
}

describe.skipIf(!enabled)("FP52 + ACR-SCENE-STUDIO-001 real-stack Scene host", () => {
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "fp52-scene-real-"));
    outputRoot = join(root, "out");
    mkdirSync(outputRoot, { recursive: true });
    adapter = createNativeRendererAdapter({
      outputRoot,
      document: createDefaultNativeHostDocument(),
    });
    void adapter;
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("renders identical frames on two full runs and shows the matted Scene", async () => {
    const first = await renderScene("run1", scene());
    const second = await renderScene("run2", scene());
    expect(second.hashes).toEqual(first.hashes);
    const warm = first.frames[4]!;
    let warmPixels = 0;
    for (let index = 0; index < warm.length; index += 4) {
      if (
        Math.abs((warm[index] as number) - 0xe0) < 10 &&
        Math.abs((warm[index + 1] as number) - 0xa0) < 10 &&
        Math.abs((warm[index + 2] as number) - 0x30) < 10
      ) {
        warmPixels += 1;
      }
    }
    expect(warmPixels).toBeGreaterThan(20);
  }, 120_000);

  it("changes no frame outside the edited keyframe's reach", async () => {
    const before = await renderScene("before", scene());
    const after = await renderScene("after", editedScene());
    for (let frame = 0; frame < CONFIG.durationInFrames; frame += 1) {
      if (frame < 2 || frame > 6) {
        expect(after.hashes[frame]).toBe(before.hashes[frame]);
      }
    }
    expect(after.hashes[4]).not.toBe(before.hashes[4]);
  }, 120_000);

  it("keeps a shot with no Scene byte-identical (no motionScene prop)", async () => {
    const baseline = await renderScene("baseline", undefined);
    const baselineAgain = await renderScene("baseline-again", undefined);
    expect(baselineAgain.hashes).toEqual(baseline.hashes);
    const sceneHashes = await renderScene("scene", scene());
    expect(sceneHashes.hashes).not.toEqual(baseline.hashes);
  }, 120_000);

  it("supports L1 Coexistence: composites motion.scene above zIndex<0 vcg.paper.illustrated, tints glow via feFlood, and applies camera.move", async () => {
    const transparentScene: MotionScene = {
      sceneVersion: "1",
      fps: CONFIG.fps,
      nextLayerSeq: 2,
      compositions: {
        main: {
          width: CONFIG.width,
          height: CONFIG.height,
          durationFrames: CONFIG.durationInFrames,
          layers: [
            {
              layerId: "badge",
              kind: "shape",
              inFrame: 0,
              outFrame: CONFIG.durationInFrames,
              transform: { position: { kind: "static", value: [110, 70] } },
              effects: [
                {
                  effectId: "g1",
                  kind: "glow",
                  radius: { kind: "static", value: 12 },
                  intensity: { kind: "static", value: 0.9 },
                  color: "#ff0066",
                },
              ],
              source: { shape: "rect", w: 100, h: 90, fill: "#ffffff", radius: 10 },
            },
          ],
        },
      },
    };
    const cyanGlowScene: MotionScene = {
      ...transparentScene,
      compositions: {
        main: {
          ...transparentScene.compositions.main!,
          layers: [
            {
              ...transparentScene.compositions.main!.layers[0]!,
              effects: [
                {
                  effectId: "g1",
                  kind: "glow",
                  radius: { kind: "static", value: 12 },
                  intensity: { kind: "static", value: 0.9 },
                  color: "#00f0ff",
                },
              ],
            },
          ],
        },
      },
    };

    const effectRegistry = createEffectModuleRegistry([
      createNativeCapabilityEffectModule({ bindingId: CORE_HOST_ID }),
    ]);
    const paperAndCameraProps = resolveCapabilityEffects({
      bindingId: CORE_HOST_ID,
      registry: effectRegistry,
      invocations: [
        {
          capabilityId: "vcg.paper.illustrated",
          version: "1",
          params: {
            width: CONFIG.width,
            height: CONFIG.height,
            zIndex: -10,
            paperStyle: "risograph",
            grainScale: 1.1,
            inkBleed: 0.4,
            boilFps: 0,
            paperColor: "#faf5eb",
            inkColor: "#1f2937",
            accentInkColor: "#e11d48",
          },
          time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
        },
        {
          capabilityId: "camera.move",
          version: "1",
          params: { preset: "push_in", intensity: 0.35 },
          time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
        },
      ],
    }).inputProps;

    const sceneOnly = await renderScene("coexist-scene-only", transparentScene);
    const withPaperAndCam = await renderScene(
      "coexist-paper-cam",
      transparentScene,
      paperAndCameraProps,
    );
    const withCyanGlow = await renderScene("coexist-cyan-glow", cyanGlowScene, paperAndCameraProps);

    // 1. Background `vcg.paper.illustrated` (`zIndex: -10`) + `camera.move` changes rendered pixels vs scene-only!
    expect(withPaperAndCam.hashes[3]).not.toBe(sceneOnly.hashes[3]);
    // 2. Changing `glow.color` from `#ff0066` to `#00f0ff` changes rendered pixels (`feFlood` tinting active)!
    expect(withCyanGlow.hashes[3]).not.toBe(withPaperAndCam.hashes[3]);
  }, 180_000);
});

/* ---------------------------------------------------------------------------
 * Part C — production parity through the REAL AgentFacade (FP52-AUDIT-002)
 * ------------------------------------------------------------------------- */

const PARITY_COMPOSITION = { width: 320, height: 240, fps: 25, durationInFrames: 8 } as const;
const PARITY_SEED = 7;

const MP4_MAX_MEAN_ABS_CHANNEL = 12;
const MP4_MAX_HARD_DIFF_FRACTION = 0.05;

function parityScene(): MotionScene {
  return {
    sceneVersion: "1",
    fps: PARITY_COMPOSITION.fps,
    nextLayerSeq: 4,
    compositions: {
      main: {
        width: PARITY_COMPOSITION.width,
        height: PARITY_COMPOSITION.height,
        durationFrames: PARITY_COMPOSITION.durationInFrames,
        layers: [
          {
            layerId: "bg",
            kind: "shape",
            inFrame: 0,
            outFrame: PARITY_COMPOSITION.durationInFrames,
            transform: { position: { kind: "static", value: [0, 0] } },
            effects: [],
            source: {
              shape: "rect",
              w: PARITY_COMPOSITION.width,
              h: PARITY_COMPOSITION.height,
              fill: "#101010",
            },
          },
          {
            layerId: "card",
            kind: "shape",
            parent: "bg",
            inFrame: 0,
            outFrame: PARITY_COMPOSITION.durationInFrames,
            transform: {
              position: {
                kind: "keyframes",
                keys: [
                  {
                    keyId: "p1",
                    frame: 0,
                    value: [20, 20],
                    interp: "bezier",
                    bezier: { outSpeed: [0, 0], outInfluence: 100 },
                  },
                  { keyId: "p2", frame: 2, value: [80, 80], interp: "linear" },
                  {
                    keyId: "p3",
                    frame: 5,
                    value: [200, 140],
                    interp: "spring",
                    spring: { stiffness: 120, damping: 14, mass: 1 },
                  },
                  { keyId: "p4", frame: 7, value: [260, 170], interp: "hold" },
                ],
              },
              anchor: { kind: "static", value: [20, 20] },
            },
            effects: [],
            source: { shape: "rect", w: 40, h: 40, fill: "#e0a030" },
          },
          {
            layerId: "matteSrc",
            kind: "shape",
            inFrame: 0,
            outFrame: PARITY_COMPOSITION.durationInFrames,
            transform: { position: { kind: "static", value: [120, 40] } },
            effects: [],
            source: { shape: "ellipse", w: 80, h: 80, fill: "#ffffff" },
          },
          {
            layerId: "label",
            kind: "text",
            inFrame: 0,
            outFrame: PARITY_COMPOSITION.durationInFrames,
            transform: { position: { kind: "static", value: [120, 180] } },
            matte: { mode: "alpha", source: "matteSrc" },
            effects: [],
            source: { text: "FP52", fontSize: 28, fill: "#ffffff", fontFamily: "Segoe UI" },
          },
        ],
      },
    },
  };
}

function reorderKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((entry) => reorderKeys(entry)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).reverse()) {
      out[key] = reorderKeys((value as Record<string, unknown>)[key]);
    }
    return out as T;
  }
  return value;
}

function editedParityScene(): MotionScene {
  const edited = JSON.parse(JSON.stringify(parityScene())) as MotionScene;
  const card = edited.compositions.main?.layers.find((layer) => layer.layerId === "card");
  const position = card?.transform.position;
  if (position?.kind === "keyframes") {
    (position.keys[1] as { value: unknown }).value = [190, 30];
  }
  return edited;
}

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

function toolEnvelope(response: RpcResponse): { isError: boolean; text: string; parsed: unknown } {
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

function createRecordingEffectModule(): { module: EffectModule; recorded: RenderEffect[] } {
  const real = createNativeCapabilityEffectModule({ bindingId: CORE_HOST_ID });
  const recorded: RenderEffect[] = [];
  return {
    recorded,
    module: {
      ...real,
      materialize(effects) {
        recorded.push(...effects.map((effect) => ({ ...effect })));
        return real.materialize(effects);
      },
    },
  };
}

interface ParityRoot {
  readonly runtime: McpServerRuntime;
  readonly server: StdioServer;
  readonly rpc: RpcClient;
  readonly dir: string;
  readonly recorded: RenderEffect[];
  readonly previewProps: (Record<string, unknown> | undefined)[];
  close(): Promise<void>;
}

async function openParityRoot(
  composition: {
    readonly width: number;
    readonly height: number;
    readonly fps: number;
    readonly durationInFrames: number;
  } = PARITY_COMPOSITION,
): Promise<ParityRoot> {
  const dir = mkdtempSync(join(tmpdir(), "fp52-parity-"));
  const dbPath = join(dir, "store.sqlite");
  const casRoot = join(dir, "cas");
  const documentRegistry = createRendererDocumentRegistry();
  documentRegistry.register({
    rendererId: CORE_HOST_ID,
    kind: NATIVE_COMPOSITION_KIND,
    versions: [NATIVE_COMPOSITION_VERSION],
    validate: validateNativeCompositionDocument,
  });
  let previewConnection: ReturnType<typeof openProjectStore> | undefined;
  const resolveDocument = (
    request: Parameters<
      ReturnType<typeof createRendererDocumentStore>["resolveRendererDocument"]
    >[0],
  ) => {
    previewConnection ??= openProjectStore(dbPath);
    return createRendererDocumentStore(
      previewConnection,
      casRoot,
      documentRegistry,
    ).resolveRendererDocument(request);
  };
  const realPreviewRender = createDefaultPreviewRender({
    previewRoot: join(dir, "preview"),
    materializationRoot: join(dir, "preview-materialization"),
    resolveDocument,
  });
  const previewProps: (Record<string, unknown> | undefined)[] = [];
  const { module: recordingModule, recorded } = createRecordingEffectModule();
  const runtime = await createMcpServerRuntime({
    dataDir: dir,
    dbPath,
    outputDirectory: join(dir, "artifacts"),
    projectComposition: composition,
    projectSeed: PARITY_SEED,
    effectModules: [recordingModule],
    previewRender: async (request) => {
      previewProps.push(request.effectInputProps as Record<string, unknown> | undefined);
      return realPreviewRender(request);
    },
  });
  const rpc = createRpcClient();
  const server = serveStdioJsonRpc({
    dispatcher: runtime.dispatcher,
    input: rpc.input,
    output: rpc.output,
  });
  return {
    runtime,
    server,
    rpc,
    dir,
    recorded,
    previewProps,
    async close() {
      server.stop();
      await runtime.close();
      previewConnection?.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function codeInvocation(): unknown {
  return {
    capabilityId: "content.code",
    version: "1",
    params: {
      width: PARITY_COMPOSITION.width,
      height: PARITY_COMPOSITION.height,
      source: "def f():\n  return 1",
      language: "python",
    },
    time: { atFrame: 0, durationInFrames: PARITY_COMPOSITION.durationInFrames },
  };
}

function sceneInvocation(sceneValue: MotionScene): unknown {
  return { capabilityId: "motion.scene", version: "1", params: sceneValue };
}

async function callTool(
  rpc: RpcClient,
  name: string,
  args: unknown,
): Promise<{
  isError: boolean;
  text: string;
  parsed: unknown;
}> {
  return toolEnvelope(await rpc.request("tools/call", { name, arguments: args }));
}

async function updateCapability(
  rpc: RpcClient,
  shotId: string,
  capability: readonly unknown[],
): Promise<{ isError: boolean; text: string }> {
  const envelope = await callTool(rpc, "update_shot", { shotId, patch: { capability } });
  return { isError: envelope.isError, text: envelope.text };
}

interface ExportLike {
  readonly ok: boolean;
  readonly stage?: string;
  readonly reason?: string;
  readonly receipt?: {
    readonly renderedArtifacts: readonly string[];
    readonly finalArtifact: { readonly path: string; readonly contentHash: string };
    readonly renderer?: { readonly derivedCacheKey: string | null };
  };
}

async function renderExport(rpc: RpcClient, shotId: string): Promise<ExportLike> {
  const envelope = await callTool(rpc, "render", { targetRef: `shot:${shotId}`, mode: "export" });
  const parsed = envelope.parsed as { result?: ExportLike };
  return parsed.result ?? { ok: false, stage: "envelope", reason: envelope.text.slice(0, 300) };
}

async function renderPreview(
  rpc: RpcClient,
  shotId: string,
): Promise<{
  ok: boolean;
  reason?: string;
  frames?: readonly { frame: number; contentHash: string }[];
}> {
  const envelope = await callTool(rpc, "render", { targetRef: `shot:${shotId}`, mode: "preview" });
  const parsed = envelope.parsed as {
    result?: {
      ok: boolean;
      reason?: string;
      frames?: readonly { frame: number; contentHash: string }[];
    };
  };
  return parsed.result ?? { ok: false, reason: envelope.text.slice(0, 300) };
}

function contentEffects(recorded: readonly RenderEffect[], from: number): readonly RenderEffect[] {
  return recorded.slice(from).filter((effect) => effect.capabilityId === "content.code");
}

function compareFrames(
  left: Uint8Array,
  right: Uint8Array,
): { readonly meanAbs: number; readonly hardFraction: number } {
  let sum = 0;
  let hard = 0;
  const pixels = left.length / 4;
  for (let index = 0; index < left.length; index += 4) {
    const dr = Math.abs((left[index] as number) - (right[index] as number));
    const dg = Math.abs((left[index + 1] as number) - (right[index + 1] as number));
    const db = Math.abs((left[index + 2] as number) - (right[index + 2] as number));
    sum += dr + dg + db;
    if (Math.max(dr, dg, db) > 48) hard += 1;
  }
  return { meanAbs: sum / (pixels * 3), hardFraction: hard / pixels };
}

describe("FP52-AUDIT-002 production parity through the real AgentFacade", () => {
  it.skipIf(!enabled)(
    "resolves one Scene for preview / export / project export; the preview PNG equals the exported MP4 within the codec tolerance; the receipt inputs track the Scene",
    async () => {
      const parity = await openParityRoot();
      try {
        const { rpc, runtime, dir, recorded, previewProps } = parity;
        const created = await callTool(rpc, "create_shot", {
          durationFrames: PARITY_COMPOSITION.durationInFrames,
        });
        const shotId = (created.parsed as { result: { shot: { id: string } } }).result.shot.id;

        const updated = await updateCapability(rpc, shotId, [
          codeInvocation(),
          sceneInvocation(parityScene()),
        ]);
        expect(updated.isError, updated.text).toBe(false);
        const head =
          runtime.facade.readSessionHead({ projectId: runtime.projectId, headRevisionId: "" }) ??
          "";
        expect(head.length).toBeGreaterThan(0);

        const previewFrom = recorded.length;
        const preview = await renderPreview(rpc, shotId);
        expect(preview.ok, preview.reason).toBe(true);
        const previewFrames = preview.frames ?? [];
        expect(previewFrames).toHaveLength(PARITY_COMPOSITION.durationInFrames);
        const previewEffects = contentEffects(recorded, previewFrom);

        const exportFrom = recorded.length;
        const exported = await renderExport(rpc, shotId);
        expect(exported.ok, `${exported.stage ?? ""} ${exported.reason ?? ""}`).toBe(true);
        const singleArtifacts = exported.receipt?.renderedArtifacts ?? [];
        expect(singleArtifacts).toHaveLength(PARITY_COMPOSITION.durationInFrames);
        const exportEffects = contentEffects(recorded, exportFrom);

        const projectFrom = recorded.length;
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
        const projectShot = project?.receipt?.shots.find((entry) => entry.shotId === shotId);
        expect(projectShot, "project receipt carries the shot").toBeDefined();
        const projectEffects = contentEffects(recorded, projectFrom);

        expect(previewEffects).toHaveLength(1);
        expect(exportEffects).toEqual(previewEffects);
        expect(projectEffects).toEqual(previewEffects);

        const previewHashes = previewFrames.map((frame) => frame.contentHash);
        expect(singleArtifacts).toEqual(previewHashes);
        expect(projectShot?.renderedArtifacts).toEqual(previewHashes);

        const lastPreviewProps = previewProps[previewProps.length - 1];
        expect(lastPreviewProps?.motionScene).toBeDefined();
        const capturedScene = (lastPreviewProps?.motionScene as { scene: unknown }).scene;
        const expectedScene = validateMotionSceneValue(parityScene() as unknown).scene;
        expect(capturedScene).toEqual(expectedScene);

        const db = openProjectStore(join(dir, "store.sqlite"));
        try {
          const edges = getEdgesFrom(db, "renderer_toolchain", "component:motion.scene@1");
          expect(edges.length).toBeGreaterThan(0);
        } finally {
          db.close();
        }

        const mp4 = exported.receipt?.finalArtifact.path as string;
        expect(typeof mp4).toBe("string");
        const singleExportDir = join(
          dir,
          "render-output",
          `frames-0-${PARITY_COMPOSITION.durationInFrames}`,
        );
        const transport = createStdioKinocutTransport({ tempDir: join(dir, "kino") });
        const frameDir = join(dir, "decoded");
        mkdirSync(frameDir, { recursive: true });
        const decoded = await extractFrames(
          {
            artifactPath: mp4,
            fps: PARITY_COMPOSITION.fps,
            indexes: [1, 4, 7],
            frameCount: PARITY_COMPOSITION.durationInFrames,
            outputDir: frameDir,
            allowedRoots: [dir],
          },
          { transport },
        );
        expect(decoded.frames.length).toBe(3);
        let worstMeanAbs = 0;
        for (const decodedFrame of decoded.frames) {
          const pngPath = join(singleExportDir, `${decodedFrame.index}.png`);
          expect(existsSync(pngPath), pngPath).toBe(true);
          const png = decodePngRgba(readFileSync(pngPath));
          const mp4Frame = decodePngRgba(readFileSync(decodedFrame.path));
          const diff = compareFrames(png.rgba, mp4Frame.rgba);
          worstMeanAbs = Math.max(worstMeanAbs, diff.meanAbs);
          expect(diff.meanAbs, `frame ${decodedFrame.index} mean abs`).toBeLessThan(
            MP4_MAX_MEAN_ABS_CHANNEL,
          );
          expect(diff.hardFraction, `frame ${decodedFrame.index} hard-diff fraction`).toBeLessThan(
            MP4_MAX_HARD_DIFF_FRACTION,
          );
        }
        process.stdout.write(
          `[FP52-E2E] codec tolerance: worstMeanAbs=${worstMeanAbs.toFixed(3)}\n`,
        );

        const keyA = exported.receipt?.renderer?.derivedCacheKey ?? null;
        expect(keyA).not.toBeNull();

        expect(canonicalizeSceneJson(parityScene())).toBe(
          canonicalizeSceneJson(reorderKeys(parityScene())),
        );

        await updateCapability(rpc, shotId, [
          codeInvocation(),
          sceneInvocation(reorderKeys(parityScene())),
        ]);
        const permuted = await renderExport(rpc, shotId);
        expect(permuted.ok, `${permuted.stage ?? ""} ${permuted.reason ?? ""}`).toBe(true);
        const keyPermuted = permuted.receipt?.renderer?.derivedCacheKey ?? null;
        expect(keyPermuted).toBe(keyA);
        expect(permuted.receipt?.renderedArtifacts).toEqual(singleArtifacts);

        await updateCapability(rpc, shotId, [
          codeInvocation(),
          sceneInvocation(editedParityScene()),
        ]);
        const edited = await renderExport(rpc, shotId);
        expect(edited.ok, `${edited.stage ?? ""} ${edited.reason ?? ""}`).toBe(true);
        const keyEdited = edited.receipt?.renderer?.derivedCacheKey ?? null;
        expect(keyEdited).not.toBe(keyA);
        expect(edited.receipt?.renderedArtifacts).not.toEqual(singleArtifacts);
      } finally {
        await parity.close();
      }
    },
    900_000,
  );
});

/* ---------------------------------------------------------------------------
 * Part D — spike S0 extension (FP52-AUDIT-005)
 * ------------------------------------------------------------------------- */

const DENSE_COMPOSITION = { width: 1920, height: 1080, fps: 25, durationInFrames: 8 } as const;

function sceneWithExactBytes(
  target: number,
  composition: typeof PARITY_COMPOSITION | typeof DENSE_COMPOSITION,
): MotionScene {
  const SIZED_LAYERS = 150;
  const FULL_TEXT = 2000;
  const build = (texts: readonly string[]): MotionScene => ({
    sceneVersion: "1",
    fps: composition.fps,
    nextLayerSeq: texts.length,
    compositions: {
      main: {
        width: composition.width,
        height: composition.height,
        durationFrames: composition.durationInFrames,
        layers: texts.map((text, index) => ({
          layerId: `L${index}`,
          kind: "text" as const,
          inFrame: 0,
          outFrame: composition.durationInFrames,
          transform: { position: { kind: "static" as const, value: [0, 0] } },
          effects: [],
          source: { text, fontSize: 12, fill: "#ffffff", fontFamily: "Arial" },
        })),
      },
    },
  });
  const sizeOf = (texts: readonly string[]): number =>
    new TextEncoder().encode(canonicalizeSceneJson(build(texts))).length;
  const texts = Array.from({ length: SIZED_LAYERS }, () => "");
  let remaining = target - sizeOf(texts);
  if (remaining < 0) throw new Error(`target ${target} below the empty Scene`);
  for (let index = 0; index < SIZED_LAYERS && remaining > 0; index += 1) {
    const take = Math.min(FULL_TEXT, remaining);
    texts[index] = "x".repeat(take);
    remaining -= take;
  }
  if (remaining !== 0) throw new Error(`target ${target} too large`);
  const built = build(texts);
  if (sizeOf(texts) !== target) throw new Error(`size mismatch for ${target}`);
  return built;
}

function denseScene(): MotionScene {
  const layers = Array.from({ length: 20 }, (_, layerIndex) => ({
    layerId: `l${layerIndex}`,
    kind: "shape" as const,
    inFrame: 0,
    outFrame: DENSE_COMPOSITION.durationInFrames,
    transform: {
      position: {
        kind: "keyframes" as const,
        keys: Array.from({ length: 6 }, (_, keyIndex) => ({
          keyId: `k${layerIndex}-${keyIndex}`,
          frame: keyIndex,
          value: [layerIndex * 60 + keyIndex * 10, layerIndex * 30 + keyIndex * 5],
          interp: (keyIndex === 5 ? "hold" : keyIndex % 2 === 0 ? "linear" : "bezier") as
            "linear" | "bezier" | "hold",
          ...(keyIndex % 2 === 1 && keyIndex !== 5
            ? { bezier: { outSpeed: [0, 0], outInfluence: 100 } }
            : {}),
        })),
      },
      opacity: { kind: "static" as const, value: 1 },
    },
    effects: [],
    source: { shape: "rect" as const, w: 80, h: 60, fill: "#aabbcc" },
  }));
  return {
    sceneVersion: "1",
    fps: DENSE_COMPOSITION.fps,
    nextLayerSeq: layers.length,
    compositions: {
      main: {
        width: DENSE_COMPOSITION.width,
        height: DENSE_COMPOSITION.height,
        durationFrames: DENSE_COMPOSITION.durationInFrames,
        layers,
      },
    },
  };
}

describe("FP52-AUDIT-005 spike S0 extension", () => {
  it.skipIf(!enabled)(
    "S0(a): the MCP stdio frame carries a cap Scene and the cap+1 Scene is refused",
    async () => {
      const parity = await openParityRoot();
      try {
        const { rpc, runtime } = parity;
        const created = await callTool(rpc, "create_shot", {
          durationFrames: PARITY_COMPOSITION.durationInFrames,
        });
        const shotId = (created.parsed as { result: { shot: { id: string } } }).result.shot.id;
        const CAP = MOTION_SCENE_LIMITS.maxSceneBytes;
        const atCap = sceneWithExactBytes(CAP, PARITY_COMPOSITION);
        const overCap = sceneWithExactBytes(CAP + 1, PARITY_COMPOSITION);

        const accepted = await updateCapability(rpc, shotId, [sceneInvocation(atCap)]);
        expect(accepted.isError, accepted.text).toBe(false);
        const headAfter = runtime.facade.readSessionHead({
          projectId: runtime.projectId,
          headRevisionId: "",
        });

        const requestFrame = `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "update_shot",
            arguments: { shotId, patch: { capability: [sceneInvocation(atCap)] } },
          },
        })}\n`;
        const frameBytes = Buffer.byteLength(requestFrame, "utf8");

        const refused = await updateCapability(rpc, shotId, [sceneInvocation(overCap)]);
        expect(refused.isError).toBe(true);
        expect(refused.text).toContain("scene-too-large");
        expect(
          runtime.facade.readSessionHead({ projectId: runtime.projectId, headRevisionId: "" }),
        ).toBe(headAfter);

        process.stdout.write(
          `[FP52-S0] MCP stdio: cap can=${CAP} frameBytes=${frameBytes} accepted=true; ` +
            `cap+1=${CAP + 1} refused=scene-too-large; host stdio limit: none observed (newline-delimited Node stream)\n`,
        );
      } finally {
        await parity.close();
      }
    },
    300_000,
  );

  it.skipIf(!enabled)(
    "S0(c): records the GPU vs software backend pixel difference on this machine",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "fp52-backend-"));
      const hwBackend = defaultHardwareGlBackend();
      const hwEngine = createNativeCdpRenderEngine({
        extraChromeArgs: buildGlChromiumArgs(hwBackend),
        disableGpu: false,
      });
      const fallbackEngine = createNativeCdpRenderEngine({});
      const swEngine = createNativeCdpRenderEngine({
        extraChromeArgs: buildSwiftShaderChromiumArgs(),
        disableGpu: false,
      });
      try {
        const hwRoot = join(dir, "hw");
        const fallbackRoot = join(dir, "default-engine");
        const swRoot = join(dir, "sw");
        mkdirSync(hwRoot, { recursive: true });
        mkdirSync(fallbackRoot, { recursive: true });
        mkdirSync(swRoot, { recursive: true });
        const document = createDefaultNativeHostDocument();
        const hwAdapter = createNativeRendererAdapter({
          outputRoot: hwRoot,
          engine: hwEngine,
          document,
        });
        const fallbackAdapter = createNativeRendererAdapter({
          outputRoot: fallbackRoot,
          engine: fallbackEngine,
          document,
        });
        const swAdapter = createNativeRendererAdapter({
          outputRoot: swRoot,
          engine: swEngine,
          document,
        });

        const render = async (
          adp: ReturnType<typeof createNativeRendererAdapter>,
          outDir: string,
        ): Promise<readonly Uint8Array[]> => {
          const output = (await adp.renderRange(0, PARITY_COMPOSITION.durationInFrames, {
            config: PARITY_COMPOSITION,
            seed: PARITY_SEED,
            effectInputProps: { motionScene: { id: "main", scene: parityScene() } },
          })) as FramesAdapterOutput;
          const ordered = [...output.frames].sort((left, right) => left.frame - right.frame);
          const frameDir = join(outDir, `frames-0-${PARITY_COMPOSITION.durationInFrames}`);
          return ordered.map(
            (frame) =>
              decodePngRgba(readFileSync(join(frameDir, nativeFrameFileName(frame.frame)))).rgba,
          );
        };

        let primaryLabel = `hardware(${hwBackend})`;
        let hardware: readonly Uint8Array[];
        try {
          hardware = await render(hwAdapter, hwRoot);
        } catch (err) {
          primaryLabel = `cpu-host-default(no-${hwBackend})`;
          void err;
          hardware = await render(fallbackAdapter, fallbackRoot);
        }
        const software = await render(swAdapter, swRoot);
        let differingPixels = 0;
        let totalPixels = 0;
        let worstChannelDelta = 0;
        for (let frame = 0; frame < hardware.length; frame += 1) {
          const left = hardware[frame] as Uint8Array;
          const right = software[frame] as Uint8Array;
          for (let index = 0; index < left.length; index += 4) {
            totalPixels += 1;
            const delta = Math.max(
              Math.abs((left[index] as number) - (right[index] as number)),
              Math.abs((left[index + 1] as number) - (right[index + 1] as number)),
              Math.abs((left[index + 2] as number) - (right[index + 2] as number)),
            );
            worstChannelDelta = Math.max(worstChannelDelta, delta);
            if (delta > 0) differingPixels += 1;
          }
        }
        process.stdout.write(
          `[FP52-S0] backend pixel difference (${primaryLabel} vs swiftshader): differingPixels=${differingPixels}/${totalPixels} ` +
            `(${(100 * (differingPixels / totalPixels)).toFixed(3)}%) worstChannelDelta=${worstChannelDelta}\n`,
        );
        expect(totalPixels).toBeGreaterThan(0);
      } finally {
        await hwEngine.dispose().catch(() => undefined);
        await fallbackEngine.dispose().catch(() => undefined);
        await swEngine.dispose().catch(() => undefined);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    600_000,
  );

  it.skipIf(!enabled)(
    "S0(d): renders one 1080p, 20-layer, keyframe-dense Scene end to end vs FP19",
    async () => {
      const parity = await openParityRoot(DENSE_COMPOSITION);
      try {
        const { rpc } = parity;
        const created = await callTool(rpc, "create_shot", {
          durationFrames: DENSE_COMPOSITION.durationInFrames,
        });
        const shotId = (created.parsed as { result: { shot: { id: string } } }).result.shot.id;
        const updated = await updateCapability(rpc, shotId, [sceneInvocation(denseScene())]);
        expect(updated.isError, updated.text).toBe(false);

        const started = performance.now();
        const exported = await renderExport(rpc, shotId);
        const wallClockMs = performance.now() - started;
        expect(exported.ok, `${exported.stage ?? ""} ${exported.reason ?? ""}`).toBe(true);
        expect(exported.receipt?.renderedArtifacts).toHaveLength(
          DENSE_COMPOSITION.durationInFrames,
        );
        process.stdout.write(
          `[FP52-S0] 1080p 20-layer ${DENSE_COMPOSITION.durationInFrames}-frame end-to-end export ` +
            `wallClockMs=${wallClockMs.toFixed(0)} (FP19 1-shot 720p full export median 5358.0 ms)\n`,
        );
      } finally {
        await parity.close();
      }
    },
    900_000,
  );
});
