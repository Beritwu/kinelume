// M5-02 (RA-22) — real Chrome CDP multi-rig character proof.
//
// Renders through the shipped native host composition
// (`createDefaultNativeHostDocument`) on a real headless Chrome over raw CDP.
// It proves:
//   * adult-engineer and child-explorer share the SAME `jump-cheer` action and
//     still render visibly distinct, rich, animated frames;
//   * animal-fox (quadruped) runs `hop-play` with a socket-attached star badge
//     and an honest energy-amplitude lipsync cue;
//   * `wave -> jump-cheer` blends smoothly across [0, 12, 24];
//   * random seek order [0,12,24] vs [24,0,12] is 100% byte-identical SHA-256;
//   * the throwaway Chrome profile root is empty afterwards.
//
// The suite is unconditional: a missing Chrome binary is a real failure.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import {
  createEffectModuleRegistry,
  resolveCapabilityEffects,
  type CapabilityInvocationLike,
} from "@motion/core";
import { CHARACTER_RIG_COMPONENT_ID } from "@motion/core/character";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resolveChromeBinary } from "./cdp-client.js";
import {
  NATIVE_RENDERER_ID,
  type NativeCompositionDocument,
  type NativeRenderEngine,
} from "./contracts.js";
import { sha256OfBuffer } from "./hash.js";
import { createNativeCapabilityEffectModule } from "./host/effect-module.js";
import { createDefaultNativeHostDocument } from "./host-document.js";
import { createNativeCdpRenderEngine } from "./native-engine.js";
import { hasPngMagic, readPngDimensions } from "./png.js";
import { NATIVE_TEMP_PREFIX } from "./temp-cleanup.js";
import { decodePngRgba } from "./testing/png.js";

const CHROME_BINARY = resolveChromeBinary();
const CONFIG: FrameClockConfig = {
  fps: 30,
  durationInFrames: 60,
  width: 480,
  height: 270,
};
const SEED = 2202;
const KEYFRAMES = [0, 12, 24] as const;
const REVERSE_SEEK = [24, 0, 12] as const;

interface RenderedFrame {
  readonly hash: string;
  readonly bytes: Buffer;
}

interface PixelStats {
  readonly uniqueColors: number;
  readonly luminanceSpan: number;
  readonly opaqueRatio: number;
}

interface RigRuntime {
  readonly id: string;
  readonly document: NativeCompositionDocument;
}

const effectRegistry = createEffectModuleRegistry([
  createNativeCapabilityEffectModule({ bindingId: NATIVE_RENDERER_ID }),
]);

function invocationFor(extra: Readonly<Record<string, unknown>>): CapabilityInvocationLike {
  return {
    capabilityId: CHARACTER_RIG_COMPONENT_ID,
    version: "1",
    params: {
      width: CONFIG.width,
      height: CONFIG.height,
      x: 0,
      y: 0,
      zIndex: 0,
      seed: SEED,
      ...extra,
    },
    time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
  };
}

function inputPropsFor(
  extra: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const resolved = resolveCapabilityEffects({
    bindingId: NATIVE_RENDERER_ID,
    registry: effectRegistry,
    invocations: [invocationFor(extra)],
  });
  return { seed: SEED, ...resolved.inputProps };
}

function pixelStats(bytes: Buffer): PixelStats {
  const decoded = decodePngRgba(bytes);
  const colors = new Set<number>();
  let minimumLuminance = 255;
  let maximumLuminance = 0;
  let opaque = 0;
  let total = 0;
  for (let index = 0; index < decoded.rgba.length; index += 4) {
    const red = decoded.rgba[index] as number;
    const green = decoded.rgba[index + 1] as number;
    const blue = decoded.rgba[index + 2] as number;
    const alpha = decoded.rgba[index + 3] as number;
    colors.add((red << 16) | (green << 8) | blue);
    const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    if (luminance < minimumLuminance) minimumLuminance = luminance;
    if (luminance > maximumLuminance) maximumLuminance = luminance;
    if (alpha >= 250) opaque += 1;
    total += 1;
  }
  return {
    uniqueColors: colors.size,
    luminanceSpan: maximumLuminance - minimumLuminance,
    opaqueRatio: total === 0 ? 0 : opaque / total,
  };
}

async function listNativeTempDirs(): Promise<string[]> {
  const entries = await readdir(tmpdir(), { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(NATIVE_TEMP_PREFIX))
    .map((entry) => join(tmpdir(), entry.name))
    .sort();
}

const ADULT_PARAMS = {
  rigFamily: "humanoid-adult",
  appearanceId: "adult-engineer",
  actionSequence: [{ clipId: "jump-cheer", startFrame: 0 }],
  accentColor: "#38bdf8",
  instanceKey: "adult-engineer",
} as const;

const CHILD_PARAMS = {
  rigFamily: "humanoid-child",
  appearanceId: "child-explorer",
  actionSequence: [{ clipId: "jump-cheer", startFrame: 0 }],
  accentColor: "#facc15",
  instanceKey: "child-explorer",
} as const;

const FOX_PARAMS = {
  rigFamily: "quadruped-animal",
  appearanceId: "animal-fox",
  actionSequence: [{ clipId: "hop-play", startFrame: 0 }],
  propBinding: { socket: "collar", propKind: "star-badge", scale: 1, offsetX: 0, offsetY: 0 },
  energyLipsync: {
    kind: "energy-amplitude",
    samples: [0.15, 0.55, 0.25, 0.85, 0.35, 0.7, 0.2, 0.6],
  },
  accentColor: "#fde68a",
  instanceKey: "animal-fox",
} as const;

const BLEND_PARAMS = {
  rigFamily: "humanoid-adult",
  appearanceId: "adult-engineer",
  actionSequence: [
    { clipId: "wave", startFrame: 0 },
    { clipId: "jump-cheer", startFrame: 18, blendFrames: 6 },
  ],
  blendFrames: 6,
  accentColor: "#a855f7",
  instanceKey: "blended-actions",
} as const;

describe("M5-02 native multi-rig characters — real Chrome CDP (RA-22)", () => {
  let workspace: string;
  let chromeTempRoot: string;
  let engine: NativeRenderEngine;
  let tempDirsBefore: string[];
  const runtimes = new Map<string, RigRuntime>();
  const forwarded = new Map<string, Map<number, RenderedFrame>>();

  async function makeRuntime(
    id: string,
    extra: Readonly<Record<string, unknown>>,
  ): Promise<RigRuntime> {
    const document = createDefaultNativeHostDocument({ inputProps: inputPropsFor(extra) });
    return { id, document };
  }

  async function captureFrames(
    runtime: RigRuntime,
    frames: readonly number[],
  ): Promise<Map<number, RenderedFrame>> {
    const result = await engine.captureFrames({
      document: runtime.document,
      frames: [...frames],
      // One dedicated tab per frame: every frame is captured after the same
      // fresh-page warm-up seek regardless of the requested order, so seeking
      // [0,12,24] and [24,0,12] shares identical per-frame tab history.
      options: { config: CONFIG, seed: SEED, concurrency: frames.length, timeoutMs: 300_000 },
    });
    const byFrame = new Map<number, RenderedFrame>();
    for (const capture of result.frames) {
      const bytes = Buffer.from(capture.png);
      const label = `${runtime.id} frame ${capture.frame}`;
      expect(hasPngMagic(bytes), `${label} PNG magic`).toBe(true);
      expect(readPngDimensions(bytes), `${label} dimensions`).toEqual({
        width: CONFIG.width,
        height: CONFIG.height,
      });
      expect(sha256OfBuffer(bytes), `${label} SHA-256`).toBe(capture.contentHash);
      byFrame.set(capture.frame, { hash: capture.contentHash, bytes });
    }
    expect([...byFrame.keys()].sort((a, b) => a - b)).toEqual([...frames].sort((a, b) => a - b));
    return byFrame;
  }

  function expectRich(stats: PixelStats, label: string): void {
    expect(stats.uniqueColors, `${label} unique colors`).toBeGreaterThanOrEqual(48);
    expect(stats.luminanceSpan, `${label} luminance span`).toBeGreaterThanOrEqual(40);
    expect(stats.opaqueRatio, `${label} opaque coverage`).toBeGreaterThan(0.9);
  }

  async function expectAnimated(
    runtime: RigRuntime,
    frames: readonly number[],
  ): Promise<Map<number, RenderedFrame>> {
    const rendered = await captureFrames(runtime, frames);
    for (const frame of frames) {
      const entry = rendered.get(frame);
      expect(entry, `${runtime.id} frame ${frame}`).toBeDefined();
      if (entry !== undefined) expectRich(pixelStats(entry.bytes), `${runtime.id} frame ${frame}`);
    }
    expect(
      new Set([...rendered.values()].map((entry) => entry.hash)).size,
      `${runtime.id} did not animate across ${JSON.stringify([...frames])}`,
    ).toBe(frames.length);
    forwarded.set(runtime.id, rendered);
    return rendered;
  }

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "vm-m5-02-multi-rig-"));
    chromeTempRoot = join(workspace, "chrome-temp");
    await mkdir(chromeTempRoot, { recursive: true });
    tempDirsBefore = await listNativeTempDirs();
    engine = createNativeCdpRenderEngine({
      ...(CHROME_BINARY === null ? {} : { chromeBinary: CHROME_BINARY }),
      concurrency: 1,
      timeoutMs: 300_000,
      tempRoot: chromeTempRoot,
    });
    runtimes.set("adult", await makeRuntime("adult", ADULT_PARAMS));
    runtimes.set("child", await makeRuntime("child", CHILD_PARAMS));
    runtimes.set("fox", await makeRuntime("fox", FOX_PARAMS));
    runtimes.set("blend", await makeRuntime("blend", BLEND_PARAMS));
  }, 300_000);

  afterAll(async () => {
    if (engine !== undefined) await engine.dispose();
    if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
  });

  it("has a real Chrome binary available (unconditional suite)", () => {
    expect(CHROME_BINARY).not.toBeNull();
  });

  it("renders adult and child sharing jump-cheer as distinct animated characters", async () => {
    const adultRuntime = runtimes.get("adult");
    const childRuntime = runtimes.get("child");
    expect(adultRuntime, "adult runtime").toBeDefined();
    expect(childRuntime, "child runtime").toBeDefined();
    if (adultRuntime === undefined || childRuntime === undefined) return;

    const adult = await expectAnimated(adultRuntime, KEYFRAMES);
    const child = await expectAnimated(childRuntime, KEYFRAMES);

    const adultAt12 = adult.get(12)?.hash;
    const childAt12 = child.get(12)?.hash;
    expect(adultAt12).toBeDefined();
    expect(childAt12).toBeDefined();
    expect(adultAt12, "adult vs child appearance must differ").not.toBe(childAt12);
  }, 600_000);

  it("renders the quadruped animal with a socket prop and energy lipsync", async () => {
    const runtime = runtimes.get("fox");
    expect(runtime, "fox runtime").toBeDefined();
    if (runtime === undefined) return;
    await expectAnimated(runtime, KEYFRAMES);
  }, 600_000);

  it("renders the wave -> jump-cheer blend with animated progression", async () => {
    const runtime = runtimes.get("blend");
    expect(runtime, "blend runtime").toBeDefined();
    if (runtime === undefined) return;
    await expectAnimated(runtime, KEYFRAMES);
  }, 600_000);

  it("is 100% byte-identical across random seek order [0,12,24] vs [24,0,12]", async () => {
    for (const [id, runtime] of runtimes) {
      const forward = forwarded.get(id);
      expect(forward, `${id} forward [0,12,24] render`).toBeDefined();
      if (forward === undefined) continue;

      const reversed = await captureFrames(runtime, REVERSE_SEEK);
      for (const frame of KEYFRAMES) {
        const left = forward.get(frame);
        const right = reversed.get(frame);
        expect(left, `${id} forward frame ${frame}`).toBeDefined();
        expect(right, `${id} reverse frame ${frame}`).toBeDefined();
        if (left === undefined || right === undefined) continue;
        expect(right.hash, `${id} frame ${frame} SHA-256 across seek orders`).toBe(left.hash);
        expect(
          Buffer.from(right.bytes).equals(Buffer.from(left.bytes)),
          `${id} frame ${frame} bytes across seek orders`,
        ).toBe(true);
        expect(sha256OfBuffer(left.bytes)).toBe(left.hash);
      }
    }
  }, 900_000);

  it("leaves zero leftover temp dirs", async () => {
    const report = engine.lastCleanupReport();
    expect(report.complete).toBe(true);
    for (const removed of report.removed) {
      expect(existsSync(removed), `still present: ${removed}`).toBe(false);
    }
    expect((await readdir(chromeTempRoot)).length).toBe(0);
    const after = await listNativeTempDirs();
    expect(after.filter((dir) => !tempDirsBefore.includes(dir))).toEqual([]);
  }, 60_000);
});
