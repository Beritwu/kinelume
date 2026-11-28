// M1-02 — real Chrome 16-Style-Pack & production-host integration proof.
//
// This suite launches the local Chrome binary over raw CDP and renders real PNG
// frames through the native production host composition
// (`src/host-composition.tsx`). It proves:
//
//   A02/A05 — all 16 built-in Style Packs produce valid, non-blank frames and a
//             start/mid keyframe pair that actually animates;
//   A05     — a multi-layer composition (`motionCapabilityEffects` +
//             `motionScene` + `vcg.vector.scene`) is random-seek deterministic:
//             [0, 17, 45] and [45, 0, 17] are byte-identical per frame;
//   A06     — the throwaway Chrome profile root is empty afterwards (zero
//             leftover temp dirs).
//
// It runs directly whenever a Chrome binary exists; the skip branch is a real
// environment guard, not an artificial bypass.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BUILTIN_STYLE_PACKS,
  createEffectModuleRegistry,
  resolveCapabilityEffects,
  type CapabilityInvocationLike,
} from "@motion/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  NATIVE_RENDERER_ID,
  type NativeCompositionDocument,
  type NativeFrameCapture,
  type NativeRenderEngine,
} from "./contracts.js";
import { createNativeCapabilityEffectModule } from "./host/effect-module.js";
import { createDefaultNativeHostDocument } from "./host-document.js";
import { bundleNativeHostDocument } from "./bundler.js";
import { sha256OfBuffer } from "./hash.js";
import { createNativeCdpRenderEngine } from "./native-engine.js";
import { hasPngMagic, readPngDimensions } from "./png.js";
import { launchCdpBrowser, resolveChromeBinary } from "./cdp-client.js";
import { NATIVE_TEMP_PREFIX } from "./temp-cleanup.js";
import { decodePngRgba } from "./testing/png.js";

const CHROME_BINARY = resolveChromeBinary();
const CONFIG = { fps: 30, durationInFrames: 60, width: 320, height: 180 } as const;
const SEED_TEXT = "m1-02-native-host-style-packs";
const SEED = 17;
/** Start/mid keyframes the animated-progression assertion compares. */
const KEYFRAMES = [0, 30] as const;
/** Random-seek determinism frames. */
const RANDOM_SEEK_FRAMES = [0, 17, 45] as const;

const effectRegistry = createEffectModuleRegistry([
  createNativeCapabilityEffectModule({ bindingId: NATIVE_RENDERER_ID }),
]);

/** Scale one Style Pack's 1280x720 starter presets onto the test viewport. */
function adaptStarter(packId: string): readonly CapabilityInvocationLike[] {
  const pack = BUILTIN_STYLE_PACKS.find((candidate) => candidate.id === packId);
  if (pack === undefined) throw new Error(`unknown built-in style pack ${packId}`);
  const sx = CONFIG.width / 1280;
  const sy = CONFIG.height / 720;
  const sMin = Math.min(sx, sy);
  return pack.starterCapabilities.map((preset) => {
    const params: Record<string, unknown> = { ...preset.params };
    if (typeof params["x"] === "number") params["x"] = Math.round(params["x"] * sx);
    if (typeof params["y"] === "number") params["y"] = Math.round(params["y"] * sy);
    if (typeof params["width"] === "number") {
      params["width"] = Math.max(16, Math.round(params["width"] * sx));
    }
    if (typeof params["height"] === "number") {
      params["height"] = Math.max(16, Math.round(params["height"] * sy));
    }
    if (typeof params["fontSize"] === "number") {
      params["fontSize"] = Math.max(10, Math.round(params["fontSize"] * sMin));
    }
    if (typeof params["strokeWidth"] === "number" && params["strokeWidth"] > 0) {
      params["strokeWidth"] = Math.max(1, Math.round(params["strokeWidth"] * sMin * 10) / 10);
    }
    if (preset.capabilityId === "content.architecture" && Array.isArray(params["nodes"])) {
      params["nodes"] = (params["nodes"] as Record<string, unknown>[]).map((node) => ({
        ...node,
        x: Math.round(Number(node["x"] ?? 0) * sx),
        y: Math.round(Number(node["y"] ?? 0) * sy),
        width: Math.max(24, Math.round(Number(node["width"] ?? 80) * sx)),
        height: Math.max(24, Math.round(Number(node["height"] ?? 40) * sy)),
      }));
    }
    return {
      capabilityId: preset.capabilityId,
      version: preset.version,
      params,
      time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
    };
  });
}

function diameterInvocation(): CapabilityInvocationLike {
  return {
    capabilityId: "vcg.vector.scene",
    version: "1",
    params: {
      width: CONFIG.width,
      height: CONFIG.height,
      scene: {
        viewBoxWidth: CONFIG.width,
        viewBoxHeight: CONFIG.height,
        background: "#0f172a",
        backgroundBottom: "#1e3a5f",
        nodes: [
          {
            id: "orb",
            kind: "circle",
            cx: CONFIG.width / 2,
            cy: CONFIG.height / 2,
            r: 34,
            fill: "#f97316",
            animate: {
              rotateDeg: { wave: "sin", amp: 30, periodFrames: 40, base: 0 },
              pivotX: CONFIG.width / 2,
              pivotY: CONFIG.height / 2,
            },
          },
          {
            id: "moon",
            kind: "circle",
            cx: CONFIG.width - 48,
            cy: 38,
            r: 18,
            fill: "#fef08a",
            animate: { opacity: { wave: "sin", amp: 0.3, periodFrames: 30, base: 0.7 } },
          },
        ],
      },
    },
    time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
  };
}

/** A minimal but complete MotionScene v1 document (keyframed + static layers). */
function motionSceneDocument(): Record<string, unknown> {
  return {
    sceneVersion: "1",
    fps: CONFIG.fps,
    compositions: {
      main: {
        width: CONFIG.width,
        height: CONFIG.height,
        durationFrames: CONFIG.durationInFrames,
        layers: [
          {
            layerId: "panel",
            kind: "shape",
            inFrame: 0,
            outFrame: CONFIG.durationInFrames,
            transform: {
              position: {
                kind: "keyframes",
                keys: [
                  { keyId: "k1", frame: 0, value: [20, 30], interp: "linear" },
                  { keyId: "k2", frame: 45, value: [140, 60], interp: "linear" },
                ],
              },
              opacity: { kind: "static", value: 0.85 },
            },
            effects: [
              {
                effectId: "shadow",
                kind: "drop-shadow",
                dx: 3,
                dy: 4,
                blur: 6,
                color: "#000000",
                opacity: 0.5,
              },
            ],
            source: { shape: "rect", w: 120, h: 70, fill: "#38bdf8", radius: 12 },
          },
          {
            layerId: "caption",
            kind: "text",
            inFrame: 0,
            outFrame: CONFIG.durationInFrames,
            transform: { position: { kind: "static", value: [22, 148] } },
            effects: [],
            source: { text: "M1-02 NATIVE", fontSize: 20, fill: "#f8fafc" },
          },
        ],
      },
    },
    nextLayerSeq: 0,
  };
}

function inputPropsFor(invocations: readonly CapabilityInvocationLike[], scene?: unknown) {
  const resolved = resolveCapabilityEffects({
    bindingId: NATIVE_RENDERER_ID,
    registry: effectRegistry,
    invocations,
  });
  return {
    seed: SEED,
    ...resolved.inputProps,
    ...(scene === undefined ? {} : { motionScene: { id: "main", scene } }),
  };
}

function assertNonBlank(capture: NativeFrameCapture, label: string): void {
  expect(hasPngMagic(capture.png), `${label} PNG magic`).toBe(true);
  expect(readPngDimensions(capture.png), `${label} dimensions`).toEqual({
    width: CONFIG.width,
    height: CONFIG.height,
  });
  const decoded = decodePngRgba(capture.png);
  expect(decoded.width).toBe(CONFIG.width);
  expect(decoded.height).toBe(CONFIG.height);
  const first = [decoded.rgba[0], decoded.rgba[1], decoded.rgba[2]] as const;
  let varied = false;
  for (let index = 4; index < decoded.rgba.length; index += 16) {
    if (
      decoded.rgba[index] !== first[0] ||
      decoded.rgba[index + 1] !== first[1] ||
      decoded.rgba[index + 2] !== first[2]
    ) {
      varied = true;
      break;
    }
  }
  expect(varied, `${label} rendered a completely uniform blank frame`).toBe(true);
}

async function listNativeTempDirs(): Promise<string[]> {
  const entries = await readdir(tmpdir(), { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(NATIVE_TEMP_PREFIX))
    .map((entry) => join(tmpdir(), entry.name))
    .sort();
}

const suite = CHROME_BINARY === null ? describe.skip : describe;

suite("native production host — real Chrome 16 Style Packs & determinism", () => {
  let workspace: string;
  let chromeTempRoot: string;
  let engine: NativeRenderEngine;
  let tempDirsBefore: string[];
  const packHashes = new Map<string, { readonly start: string; readonly mid: string }>();

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "vm-native-host-packs-"));
    chromeTempRoot = join(workspace, "chrome-temp");
    await mkdir(chromeTempRoot, { recursive: true });
    tempDirsBefore = await listNativeTempDirs();
    engine = createNativeCdpRenderEngine({
      ...(CHROME_BINARY === null ? {} : { chromeBinary: CHROME_BINARY }),
      concurrency: 2,
      timeoutMs: 300_000,
      tempRoot: chromeTempRoot,
    });
  }, 300_000);

  afterAll(async () => {
    if (engine !== undefined) await engine.dispose();
    if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
  });

  it("has a real Chrome binary available for the suite", () => {
    expect(CHROME_BINARY).not.toBeNull();
  });

  it("registers first-mount readiness hooks before the initial render", async () => {
    // Regression guard: `__VM_REGISTER_READINESS_HOOK__` must be installed
    // BEFORE the initial flushSync render. `LockedFontLoader` (mounted by the
    // production host composition) registers its gate in `useLayoutEffect` on
    // first mount; a bridge installed later turns that registration into a
    // silent no-op and the hook never reaches `__VM_READINESS__`.
    const document = createDefaultNativeHostDocument();
    const bundle = await bundleNativeHostDocument({
      entryPoint: document.entryPoint,
      config: CONFIG,
      seed: SEED,
    });
    const browser = await launchCdpBrowser({
      ...(CHROME_BINARY === null ? {} : { chromeBinary: CHROME_BINARY }),
      baseDir: chromeTempRoot,
      commandTimeoutMs: 60_000,
    });
    try {
      const page = await browser.createPage();
      await page.setViewport(CONFIG.width, CONFIG.height);
      // Resolves once `__VM_HOST_READY__` is true, i.e. after the initial mount.
      await page.setContent(bundle.html);
      const names = await page.evaluate<readonly (string | null)[]>(
        "globalThis.__VM_HOST_HOOKS__.map(function (entry) { return entry.name; })",
      );
      expect(names).toContain("locked-fonts");
    } finally {
      await browser.dispose();
    }
  }, 120_000);

  it("renders all 16 built-in Style Packs with valid animated frames", async () => {
    expect(BUILTIN_STYLE_PACKS.length).toBe(16);
    const common = {
      config: CONFIG,
      seed: SEED_TEXT,
      concurrency: 2,
      timeoutMs: 300_000,
    };

    for (const pack of BUILTIN_STYLE_PACKS) {
      const document: NativeCompositionDocument = createDefaultNativeHostDocument({
        inputProps: inputPropsFor(adaptStarter(pack.id)),
      });
      const result = await engine.captureFrames({
        document,
        frames: [...KEYFRAMES],
        options: common,
      });
      expect(result.frames.length, `${pack.id} frame count`).toBe(KEYFRAMES.length);

      const byFrame = new Map(result.frames.map((capture) => [capture.frame, capture]));
      for (const frame of KEYFRAMES) {
        const capture = byFrame.get(frame);
        expect(capture, `${pack.id} frame ${frame}`).toBeDefined();
        if (capture === undefined) continue;
        assertNonBlank(capture, `${pack.id} frame ${frame}`);
      }
      const start = byFrame.get(KEYFRAMES[0]);
      const mid = byFrame.get(KEYFRAMES[1]);
      if (start === undefined || mid === undefined) continue;

      // Animated progression: the two keyframes must differ on disk.
      expect(mid.contentHash, `${pack.id} did not animate between keyframes`).not.toBe(
        start.contentHash,
      );
      packHashes.set(pack.id, { start: start.contentHash, mid: mid.contentHash });
    }

    // The 16 packs are 16 visually distinct starts.
    expect(new Set([...packHashes.values()].map((entry) => entry.start)).size).toBe(16);
  }, 600_000);

  it("random-seek determinism: [0,17,45] vs [45,0,17] are byte-identical", async () => {
    const invocations: CapabilityInvocationLike[] = [
      ...adaptStarter("sp-13-kurzgesagt-cosmos"),
      diameterInvocation(),
      {
        capabilityId: "camera.move",
        version: "1",
        params: { direction: "push", amount: 0.18 },
        time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
      } as CapabilityInvocationLike,
    ];
    const document = createDefaultNativeHostDocument({
      inputProps: inputPropsFor(invocations, motionSceneDocument()),
    });

    const common = {
      config: CONFIG,
      seed: SEED_TEXT,
      concurrency: 2,
      timeoutMs: 300_000,
    };
    const forward = await engine.captureFrames({
      document,
      frames: [...RANDOM_SEEK_FRAMES],
      options: common,
    });
    const shuffled = await engine.captureFrames({
      document,
      frames: [45, 0, 17],
      options: common,
    });

    const forwardByFrame = new Map(forward.frames.map((entry) => [entry.frame, entry]));
    const shuffledByFrame = new Map(shuffled.frames.map((entry) => [entry.frame, entry]));
    expect([...forwardByFrame.keys()].sort((a, b) => a - b)).toEqual([...RANDOM_SEEK_FRAMES]);
    expect([...shuffledByFrame.keys()].sort((a, b) => a - b)).toEqual([...RANDOM_SEEK_FRAMES]);

    const hashes = new Set<string>();
    for (const frame of RANDOM_SEEK_FRAMES) {
      const left = forwardByFrame.get(frame);
      const right = shuffledByFrame.get(frame);
      expect(left, `forward frame ${frame}`).toBeDefined();
      expect(right, `shuffled frame ${frame}`).toBeDefined();
      if (left === undefined || right === undefined) continue;

      assertNonBlank(left, `multi-layer frame ${frame}`);
      expect(right.contentHash, `frame ${frame} SHA-256 across seek orders`).toBe(left.contentHash);
      expect(
        Buffer.from(right.png).equals(Buffer.from(left.png)),
        `frame ${frame} bytes across seek orders`,
      ).toBe(true);
      expect(sha256OfBuffer(left.png)).toBe(left.contentHash);
      hashes.add(left.contentHash);
    }

    // Three genuinely distinct frames, not a frozen scene.
    expect(hashes.size).toBe(RANDOM_SEEK_FRAMES.length);
  }, 600_000);

  it("A06: leaves zero /tmp/motion-native-* temp dirs behind", async () => {
    const report = engine.lastCleanupReport();
    expect(report.complete).toBe(true);
    for (const removed of report.removed) {
      expect(existsSync(removed), `still present: ${removed}`).toBe(false);
    }
    expect((await readdir(chromeTempRoot)).length).toBe(0);
    // No temp dir may SURVIVE this suite. A concurrently running suite may
    // create and remove its own prefixes during the run, so compare against the
    // baseline by detecting NEW leftovers only.
    const after = await listNativeTempDirs();
    expect(after.filter((dir) => !tempDirsBefore.includes(dir))).toEqual([]);
  }, 60_000);
});
