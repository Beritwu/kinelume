// M3-01 Blender Cycles Renderer — real Blender 4.2.9 LTS integration suite.
//
// This suite launches the local Blender binary in strict headless mode and
// verifies the acceptance criteria that need real Cycles pixels:
//   A04 — all 3 PBR stage presets render valid PNGs at the exact requested
//         dimensions with rich, non-blank pixel variance; the frosted-glass
//         stage renders RGBA (PNG color type 6) when transparentBackground is
//         true,
//   A05 — random-seek determinism: frames 0 and 12 rendered as `[0, 12]` vs
//         `[12, 0]` through real Cycles are byte-identical, while frame 0 and
//         frame 12 differ as the camera moves,
//   A03/A06 — zero leftover `motion-blender-*` temp directories.
//
// The suite always runs: a missing Blender binary fails the first assertion
// loudly instead of silently skipping the real-pixel acceptance criteria.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  checkRendererAdapterConformance,
  type AdapterRenderParams,
} from "@motion/core/renderer-adapter";

import {
  blenderFrameFileName,
  blenderStillFileName,
  createBlenderRendererAdapter,
  normalizeBlenderSceneDocument,
} from "./blender-adapter.js";
import { createBlenderRenderEngine, resolveBlenderBinary } from "./blender-engine.js";
import { evaluateCinematicCamera, type CinematicCameraRigInput } from "./camera-rig.js";
import {
  BLENDER_SCENE_KIND,
  type BlenderSceneDocumentInput,
  type BlenderSceneSlots,
} from "./contracts.js";
import { deriveCyclesSeed, sha256OfBuffer } from "./hash.js";
import { hasPngMagic, readPngIhdr } from "./png.js";
import { BLENDER_TEMP_PREFIX } from "./temp-cleanup.js";

const BLENDER_BINARY = resolveBlenderBinary();

const CONFIG = { fps: 30, durationInFrames: 24, width: 160, height: 90 } as const;
const SEED = "blender-integration-seed";
const TIMEOUT_MS = 180_000;

interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly channels: number;
  readonly data: Buffer;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Minimal deterministic PNG decoder (8-bit RGB/RGBA, all filter types). */
function decodePng(bytes: Buffer): DecodedPng {
  const header = readPngIhdr(bytes);
  const channels = header.colorType === 6 ? 4 : header.colorType === 2 ? 3 : 0;
  if (channels === 0 || header.bitDepth !== 8) {
    throw new Error(`unsupported PNG (bitDepth=${header.bitDepth}, colorType=${header.colorType})`);
  }

  const idat: Buffer[] = [];
  let offset = 8;
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    if (type === "IDAT") idat.push(bytes.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }

  const raw = inflateSync(Buffer.concat(idat));
  const stride = header.width * channels;
  const out = Buffer.alloc(stride * header.height);
  let readOffset = 0;
  let writeOffset = 0;
  for (let y = 0; y < header.height; y += 1) {
    const filter = raw[readOffset] as number;
    readOffset += 1;
    const row = raw.subarray(readOffset, readOffset + stride);
    readOffset += stride;
    const previous = y === 0 ? null : out.subarray(writeOffset - stride, writeOffset);
    for (let x = 0; x < stride; x += 1) {
      const value = row[x] as number;
      const a = x >= channels ? (out[writeOffset + x - channels] as number) : 0;
      const b = previous === null ? 0 : (previous[x] as number);
      const c = previous === null || x < channels ? 0 : (previous[x - channels] as number);
      let reconstructed: number;
      switch (filter) {
        case 0:
          reconstructed = value;
          break;
        case 1:
          reconstructed = value + a;
          break;
        case 2:
          reconstructed = value + b;
          break;
        case 3:
          reconstructed = value + Math.floor((a + b) / 2);
          break;
        case 4:
          reconstructed = value + paeth(a, b, c);
          break;
        default:
          throw new Error(`unsupported PNG filter ${filter}`);
      }
      out[writeOffset + x] = reconstructed & 0xff;
    }
    writeOffset += stride;
  }

  return { width: header.width, height: header.height, channels, data: out };
}

interface PixelStats {
  readonly uniqueColors: number;
  readonly minLuminance: number;
  readonly maxLuminance: number;
  readonly minAlpha: number;
}

function pixelStats(png: DecodedPng): PixelStats {
  const { channels, data, width, height } = png;
  const colors = new Set<number>();
  let minLuminance = 255;
  let maxLuminance = 0;
  let minAlpha = 255;
  for (let index = 0; index < width * height; index += 1) {
    const base = index * channels;
    const red = data[base] as number;
    const green = data[base + 1] as number;
    const blue = data[base + 2] as number;
    const alpha = channels === 4 ? (data[base + 3] as number) : 255;
    const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    minLuminance = Math.min(minLuminance, luminance);
    maxLuminance = Math.max(maxLuminance, luminance);
    minAlpha = Math.min(minAlpha, alpha);
    if (colors.size < 50_000) colors.add((red << 16) | (green << 8) | blue);
  }
  return { uniqueColors: colors.size, minLuminance, maxLuminance, minAlpha };
}

function cameraRig(overrides: Partial<CinematicCameraRigInput> = {}): CinematicCameraRigInput {
  return {
    focalLengthMm: 50,
    sensorWidthMm: 36,
    trajectory: "dolly",
    easing: "ease-in-out",
    startPosition: { x: 6, y: -7, z: 3.2 },
    target: { x: 0, y: 0, z: 1 },
    travelDistance: 2.4,
    orbitDegrees: 45,
    dof: { enabled: false, fStop: 2.8 },
    motionBlur: { enabled: false, shutter: 0.5 },
    ...overrides,
  };
}

function sceneDocument(
  stage: BlenderSceneDocumentInput["stage"],
  slots: BlenderSceneSlots,
  options: {
    readonly camera?: CinematicCameraRigInput;
    readonly samples?: number;
    readonly useDenoising?: boolean;
    readonly transparentBackground?: boolean;
  } = {},
): BlenderSceneDocumentInput {
  return {
    kind: BLENDER_SCENE_KIND,
    stage,
    slots,
    camera: options.camera ?? cameraRig(),
    renderSettings: {
      device: "CPU",
      samples: options.samples ?? 4,
      useDenoising: options.useDenoising ?? false,
      transparentBackground: options.transparentBackground ?? false,
    },
  };
}

async function listBlenderTempDirs(): Promise<string[]> {
  const entries = await readdir(tmpdir(), { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(BLENDER_TEMP_PREFIX))
    .map((entry) => entry.name)
    .sort();
}

describe("real Blender 4.2.9 LTS integration", () => {
  let workspace: string;
  let tempDirsBefore: string[];

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "motion-it-blender-"));
    tempDirsBefore = await listBlenderTempDirs();
  }, 60_000);

  afterAll(async () => {
    if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
  });

  async function adapterFor(label: string, document: BlenderSceneDocumentInput) {
    const outputRoot = join(workspace, label);
    await mkdir(outputRoot, { recursive: true });
    const adapter = createBlenderRendererAdapter({
      outputRoot,
      document,
      timeoutMs: TIMEOUT_MS,
      ...(BLENDER_BINARY === null ? {} : { blenderBinary: BLENDER_BINARY }),
    });
    return { adapter, outputRoot };
  }

  it("has a real Blender binary available for the suite", () => {
    expect(BLENDER_BINARY).not.toBeNull();
    expect((BLENDER_BINARY ?? "").length).toBeGreaterThan(0);
  });

  it("conforms to the unified RendererAdapter contract", async () => {
    const { adapter } = await adapterFor(
      "conformance",
      sceneDocument("frosted-glass-showcase", {}),
    );
    const conformance = checkRendererAdapterConformance(adapter);
    expect(conformance.ok).toBe(true);
    expect(conformance.outputKindEnforced).toBe(true);
    expect(adapter.renderVideo).toBeUndefined();
  });

  it(
    "A04: frosted-glass-showcase renders RGBA (color type 6) with non-blank pixels",
    async () => {
      const document = sceneDocument(
        "frosted-glass-showcase",
        {
          title: "ALPHA",
          accentColor: "#22d3ee",
          colors: ["#2b2f36", "#e8d9c0", "#7fa7a0", "#5b6b8c"],
        },
        { transparentBackground: true },
      );
      const { adapter, outputRoot } = await adapterFor("frosted", document);
      const params: AdapterRenderParams = { config: CONFIG, seed: SEED };

      const output = await adapter.renderStill(0, params);
      expect(output.kind).toBe("still");
      expect(output.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);

      const path = join(outputRoot, blenderStillFileName(0));
      expect(existsSync(path)).toBe(true);
      const bytes = await readFile(path);
      expect(hasPngMagic(bytes)).toBe(true);

      const header = readPngIhdr(bytes);
      expect(header).toEqual({ width: 160, height: 90, bitDepth: 8, colorType: 6 });
      expect(sha256OfBuffer(bytes)).toBe(output.contentHash);

      const stats = pixelStats(decodePng(bytes));
      expect(stats.uniqueColors).toBeGreaterThan(100);
      expect(stats.maxLuminance - stats.minLuminance).toBeGreaterThan(60);
      // The film is transparent, so Alpha must actually vary.
      expect(stats.minAlpha).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "A04: obsidian-metal-data-stage renders a non-blank RGB still",
    async () => {
      const document = sceneDocument("obsidian-metal-data-stage", {
        title: "DATA STAGE",
        accentColor: "#22d3ee",
        values: [0.2, 0.5, 0.9, 0.35],
        lightIntensity: 1.0,
      });
      const { adapter, outputRoot } = await adapterFor("obsidian", document);

      const output = await adapter.renderStill(0, { config: CONFIG, seed: SEED });
      const bytes = await readFile(join(outputRoot, blenderStillFileName(0)));
      expect(readPngIhdr(bytes)).toEqual({ width: 160, height: 90, bitDepth: 8, colorType: 2 });
      expect(sha256OfBuffer(bytes)).toBe(output.contentHash);

      const stats = pixelStats(decodePng(bytes));
      expect(stats.uniqueColors).toBeGreaterThan(100);
      expect(stats.maxLuminance - stats.minLuminance).toBeGreaterThan(60);
    },
    TIMEOUT_MS,
  );

  it(
    "A04: storybook-miniature-diorama renders a non-blank shallow-DoF still",
    async () => {
      const document = sceneDocument(
        "storybook-miniature-diorama",
        {
          title: "STORYBOOK",
          colors: ["#e8d9c0", "#c98b6b", "#7fa7a0", "#5b6b8c"],
          roughness: 0.9,
        },
        {
          camera: cameraRig({
            focalLengthMm: 70,
            trajectory: "orbit",
            orbitDegrees: 35,
            dof: { enabled: true, fStop: 1.8, focusDistance: 7.5 },
          }),
        },
      );
      const { adapter, outputRoot } = await adapterFor("storybook", document);

      const output = await adapter.renderStill(0, { config: CONFIG, seed: SEED });
      const bytes = await readFile(join(outputRoot, blenderStillFileName(0)));
      expect(readPngIhdr(bytes).colorType).toBe(2);
      expect(sha256OfBuffer(bytes)).toBe(output.contentHash);

      const stats = pixelStats(decodePng(bytes));
      expect(stats.uniqueColors).toBeGreaterThan(200);
      expect(stats.maxLuminance - stats.minLuminance).toBeGreaterThan(60);
    },
    TIMEOUT_MS,
  );

  it(
    "A04: renderRange(0, 3) renders an animated camera move with distinct frames",
    async () => {
      const document = sceneDocument("obsidian-metal-data-stage", {
        title: "MOVE",
        accentColor: "#f97316",
        values: [0.15, 0.4, 0.65, 0.9],
      });
      const { adapter, outputRoot } = await adapterFor("range", document);

      const output = await adapter.renderRange(0, 3, { config: CONFIG, seed: SEED });
      expect(output.kind).toBe("frames");
      expect(output.frames.map((entry) => entry.frame)).toEqual([0, 1, 2]);

      const hashes = output.frames.map((entry) => entry.contentHash);
      expect(new Set(hashes).size).toBe(3);

      const framesDir = join(outputRoot, "frames-0-3");
      for (const frame of [0, 1, 2]) {
        const path = join(framesDir, blenderFrameFileName(frame));
        const bytes = await readFile(path);
        expect(readPngIhdr(bytes)).toEqual({ width: 160, height: 90, bitDepth: 8, colorType: 2 });
        expect(sha256OfBuffer(bytes)).toBe(hashes[frame]);
      }
    },
    TIMEOUT_MS,
  );

  it(
    "A05: random-seek determinism — [0,12] vs [12,0] are byte-identical",
    async () => {
      const document = normalizeBlenderSceneDocument(
        sceneDocument("obsidian-metal-data-stage", {
          title: "DETERMINISM",
          accentColor: "#22d3ee",
          values: [0.2, 0.55, 0.85],
        }),
      );
      const engine = createBlenderRenderEngine({
        timeoutMs: TIMEOUT_MS,
        ...(BLENDER_BINARY === null ? {} : { blenderBinary: BLENDER_BINARY }),
      });

      const forwardDir = join(workspace, "determinism-forward");
      const reverseDir = join(workspace, "determinism-reverse");
      await mkdir(forwardDir, { recursive: true });
      await mkdir(reverseDir, { recursive: true });

      const job = (frame: number, dir: string) => ({
        frame,
        seed: deriveCyclesSeed(SEED, frame),
        outputPath: join(dir, `frame-${frame}.png`),
        cameraPose: evaluateCinematicCamera(document.camera, frame, CONFIG.durationInFrames),
      });

      const common = {
        document,
        width: CONFIG.width,
        height: CONFIG.height,
        fps: CONFIG.fps,
        durationInFrames: CONFIG.durationInFrames,
        timeoutMs: TIMEOUT_MS,
      } as const;

      const forward = await engine.renderFrames({
        ...common,
        frames: [job(0, forwardDir), job(12, forwardDir)],
      });
      const reverse = await engine.renderFrames({
        ...common,
        frames: [job(12, reverseDir), job(0, reverseDir)],
      });

      const forwardByFrame = new Map(forward.frames.map((frame) => [frame.frame, frame]));
      const reverseByFrame = new Map(reverse.frames.map((frame) => [frame.frame, frame]));

      for (const frame of [0, 12]) {
        const a = forwardByFrame.get(frame);
        const b = reverseByFrame.get(frame);
        expect(a, `frame ${frame} forward`).toBeDefined();
        expect(b, `frame ${frame} reverse`).toBeDefined();
        expect(a?.contentHash, `frame ${frame} hash`).toBe(b?.contentHash);
        expect(Buffer.from(a?.png ?? []).equals(Buffer.from(b?.png ?? []))).toBe(true);

        const fileA = await readFile(join(forwardDir, `frame-${frame}.png`));
        const fileB = await readFile(join(reverseDir, `frame-${frame}.png`));
        expect(fileA.equals(fileB), `frame ${frame} file bytes`).toBe(true);
      }

      expect(forwardByFrame.get(0)?.contentHash).not.toBe(forwardByFrame.get(12)?.contentHash);
      expect(engine.lastCleanupReport().complete).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "supports the explicit OIDN opt-in without breaking the PNG contract",
    async () => {
      const document = sceneDocument(
        "storybook-miniature-diorama",
        { title: "OIDN", colors: ["#e8d9c0", "#c98b6b", "#7fa7a0", "#5b6b8c"] },
        { useDenoising: true, camera: cameraRig({ trajectory: "static" }) },
      );
      const { adapter, outputRoot } = await adapterFor("oidn", document);

      const output = await adapter.renderStill(0, { config: CONFIG, seed: SEED });
      const bytes = await readFile(join(outputRoot, blenderStillFileName(0)));
      expect(hasPngMagic(bytes)).toBe(true);
      expect(readPngIhdr(bytes)).toEqual({ width: 160, height: 90, bitDepth: 8, colorType: 2 });
      expect(sha256OfBuffer(bytes)).toBe(output.contentHash);
      expect(pixelStats(decodePng(bytes)).uniqueColors).toBeGreaterThan(100);
    },
    TIMEOUT_MS,
  );

  it(
    "A03: cleans the temp job directory when Blender fails",
    async () => {
      const failingBridge = join(workspace, "failing-bridge.py");
      await writeFile(failingBridge, "raise RuntimeError('forced bridge failure')\n", "utf8");
      const engine = createBlenderRenderEngine({
        timeoutMs: 60_000,
        bridgePath: failingBridge,
        ...(BLENDER_BINARY === null ? {} : { blenderBinary: BLENDER_BINARY }),
      });
      const document = normalizeBlenderSceneDocument(
        sceneDocument("obsidian-metal-data-stage", { accentColor: "#22d3ee", values: [0.5] }),
      );
      const outputDir = join(workspace, "failure-out");
      await mkdir(outputDir, { recursive: true });

      await expect(
        engine.renderFrames({
          document,
          width: CONFIG.width,
          height: CONFIG.height,
          fps: CONFIG.fps,
          durationInFrames: CONFIG.durationInFrames,
          timeoutMs: 60_000,
          frames: [
            {
              frame: 0,
              seed: deriveCyclesSeed(SEED, 0),
              outputPath: join(outputDir, "frame-0.png"),
              cameraPose: evaluateCinematicCamera(document.camera, 0, CONFIG.durationInFrames),
            },
          ],
        }),
      ).rejects.toMatchObject({ code: "BLENDER_PROCESS_FAILED" });

      expect(engine.lastCleanupReport().complete).toBe(true);
      expect(await listBlenderTempDirs()).toEqual(tempDirsBefore);
    },
    TIMEOUT_MS,
  );

  it("A03: leaves zero motion-blender-* temp directories behind", async () => {
    expect(await listBlenderTempDirs()).toEqual(tempDirsBefore);
  }, 30_000);
});
