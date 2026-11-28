// M5-01 — real Chrome CDP multi-variant & determinism proof (RA-21).
//
// Renders all SIX built-in art style variants (3 algorithms × 2 pure-data
// variants) through the shipped native host composition
// (`createDefaultNativeHostDocument`) and the unified `createNativeRendererAdapter`
// on a real headless Chrome over raw CDP.
//
// It proves:
//   A02 — each algorithm renders rich procedural art (high unique-color count
//         and luminance span), not flat color-swapped boxes;
//   RA-21 — Variant A !== Variant B for every algorithm, the three algorithms are
//         mutually distinct, frames [0, 18, 36] animate, and random seek order
//         ([0,18,36] vs [36,0,18]) is 100% byte-identical SHA-256;
//   A06-style — the throwaway Chrome profile root is empty afterwards.
//
// The suite is unconditional: a missing Chrome binary is a real failure.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import {
  createEffectModuleRegistry,
  resolveCapabilityEffects,
  type CapabilityInvocationLike,
} from "@motion/core";
import type { AdapterRenderParams } from "@motion/core/renderer-adapter";
import {
  BUILTIN_ART_STYLE_VARIANTS,
  validateArtStyleParams,
  type ArtStyleAlgorithmId,
  type ArtStyleVariant,
} from "@motion/core/style-algorithms";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { NATIVE_RENDERER_ID, type NativeRenderEngine } from "./contracts.js";
import { createNativeCapabilityEffectModule } from "./host/effect-module.js";
import { createDefaultNativeHostDocument } from "./host-document.js";
import { sha256OfBuffer } from "./hash.js";
import { createNativeRendererAdapter, nativeStillOutputPath } from "./native-adapter.js";
import { createNativeCdpRenderEngine } from "./native-engine.js";
import { hasPngMagic, readPngDimensions } from "./png.js";
import { resolveChromeBinary } from "./cdp-client.js";
import { NATIVE_TEMP_PREFIX } from "./temp-cleanup.js";
import { decodePngRgba } from "./testing/png.js";

const CHROME_BINARY = resolveChromeBinary();
const CONFIG: FrameClockConfig = {
  fps: 30,
  durationInFrames: 60,
  width: 480,
  height: 270,
};
const SEED = 1701;
const KEYFRAMES = [0, 18, 36] as const;
const REVERSE_SEEK = [36, 0, 18] as const;

interface RenderedFrame {
  readonly hash: string;
  readonly bytes: Buffer;
}

interface PixelStats {
  readonly uniqueColors: number;
  readonly luminanceSpan: number;
  readonly opaqueRatio: number;
}

interface VariantRuntime {
  readonly variant: ArtStyleVariant;
  readonly adapter: ReturnType<typeof createNativeRendererAdapter>;
  readonly outputRoot: string;
}

const effectRegistry = createEffectModuleRegistry([
  createNativeCapabilityEffectModule({ bindingId: NATIVE_RENDERER_ID }),
]);

/** Invocation params: viewport + the variant's complete pure-data parameters. */
function invocationFor(variant: ArtStyleVariant): CapabilityInvocationLike {
  return {
    capabilityId: variant.algorithmId,
    version: "1",
    params: {
      width: CONFIG.width,
      height: CONFIG.height,
      x: 0,
      y: 0,
      zIndex: 0,
      ...variant.data,
    },
    time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
  };
}

function inputPropsFor(variant: ArtStyleVariant): Readonly<Record<string, unknown>> {
  const resolved = resolveCapabilityEffects({
    bindingId: NATIVE_RENDERER_ID,
    registry: effectRegistry,
    invocations: [invocationFor(variant)],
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

function algorithmOf(variant: ArtStyleVariant): ArtStyleAlgorithmId {
  return variant.algorithmId;
}

describe("M5-01 native art algorithms — real Chrome CDP multi-variant (RA-21)", () => {
  let workspace: string;
  let chromeTempRoot: string;
  let engine: NativeRenderEngine;
  let tempDirsBefore: string[];
  const runtimes = new Map<string, VariantRuntime>();
  const renderedHashes = new Map<string, Map<number, string>>();

  const params: AdapterRenderParams = { config: CONFIG, seed: SEED };

  async function makeRuntime(variant: ArtStyleVariant): Promise<VariantRuntime> {
    const outputRoot = join(workspace, variant.id);
    await mkdir(outputRoot, { recursive: true });
    const document = createDefaultNativeHostDocument({ inputProps: inputPropsFor(variant) });
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document,
      engine,
      concurrency: 2,
      timeoutMs: 300_000,
    });
    return { variant, adapter, outputRoot };
  }

  async function renderFrame(runtime: VariantRuntime, frame: number): Promise<RenderedFrame> {
    const output = await runtime.adapter.renderStill(frame, params);
    const bytes = await readFile(nativeStillOutputPath(runtime.outputRoot, frame));
    const label = `${runtime.variant.id} frame ${frame}`;
    expect(hasPngMagic(bytes), `${label} PNG magic`).toBe(true);
    expect(readPngDimensions(bytes), `${label} dimensions`).toEqual({
      width: CONFIG.width,
      height: CONFIG.height,
    });
    expect(sha256OfBuffer(bytes), `${label} SHA-256`).toBe(output.contentHash);
    return { hash: output.contentHash, bytes };
  }

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "vm-m5-01-style-algorithms-"));
    chromeTempRoot = join(workspace, "chrome-temp");
    await mkdir(chromeTempRoot, { recursive: true });
    tempDirsBefore = await listNativeTempDirs();
    engine = createNativeCdpRenderEngine({
      ...(CHROME_BINARY === null ? {} : { chromeBinary: CHROME_BINARY }),
      concurrency: 2,
      timeoutMs: 300_000,
      tempRoot: chromeTempRoot,
    });
    for (const variant of BUILTIN_ART_STYLE_VARIANTS) {
      runtimes.set(variant.id, await makeRuntime(variant));
    }
  }, 300_000);

  afterAll(async () => {
    if (engine !== undefined) await engine.dispose();
    if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
  });

  it("has a real Chrome binary available (unconditional suite)", () => {
    expect(CHROME_BINARY).not.toBeNull();
  });

  it("renders all 6 variants with rich procedural pixels and animated progression", async () => {
    expect(BUILTIN_ART_STYLE_VARIANTS).toHaveLength(6);

    for (const variant of BUILTIN_ART_STYLE_VARIANTS) {
      expect(
        validateArtStyleParams(variant.algorithmId, variant.data).valid,
        `${variant.id} closed-schema contract`,
      ).toBe(true);

      const runtime = runtimes.get(variant.id);
      expect(runtime, `${variant.id} runtime`).toBeDefined();
      if (runtime === undefined) continue;

      const frameHashes = new Map<number, string>();
      for (const frame of KEYFRAMES) {
        const rendered = await renderFrame(runtime, frame);
        frameHashes.set(frame, rendered.hash);

        const stats = pixelStats(rendered.bytes);
        expect(
          stats.uniqueColors,
          `${variant.id} frame ${frame} unique colors`,
        ).toBeGreaterThanOrEqual(120);
        expect(
          stats.luminanceSpan,
          `${variant.id} frame ${frame} luminance span`,
        ).toBeGreaterThanOrEqual(60);
        expect(stats.opaqueRatio, `${variant.id} frame ${frame} opaque coverage`).toBeGreaterThan(
          0.9,
        );
      }

      // Animated progression: all three keyframes must differ on disk.
      expect(
        new Set(frameHashes.values()).size,
        `${variant.id} did not animate across [0, 18, 36]`,
      ).toBe(KEYFRAMES.length);
      renderedHashes.set(variant.id, frameHashes);
    }
  }, 600_000);

  it("keeps Variant A !== Variant B per algorithm and all 3 algorithms distinct", () => {
    const algorithms = [...new Set(BUILTIN_ART_STYLE_VARIANTS.map(algorithmOf))];
    expect(algorithms).toHaveLength(3);

    const frame = 18;
    for (const algorithmId of algorithms) {
      const variants = BUILTIN_ART_STYLE_VARIANTS.filter(
        (variant) => variant.algorithmId === algorithmId,
      );
      expect(variants, algorithmId).toHaveLength(2);
      const first = variants[0];
      const second = variants[1];
      if (first === undefined || second === undefined) continue;
      const firstHash = renderedHashes.get(first.id)?.get(frame);
      const secondHash = renderedHashes.get(second.id)?.get(frame);
      expect(firstHash, `${first.id} frame ${frame}`).toBeDefined();
      expect(secondHash, `${second.id} frame ${frame}`).toBeDefined();
      expect(firstHash, `${algorithmId} variant pair must differ`).not.toBe(secondHash);
    }

    // One representative variant per algorithm: three mutually distinct frames.
    const representatives = algorithms.map((algorithmId) =>
      renderedHashes
        .get(BUILTIN_ART_STYLE_VARIANTS.find((variant) => variant.algorithmId === algorithmId)!.id)
        ?.get(frame),
    );
    expect(new Set(representatives).size).toBe(3);

    // All six frame-18 hashes are pairwise distinct.
    const allAtFrame = BUILTIN_ART_STYLE_VARIANTS.map((variant) =>
      renderedHashes.get(variant.id)?.get(frame),
    );
    expect(allAtFrame.every((hash) => typeof hash === "string")).toBe(true);
    expect(new Set(allAtFrame).size).toBe(6);
  });

  it("is 100% byte-identical across random seek order [0,18,36] vs [36,0,18]", async () => {
    for (const variant of BUILTIN_ART_STYLE_VARIANTS) {
      const runtime = runtimes.get(variant.id);
      expect(runtime, `${variant.id} runtime`).toBeDefined();
      if (runtime === undefined) continue;

      const forward = new Map<number, RenderedFrame>();
      for (const frame of KEYFRAMES) {
        forward.set(frame, await renderFrame(runtime, frame));
      }
      const reversed = new Map<number, RenderedFrame>();
      for (const frame of REVERSE_SEEK) {
        reversed.set(frame, await renderFrame(runtime, frame));
      }

      for (const frame of KEYFRAMES) {
        const left = forward.get(frame);
        const right = reversed.get(frame);
        expect(left, `${variant.id} forward frame ${frame}`).toBeDefined();
        expect(right, `${variant.id} reverse frame ${frame}`).toBeDefined();
        if (left === undefined || right === undefined) continue;
        expect(right.hash, `${variant.id} frame ${frame} SHA-256 across seek orders`).toBe(
          left.hash,
        );
        expect(
          Buffer.from(right.bytes).equals(Buffer.from(left.bytes)),
          `${variant.id} frame ${frame} bytes across seek orders`,
        ).toBe(true);
        expect(sha256OfBuffer(left.bytes)).toBe(left.hash);
      }

      // The seek order itself never freezes the scene.
      expect(new Set([...forward.values()].map((entry) => entry.hash)).size).toBe(KEYFRAMES.length);
    }
  }, 600_000);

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
