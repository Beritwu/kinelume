// M8-01 — REAL 4-Film End-to-End Acceptance Suite.
//
// This suite is unconditional: a missing Chrome or Blender binary is a loud
// failure, never a silent skip. It exercises the shipped runtime end to end:
//
//   * real Chrome 147 through `@motion/renderer-native` (raw CDP),
//   * real Blender 4.2.9 LTS through `@motion/renderer-blender`,
//   * `@motion/core` shorthand-dsl / text-layout / word-timing / selector /
//     director-skills / style-algorithms / character / cross-shot-recipe /
//     library, and
//   * `@motion/export-ffmpeg` bgm-ducking.
//
// Every pixel comes from a parameterized asset/algorithm. There is ZERO
// hand-written drawing code in this file: the test composes typed pure-data
// invocations and asks the real renderers for PNGs.
//
// When `M8_EVIDENCE_OUT` is set, the exact PNG SHA-256 hashes captured by this
// run are written there for `scripts/run-m8-evidence.mjs` to archive.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  encodeAndVerifyMp4,
  resolveFfmpegBinary,
  resolveFfprobeBinary,
  type Mp4FfprobeSummary,
} from "../../apps/render-api/src/video-export.js";
import type { NormalizedRenderAudioConfig } from "../../apps/render-api/src/contracts.js";

import {
  createEffectModuleRegistry,
  resolveCapabilityEffects,
} from "../../packages/core/src/capability-effect/index.js";
import { CHARACTER_RIG_COMPONENT_ID } from "../../packages/core/src/character/index.js";
import {
  DIRECTOR_SKILLS,
  buildDirectorPromptContext,
  getDirectorSkill,
} from "../../packages/core/src/director-skills/index.js";
import {
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  isLibraryPayloadV2,
  materializeCrossShotRecipe,
  validateCrossShotRecipe,
  verifyLibraryProof,
  type CrossShotRecipeContent,
  type LibraryItemPin,
  type LibraryPayloadV2,
} from "../../packages/core/src/library/index.js";
import {
  createLocalHeuristicSelectorPort,
  selectAssetWithPort,
  type SelectorCandidate,
  type SelectorQuery,
} from "../../packages/core/src/selector/index.js";
import {
  expandShotMacro,
  type ExpandedShotMacro,
  type ShotMacro,
} from "../../packages/core/src/shorthand-dsl/index.js";
import {
  getArtStyleVariant,
  type ArtStyleVariant,
} from "../../packages/core/src/style-algorithms/index.js";
import {
  ASPECT_DIMENSIONS,
  KINSOKU_LINE_START_FORBIDDEN,
  autoFitTextSlot,
  wrapTextLines,
} from "../../packages/core/src/text-layout/index.js";
import { buildWordTimingTrack, resolveWordCueFrame } from "../../packages/core/src/tts/index.js";
import { buildBgmAutoDuckingFilter } from "../../packages/export-ffmpeg/src/index.js";
import {
  materializeBlenderStageRequest,
  createBlenderRendererAdapter,
  blenderStillFileName,
  createBlenderRenderEngine,
  hasPngMagic as blenderHasPngMagic,
  readPngIhdr,
  resolveBlenderBinary,
  BLENDER_TEMP_PREFIX,
  sha256OfBuffer as blenderSha256OfBuffer,
  type BlenderSceneDocumentInput,
} from "../../packages/renderer-blender/src/index.js";
import { resolveChromeBinary } from "../../packages/renderer-native/src/cdp-client.js";
import { NATIVE_RENDERER_ID } from "../../packages/renderer-native/src/contracts.js";
import { createNativeCapabilityEffectModule } from "../../packages/renderer-native/src/host/effect-module.js";
import { createDefaultNativeHostDocument } from "../../packages/renderer-native/src/host-document.js";
import {
  createNativeRendererAdapter,
  nativeStillOutputPath,
} from "../../packages/renderer-native/src/native-adapter.js";
import { createNativeCdpRenderEngine } from "../../packages/renderer-native/src/native-engine.js";
import { hasPngMagic, readPngDimensions } from "../../packages/renderer-native/src/png.js";
import { NATIVE_TEMP_PREFIX } from "../../packages/renderer-native/src/temp-cleanup.js";
import { decodePngRgba } from "../../packages/renderer-native/src/testing/png.js";

const CHROME_BINARY = resolveChromeBinary();
const BLENDER_BINARY = resolveBlenderBinary();
const SEED = 8101;
const TIMEOUT_MS = 300_000;

const WEB_CONFIG = { fps: 30, durationInFrames: 36, width: 160, height: 90 } as const;
const VERTICAL_CONFIG = { fps: 30, durationInFrames: 36, width: 90, height: 160 } as const;
const TECH_CONFIG = { fps: 30, durationInFrames: 60, width: 240, height: 136 } as const;
const STORY_CONFIG = { fps: 30, durationInFrames: 36, width: 160, height: 90 } as const;
const CONTINUOUS_CONFIG = { fps: 30, durationInFrames: 24, width: 160, height: 90 } as const;

/** Every delivered film is encoded at this frame rate (multi-frame, never a still). */
const FILM_ENCODE_FPS = 12;

/** Optional persistent evidence root (`scripts/run-m8-evidence.mjs` sets it). */
const M8_FILMS_OUT = process.env["M8_FILMS_OUT"] ?? null;

const FFMPEG_BINARY = resolveFfmpegBinary();
const FFPROBE_BINARY = resolveFfprobeBinary();

interface Invocation {
  readonly capabilityId: string;
  readonly version: string;
  readonly instanceId?: string;
  readonly seed?: number;
  readonly params: Record<string, unknown>;
  readonly time: { readonly atFrame: number; readonly durationInFrames: number };
}

interface RenderedPng {
  readonly hash: string;
  readonly bytes: Buffer;
  readonly width: number;
  readonly height: number;
}

interface FrameEvidence {
  readonly frame: number;
  readonly width: number;
  readonly height: number;
  readonly sha256: string;
  readonly colorType?: number;
  readonly uniqueColors: number;
  readonly luminanceSpan: number;
  readonly renderer?: string;
}

interface FilmEvidence {
  readonly id: string;
  readonly genre: string;
  readonly renderers: string[];
  readonly frames: FrameEvidence[];
}

interface ReuseEvidence {
  readonly promotedPin: LibraryItemPin;
  readonly confidence: number;
  readonly proofStatus: string;
  readonly sourceFrameHash: string;
  readonly projectBFrameHash: string;
  readonly byteIdentical: boolean;
}

interface FilmVideoFrameEvidence {
  readonly index: number;
  readonly renderer: "native-chrome-cdp" | "blender-cycles";
  readonly sha256: string;
  readonly uniqueColors: number;
  readonly luminanceSpan: number;
}

interface FilmVideoEvidence {
  readonly id: string;
  readonly genre: string;
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly frameCount: number;
  readonly durationSec: number;
  readonly mp4Sha256: string;
  readonly mp4Bytes: number;
  readonly ffprobe: Mp4FfprobeSummary;
  readonly decodeVerified: true;
  readonly audio: {
    readonly narration: boolean;
    readonly bgm: boolean;
    readonly autoDucked: boolean;
    readonly codec: string | null;
  };
  readonly renderers: string[];
  readonly frames: FilmVideoFrameEvidence[];
  readonly contactSheetSha256: string;
  readonly keyframeStartSha256: string;
  readonly keyframeEndSha256: string;
  readonly casRef: string | null;
  readonly manifestSha256: string;
  readonly manifestBytes: number;
  readonly evidenceDirectory: string | null;
}

const films: FilmEvidence[] = [];
const filmVideos: FilmVideoEvidence[] = [];
const videoCas = new Map<string, Buffer>();
const renderedBytes = new Map<string, Buffer>();
let reuseEvidence: ReuseEvidence | null = null;

/** One frame of a delivered film: a real native or Blender still. */
interface FilmSequenceFrameSpec {
  readonly renderer: "native" | "blender";
  readonly sourceFrame: number;
  readonly invocations?: readonly Invocation[];
  readonly document?: BlenderSceneDocumentInput;
}

interface ProduceFilmOptions {
  readonly id: string;
  readonly genre: string;
  readonly title: string;
  /** Render clock for source frames (its duration must cover every sourceFrame). */
  readonly renderConfig: RenderConfig;
  /** Encoded playback rate; defaults to {@link FILM_ENCODE_FPS}. */
  readonly encodeFps?: number;
  readonly frames: readonly FilmSequenceFrameSpec[];
  readonly shots: readonly Record<string, unknown>[];
  readonly audio: boolean;
}

function recordFilm(id: string, genre: string, renderer: string, frame: FrameEvidence): void {
  let film = films.find((entry) => entry.id === id);
  if (film === undefined) {
    film = { id, genre, renderers: [], frames: [] };
    films.push(film);
  }
  if (!film.renderers.includes(renderer)) film.renderers.push(renderer);
  film.frames.push({ ...frame, renderer });
}

function binaryVersion(binary: string, args: readonly string[]): string {
  const result = spawnSync(binary, [...args], { encoding: "utf8", timeout: 20_000 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return output.length === 0 ? "unknown" : (output.split(/\r?\n/)[0] ?? "unknown").trim();
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256Ref(bytes: Uint8Array): string {
  return `sha256:${sha256Hex(bytes)}`;
}

/** `encodeAndVerifyMp4`'s default image2 pattern, zero-padded from 0. */
function sequenceFrameFileName(index: number): string {
  return `frame-${String(index).padStart(6, "0")}.png`;
}

/** Deterministic 16-bit PCM mono WAV used as synthesized narration or BGM. */
async function writeToneWav(
  path: string,
  seconds: number,
  frequency: number,
  amplitude: number,
  sampleRate = 48_000,
): Promise<void> {
  const sampleCount = Math.max(1, Math.round(seconds * sampleRate));
  const data = Buffer.alloc(sampleCount * 2);
  const fadeSamples = Math.max(1, Math.round(sampleRate * 0.02));
  for (let index = 0; index < sampleCount; index += 1) {
    const time = index / sampleRate;
    const fade = Math.min(1, index / fadeSamples, (sampleCount - index) / fadeSamples);
    const tone = Math.sin(2 * Math.PI * frequency * time);
    const harmonic = 0.35 * Math.sin(2 * Math.PI * frequency * 2.01 * time);
    const sample = Math.max(-1, Math.min(1, amplitude * fade * (tone + harmonic)));
    data.writeInt16LE(Math.round(sample * 32_767), index * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  await writeFile(path, Buffer.concat([header, data]));
}

/** Run the resolved FFmpeg for visual evidence, failing on any stderr byte. */
function runFfmpeg(args: readonly string[], label: string): void {
  if (FFMPEG_BINARY === null) {
    throw new Error(`${label}: no ffmpeg binary is available`);
  }
  const result = spawnSync(FFMPEG_BINARY, ["-hide_banner", "-v", "error", "-y", ...args], {
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error !== undefined && result.error !== null) {
    throw new Error(`${label}: ${String(result.error.message ?? result.error)}`);
  }
  if (result.status !== 0) {
    throw new Error(`${label} failed (exit ${String(result.status)}): ${result.stderr}`);
  }
  if ((result.stderr ?? "").trim().length > 0) {
    throw new Error(`${label} emitted errors: ${result.stderr}`);
  }
}

function pixelStats(bytes: Buffer): {
  readonly uniqueColors: number;
  readonly luminanceSpan: number;
  readonly minAlpha: number;
} {
  const decoded = decodePngRgba(bytes);
  const colors = new Set<number>();
  let minimumLuminance = 255;
  let maximumLuminance = 0;
  let minAlpha = 255;
  for (let index = 0; index < decoded.rgba.length; index += 4) {
    const red = decoded.rgba[index] as number;
    const green = decoded.rgba[index + 1] as number;
    const blue = decoded.rgba[index + 2] as number;
    const alpha = decoded.rgba[index + 3] as number;
    colors.add((red << 16) | (green << 8) | blue);
    const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    if (luminance < minimumLuminance) minimumLuminance = luminance;
    if (luminance > maximumLuminance) maximumLuminance = luminance;
    if (alpha < minAlpha) minAlpha = alpha;
  }
  return {
    uniqueColors: colors.size,
    luminanceSpan: maximumLuminance - minimumLuminance,
    minAlpha,
  };
}

function variantOrThrow(id: string): ArtStyleVariant {
  const variant = getArtStyleVariant(id);
  if (variant === null || variant === undefined) {
    throw new Error(`art style variant ${id} is not registered`);
  }
  return variant;
}

function artInvocation(
  variantId: string,
  width: number,
  height: number,
  zIndex: number,
  atFrame = 0,
  durationInFrames: number = WEB_CONFIG.durationInFrames,
): Invocation {
  const variant = variantOrThrow(variantId);
  return {
    capabilityId: variant.algorithmId,
    version: "1",
    instanceId: `art-${variant.id}`,
    seed: SEED,
    params: {
      width,
      height,
      x: 0,
      y: 0,
      zIndex,
      ...variant.data,
    },
    time: { atFrame, durationInFrames },
  };
}

function characterInvocation(
  instanceId: string,
  extra: Readonly<Record<string, unknown>>,
  width: number,
  height: number,
  zIndex: number,
  atFrame = 0,
  durationInFrames: number = WEB_CONFIG.durationInFrames,
): Invocation {
  return {
    capabilityId: CHARACTER_RIG_COMPONENT_ID,
    version: "1",
    instanceId,
    seed: SEED,
    params: { width, height, x: 0, y: 0, zIndex, seed: SEED, ...extra },
    time: { atFrame, durationInFrames },
  };
}

/**
 * Expanded macro layer -> the typed invocation the native host mounts.
 *
 * The expander emits canonical boxes in the aspect's design space (1920x1080 /
 * 1080x1920). This helper proportionally maps that canonical layout onto the
 * small preview viewport requested by the acceptance run; it never invents a
 * box or draws anything itself.
 */
function invocationFromExpandedLayer(
  layer: ExpandedShotMacro["layers"][number],
  expanded: ExpandedShotMacro,
  config: RenderConfig,
): Invocation {
  if (layer.use.kind !== "capability") {
    throw new Error(`macro layer ${layer.id} resolved to a library item; expected a capability`);
  }
  const design = ASPECT_DIMENSIONS[expanded.aspect];
  const scaleX = config.width / design.width;
  const scaleY = config.height / design.height;
  return {
    capabilityId: layer.use.capabilityId,
    version: "1",
    instanceId: layer.id,
    seed: SEED,
    params: {
      ...layer.slots,
      width: Math.max(1, Math.round(layer.box.width * scaleX)),
      height: Math.max(1, Math.round(layer.box.height * scaleY)),
      x: Math.round(layer.box.x * scaleX),
      y: Math.round(layer.box.y * scaleY),
      zIndex: 0,
    },
    time: {
      atFrame: layer.startFrame,
      durationInFrames: Math.max(1, layer.endFrame - layer.startFrame),
    },
  };
}

function macroInvocations(expanded: ExpandedShotMacro, config: RenderConfig): Invocation[] {
  return expanded.layers.map((layer, index) => {
    const invocation = invocationFromExpandedLayer(layer, expanded, config);
    return {
      ...invocation,
      params: { ...invocation.params, zIndex: index },
    };
  });
}

const effectRegistry = createEffectModuleRegistry([
  createNativeCapabilityEffectModule({ bindingId: NATIVE_RENDERER_ID }),
]);

function inputPropsFor(invocations: readonly Invocation[]): Readonly<Record<string, unknown>> {
  const resolved = resolveCapabilityEffects({
    bindingId: NATIVE_RENDERER_ID,
    registry: effectRegistry,
    invocations: [...invocations],
  });
  return { seed: SEED, ...resolved.inputProps };
}

/** Config shape accepted by the renderers (structurally the frame clock). */
type RenderConfig = {
  readonly fps: number;
  readonly durationInFrames: number;
  readonly width: number;
  readonly height: number;
};

describe("M8-01 four-film real render acceptance (Chrome 147 + Blender 4.2.9 LTS)", () => {
  let workspace: string;
  let chromeTempRoot: string;
  let nativeEngine: ReturnType<typeof createNativeCdpRenderEngine>;
  let blenderEngine: ReturnType<typeof createBlenderRenderEngine>;
  let tempDirsBefore: string[];
  let evidenceWritten = false;

  async function listTempDirs(): Promise<string[]> {
    const entries = await readdir(tmpdir(), { withFileTypes: true });
    return entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          (entry.name.startsWith(NATIVE_TEMP_PREFIX) || entry.name.startsWith(BLENDER_TEMP_PREFIX)),
      )
      .map((entry) => join(tmpdir(), entry.name))
      .sort();
  }

  async function renderNative(
    label: string,
    invocations: readonly Invocation[],
    config: RenderConfig,
    frame: number,
  ): Promise<RenderedPng> {
    const outputRoot = join(workspace, "native", label);
    await mkdir(outputRoot, { recursive: true });
    const document = createDefaultNativeHostDocument({ inputProps: inputPropsFor(invocations) });
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document,
      engine: nativeEngine,
      concurrency: 1,
      timeoutMs: TIMEOUT_MS,
    });
    const output = await adapter.renderStill(frame, { config, seed: SEED });
    const path = nativeStillOutputPath(outputRoot, frame);
    const bytes = await readFile(path);
    expect(hasPngMagic(bytes), `${label} frame ${frame} PNG magic`).toBe(true);
    expect(readPngDimensions(bytes), `${label} frame ${frame} dimensions`).toEqual({
      width: config.width,
      height: config.height,
    });
    expect(blenderSha256OfBuffer(bytes), `${label} frame ${frame} SHA-256`).toBe(
      output.contentHash,
    );
    renderedBytes.set(output.contentHash, bytes);
    return { hash: output.contentHash, bytes, width: config.width, height: config.height };
  }

  async function renderBlender(
    label: string,
    documentInput: BlenderSceneDocumentInput,
    config: RenderConfig,
    frame: number,
  ): Promise<RenderedPng & { readonly colorType: number }> {
    const outputRoot = join(workspace, "blender", label);
    await mkdir(outputRoot, { recursive: true });
    const adapter = createBlenderRendererAdapter({
      outputRoot,
      document: documentInput,
      engine: blenderEngine,
      timeoutMs: TIMEOUT_MS,
    });
    const output = await adapter.renderStill(frame, { config, seed: SEED });
    const path = join(outputRoot, blenderStillFileName(frame));
    expect(existsSync(path), `${label} frame ${frame} file exists`).toBe(true);
    const bytes = await readFile(path);
    expect(blenderHasPngMagic(bytes), `${label} frame ${frame} PNG magic`).toBe(true);
    const ihdr = readPngIhdr(bytes);
    expect(ihdr.width).toBe(config.width);
    expect(ihdr.height).toBe(config.height);
    expect(blenderSha256OfBuffer(bytes)).toBe(output.contentHash);
    renderedBytes.set(output.contentHash, bytes);
    return {
      hash: output.contentHash,
      bytes,
      width: config.width,
      height: config.height,
      colorType: ihdr.colorType,
    };
  }

  function expectRich(png: RenderedPng, label: string, minColors = 16): FrameEvidence {
    const stats = pixelStats(png.bytes);
    expect(stats.uniqueColors, `${label} unique colors`).toBeGreaterThanOrEqual(minColors);
    expect(stats.luminanceSpan, `${label} luminance span`).toBeGreaterThan(8);
    return {
      frame: 0,
      width: png.width,
      height: png.height,
      sha256: png.hash,
      uniqueColors: stats.uniqueColors,
      luminanceSpan: Number(stats.luminanceSpan.toFixed(2)),
    };
  }

  /**
   * Render a real multi-frame film, encode it to a complete MP4, prove it with
   * FFmpeg `-xerror` + `ffprobe`, archive it into CAS, and persist the visual
   * evidence bundle (contact sheet, keyframes, timeline, ffprobe, manifest).
   *
   * This is the CLOSURE-S3 delivery path: every film is a decodable MP4, never a
   * single still.
   */
  async function produceFilm(options: ProduceFilmOptions): Promise<FilmVideoEvidence> {
    const encodeFps = options.encodeFps ?? FILM_ENCODE_FPS;
    const frameCount = options.frames.length;
    expect(frameCount, `${options.id} must be a real multi-frame film`).toBeGreaterThanOrEqual(6);
    expect(frameCount, `${options.id} frame budget`).toBeLessThanOrEqual(12);

    const seqDir = join(workspace, "sequences", options.id);
    await mkdir(seqDir, { recursive: true });

    const renderedFrames: Array<{
      readonly index: number;
      readonly renderer: "native-chrome-cdp" | "blender-cycles";
      readonly sha256: string;
      readonly uniqueColors: number;
      readonly luminanceSpan: number;
      readonly bytes: Buffer;
    }> = [];
    const renderers = new Set<string>();

    for (const [index, spec] of options.frames.entries()) {
      let png: RenderedPng;
      if (spec.renderer === "native") {
        if (spec.invocations === undefined) {
          throw new Error(`${options.id} frame ${index} is missing native invocations`);
        }
        png = await renderNative(
          `${options.id}-seq-${index}`,
          spec.invocations,
          options.renderConfig,
          spec.sourceFrame,
        );
        renderers.add("native-chrome-cdp");
      } else {
        if (spec.document === undefined) {
          throw new Error(`${options.id} frame ${index} is missing a Blender document`);
        }
        png = await renderBlender(
          `${options.id}-seq-${index}`,
          spec.document,
          options.renderConfig,
          spec.sourceFrame,
        );
        renderers.add("blender-cycles");
      }
      const renderer = spec.renderer === "native" ? "native-chrome-cdp" : "blender-cycles";
      await writeFile(join(seqDir, sequenceFrameFileName(index)), png.bytes);
      const stats = pixelStats(png.bytes);
      expect(
        stats.uniqueColors,
        `${options.id} frame ${index} unique colors`,
      ).toBeGreaterThanOrEqual(4);
      renderedFrames.push({
        index,
        renderer,
        sha256: png.hash,
        uniqueColors: stats.uniqueColors,
        luminanceSpan: Number(stats.luminanceSpan.toFixed(2)),
        bytes: png.bytes,
      });
      recordFilm(options.id, options.genre, renderer, {
        frame: index,
        width: png.width,
        height: png.height,
        sha256: png.hash,
        uniqueColors: stats.uniqueColors,
        luminanceSpan: Number(stats.luminanceSpan.toFixed(2)),
      });
    }
    expect(
      new Set(renderedFrames.map((entry) => entry.sha256)).size,
      `${options.id} must produce distinct animated frames`,
    ).toBeGreaterThanOrEqual(2);

    const durationSec = frameCount / encodeFps;

    // Synthesized narration + BGM. When both exist the encoder must apply the
    // ONE shared ducking implementation (`buildBgmAutoDuckingFilter`).
    const audioDir = join(workspace, "audio", options.id);
    await mkdir(audioDir, { recursive: true });
    let audio: NormalizedRenderAudioConfig | null = null;
    if (options.audio) {
      const narrationPath = join(audioDir, "narration.wav");
      const bgmPath = join(audioDir, "bgm.wav");
      await writeToneWav(narrationPath, durationSec, 440, 0.5);
      await writeToneWav(bgmPath, durationSec, 220, 0.28);
      const releaseFrames = Math.max(1, Math.round(encodeFps * 0.2));
      const ducking = buildBgmAutoDuckingFilter(
        [{ startMs: 0, endMs: Math.round(durationSec * 750) }],
        { duckDb: -12, releaseFrames, fps: encodeFps },
      );
      expect(ducking.filter.startsWith("volume=volume=")).toBe(true);
      expect(ducking.keyframes.some((keyframe) => keyframe.phase === "duck")).toBe(true);
      audio = {
        narrationPath,
        bgmPath,
        speechWindows: [{ startSec: 0, endSec: durationSec * 0.75 }],
        duckDb: -12,
        releaseFrames,
        subtitleText: null,
      };
    }

    const encodeDir = join(workspace, "encode", options.id);
    await mkdir(encodeDir, { recursive: true });
    const verification = await encodeAndVerifyMp4({
      frameDir: seqDir,
      fps: encodeFps,
      width: options.renderConfig.width,
      height: options.renderConfig.height,
      expectedFrameCount: frameCount,
      tempDir: encodeDir,
      audio,
      ...(FFMPEG_BINARY === null ? {} : { ffmpegBinary: FFMPEG_BINARY }),
      ...(FFPROBE_BINARY === null ? {} : { ffprobeBinary: FFPROBE_BINARY }),
      timeoutMs: TIMEOUT_MS,
    });

    expect(verification.decodeVerified).toBe(true);
    expect(verification.ffprobe.width).toBe(options.renderConfig.width);
    expect(verification.ffprobe.height).toBe(options.renderConfig.height);
    expect(verification.ffprobe.frameCount).toBe(frameCount);
    expect(verification.ffprobe.durationSec).toBeGreaterThan(0);
    expect(verification.ffprobe.videoCodec).toBe("h264");
    if (options.audio) {
      expect(verification.ffprobe.hasAudio).toBe(true);
      expect(verification.ffprobe.audioCodec).toBe("aac");
    } else {
      expect(verification.ffprobe.hasAudio).toBe(false);
    }

    const mp4Bytes = await readFile(verification.mp4Path);
    expect(sha256Ref(mp4Bytes)).toBe(verification.sha256);
    expect(mp4Bytes.byteLength).toBe(verification.bytes);
    videoCas.set(verification.sha256, mp4Bytes);

    // Persist (or stage) the complete evidence bundle.
    const filmDir =
      M8_FILMS_OUT === null
        ? join(workspace, "evidence", options.id)
        : join(M8_FILMS_OUT, options.id);
    await mkdir(filmDir, { recursive: true });
    const outputPath = join(filmDir, "output.mp4");
    await writeFile(outputPath, mp4Bytes);
    expect(sha256Ref(await readFile(outputPath))).toBe(verification.sha256);

    const keyframeStartBytes = renderedFrames[0]?.bytes as Buffer;
    const keyframeEndBytes = renderedFrames[renderedFrames.length - 1]?.bytes as Buffer;
    const keyframeStartPath = join(filmDir, "keyframe-start.png");
    const keyframeEndPath = join(filmDir, "keyframe-end.png");
    await writeFile(keyframeStartPath, keyframeStartBytes);
    await writeFile(keyframeEndPath, keyframeEndBytes);

    const contactSheetPath = join(filmDir, "contact-sheet.png");
    const columns = frameCount <= 4 ? 2 : 4;
    const rows = Math.ceil(frameCount / columns);
    runFfmpeg(
      [
        "-i",
        verification.mp4Path,
        "-vf",
        `tile=${columns}x${rows}`,
        "-frames:v",
        "1",
        contactSheetPath,
      ],
      `${options.id} contact sheet`,
    );
    const contactSheetBytes = await readFile(contactSheetPath);
    expect(hasPngMagic(contactSheetBytes), `${options.id} contact sheet PNG magic`).toBe(true);
    expect(readPngDimensions(contactSheetBytes), `${options.id} contact sheet dimensions`).toEqual({
      width: columns * options.renderConfig.width,
      height: rows * options.renderConfig.height,
    });

    // CAS archival (content-addressed by the verified MP4 SHA-256).
    let casRef: string | null = null;
    if (M8_FILMS_OUT !== null) {
      const evidenceRoot = dirname(M8_FILMS_OUT);
      const casDir = join(evidenceRoot, "cas", "sha256");
      await mkdir(casDir, { recursive: true });
      const hex = verification.sha256.slice("sha256:".length);
      casRef = `sha256:${hex}`;
      const casPath = join(casDir, `${hex}.mp4`);
      await writeFile(casPath, mp4Bytes);
      expect(sha256Ref(await readFile(casPath)), `${options.id} CAS sha256`).toBe(casRef);
    }

    const ffprobeRecord = {
      ...verification.ffprobe,
      expected: {
        width: options.renderConfig.width,
        height: options.renderConfig.height,
        frameCount,
        fps: encodeFps,
        durationSec,
      },
      decodeVerified: true,
      command: "ffmpeg -v error -xerror -i output.mp4 -f null -",
    };
    await writeFile(
      join(filmDir, "ffprobe.json"),
      `${JSON.stringify(ffprobeRecord, null, 2)}\n`,
      "utf8",
    );

    const timeline = {
      schemaVersion: 1,
      filmId: options.id,
      title: options.title,
      fps: encodeFps,
      frameCount,
      durationSec,
      width: options.renderConfig.width,
      height: options.renderConfig.height,
      shots: options.shots,
      frames: renderedFrames.map((entry) => ({
        index: entry.index,
        renderer: entry.renderer,
        sha256: entry.sha256,
      })),
    };
    await writeFile(
      join(filmDir, "timeline.json"),
      `${JSON.stringify(timeline, null, 2)}\n`,
      "utf8",
    );

    const renderLog = {
      schemaVersion: 1,
      nodeId: "CLOSURE-S3",
      filmId: options.id,
      generatedAt: new Date().toISOString(),
      seed: SEED,
      renderConfig: options.renderConfig,
      encodeFps,
      renderers: [...renderers],
      chrome:
        CHROME_BINARY === null
          ? null
          : { binary: CHROME_BINARY, version: binaryVersion(CHROME_BINARY, ["--version"]) },
      blender:
        BLENDER_BINARY === null
          ? null
          : { binary: BLENDER_BINARY, version: binaryVersion(BLENDER_BINARY, ["--version"]) },
      frames: renderedFrames.map((entry) => ({
        index: entry.index,
        renderer: entry.renderer,
        sha256: entry.sha256,
        uniqueColors: entry.uniqueColors,
        luminanceSpan: entry.luminanceSpan,
      })),
      encode: {
        width: verification.ffprobe.width,
        height: verification.ffprobe.height,
        frameCount: verification.ffprobe.frameCount,
        durationSec: verification.ffprobe.durationSec,
        videoCodec: verification.ffprobe.videoCodec,
        audioCodec: verification.ffprobe.audioCodec,
        mp4Sha256: verification.sha256,
        mp4Bytes: verification.bytes,
      },
    };
    await writeFile(
      join(filmDir, "render-log.json"),
      `${JSON.stringify(renderLog, null, 2)}\n`,
      "utf8",
    );

    const manifest = {
      schemaVersion: 1,
      nodeId: "CLOSURE-S3",
      filmId: options.id,
      genre: options.genre,
      title: options.title,
      clock: {
        fps: encodeFps,
        frameCount,
        durationSec,
        width: options.renderConfig.width,
        height: options.renderConfig.height,
      },
      renderers: [...renderers],
      shots: options.shots,
      video: {
        sha256: verification.sha256,
        bytes: verification.bytes,
        codec: "h264",
        pixFmt: "yuv420p",
        faststart: true,
        decodeVerified: true,
        ffprobe: verification.ffprobe,
      },
      audio: options.audio
        ? {
            narration: true,
            bgm: true,
            autoDucked: true,
            codec: verification.ffprobe.audioCodec,
            speechWindows: audio?.speechWindows ?? [],
            duckDb: audio?.duckDb ?? null,
            releaseFrames: audio?.releaseFrames ?? null,
          }
        : { narration: false, bgm: false, autoDucked: false, codec: null },
      frames: renderedFrames.map((entry) => ({
        index: entry.index,
        renderer: entry.renderer,
        sha256: entry.sha256,
      })),
      cas: casRef === null ? null : { mp4: casRef },
      evidence: {
        output: "output.mp4",
        contactSheet: "contact-sheet.png",
        keyframeStart: "keyframe-start.png",
        keyframeEnd: "keyframe-end.png",
        ffprobe: "ffprobe.json",
        timeline: "timeline.json",
        renderLog: "render-log.json",
      },
    };
    const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
    await writeFile(join(filmDir, "manifest.json"), manifestText, "utf8");
    const manifestSha256 = sha256Ref(Buffer.from(manifestText, "utf8"));
    if (M8_FILMS_OUT !== null) {
      const casDir = join(dirname(M8_FILMS_OUT), "cas", "sha256");
      const manifestHex = manifestSha256.slice("sha256:".length);
      const casManifestPath = join(casDir, `${manifestHex}.json`);
      await writeFile(casManifestPath, manifestText, "utf8");
      expect(sha256Ref(await readFile(casManifestPath))).toBe(manifestSha256);
    }

    const evidence: FilmVideoEvidence = {
      id: options.id,
      genre: options.genre,
      title: options.title,
      width: verification.ffprobe.width,
      height: verification.ffprobe.height,
      fps: encodeFps,
      frameCount: verification.ffprobe.frameCount,
      durationSec: verification.ffprobe.durationSec,
      mp4Sha256: verification.sha256,
      mp4Bytes: verification.bytes,
      ffprobe: verification.ffprobe,
      decodeVerified: true,
      audio: {
        narration: options.audio,
        bgm: options.audio,
        autoDucked: options.audio,
        codec: verification.ffprobe.audioCodec,
      },
      renderers: [...renderers],
      frames: renderedFrames.map((entry) => ({
        index: entry.index,
        renderer: entry.renderer,
        sha256: entry.sha256,
        uniqueColors: entry.uniqueColors,
        luminanceSpan: entry.luminanceSpan,
      })),
      contactSheetSha256: sha256Ref(contactSheetBytes),
      keyframeStartSha256: sha256Ref(keyframeStartBytes),
      keyframeEndSha256: sha256Ref(keyframeEndBytes),
      casRef,
      manifestSha256,
      manifestBytes: Buffer.byteLength(manifestText),
      evidenceDirectory: M8_FILMS_OUT === null ? null : join(M8_FILMS_OUT, options.id),
    };
    filmVideos.push(evidence);
    return evidence;
  }

  beforeAll(async () => {
    expect(FFMPEG_BINARY, "ffmpeg must be resolvable for complete MP4 delivery").not.toBeNull();
    expect(FFPROBE_BINARY, "ffprobe must be resolvable for MP4 verification").not.toBeNull();
    workspace = await mkdtemp(join(tmpdir(), "vm-m8-four-films-"));
    chromeTempRoot = join(workspace, "chrome-temp");
    await mkdir(chromeTempRoot, { recursive: true });
    tempDirsBefore = await listTempDirs();
    nativeEngine = createNativeCdpRenderEngine({
      ...(CHROME_BINARY === null ? {} : { chromeBinary: CHROME_BINARY }),
      concurrency: 1,
      timeoutMs: TIMEOUT_MS,
      tempRoot: chromeTempRoot,
    });
    blenderEngine = createBlenderRenderEngine({
      ...(BLENDER_BINARY === null ? {} : { blenderBinary: BLENDER_BINARY }),
      timeoutMs: TIMEOUT_MS,
    });
  }, TIMEOUT_MS);

  afterAll(async () => {
    if (nativeEngine !== undefined) await nativeEngine.dispose();
    if (blenderEngine !== undefined) await blenderEngine.dispose();

    if (
      !evidenceWritten &&
      process.env["M8_EVIDENCE_OUT"] !== undefined &&
      workspace !== undefined
    ) {
      const manifest = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        seed: SEED,
        chrome: {
          binary: CHROME_BINARY,
          version: CHROME_BINARY === null ? null : binaryVersion(CHROME_BINARY, ["--version"]),
        },
        blender: {
          binary: BLENDER_BINARY,
          version: BLENDER_BINARY === null ? null : binaryVersion(BLENDER_BINARY, ["--version"]),
        },
        films,
        videos: filmVideos,
        reuse: reuseEvidence,
      };
      await writeFile(
        process.env["M8_EVIDENCE_OUT"] as string,
        `${JSON.stringify(manifest, null, 2)}\n`,
      );
      evidenceWritten = true;
    }

    if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
  }, TIMEOUT_MS);

  it("has real Chrome and Blender binaries available (unconditional suite)", () => {
    expect(CHROME_BINARY).not.toBeNull();
    expect(BLENDER_BINARY).not.toBeNull();
    const chromeVersion = binaryVersion(CHROME_BINARY as string, ["--version"]);
    const blenderVersion = binaryVersion(BLENDER_BINARY as string, ["--version"]);
    expect(chromeVersion).toMatch(/Chrome\/|Google Chrome/i);
    expect(blenderVersion).toMatch(/Blender 4\.[2-9]/);
  });

  it(
    "Film 1 software-promo: Blender RGBA frosted glass + shorthand 16:9 & 9:16 + S-04",
    async () => {
      expect(DIRECTOR_SKILLS).toHaveLength(6);
      const s04 = getDirectorSkill("S-04");
      expect(s04.code).toBe("S-04");
      const promptContext = buildDirectorPromptContext("ui-dp");
      expect(promptContext).toContain("S-04");
      expect(promptContext).toContain("S-04-R1");
      expect(promptContext).toContain("0.55");
      expect(promptContext).toContain("Stay inside the ui-dp stage");

      // A real RGBA PNG from Blender 4.2.9 LTS (transparent world background).
      const frosted = materializeBlenderStageRequest("blender.frosted-glass-showcase", {
        title: "MOTION",
        accentColor: "#22d3ee",
        primaryColor: "#2b2f36",
        secondaryColor: "#e8d9c0",
        transparentBackground: true,
        cameraPreset: "hero-dolly-in",
      });
      const frostedDoc = {
        ...frosted,
        renderSettings: { ...frosted.renderSettings, samples: 4, useDenoising: false },
      };
      const blenderA = await renderBlender("film1-frosted-a", frostedDoc, WEB_CONFIG, 0);
      expect(blenderA.colorType).toBe(6); // RGBA
      const blenderStats = pixelStats(blenderA.bytes);
      expect(blenderStats.minAlpha).toBe(0);
      const blenderFrame = expectRich(blenderA, "film1 Blender frosted glass", 100);
      recordFilm("software-promo", "software-promo", "blender-cycles", {
        ...blenderFrame,
        frame: 0,
        colorType: blenderA.colorType,
      });

      // Deterministic Cycles: a second adapter over the same frozen document is
      // byte-identical.
      const blenderB = await renderBlender("film1-frosted-b", frostedDoc, WEB_CONFIG, 0);
      expect(blenderB.hash).toBe(blenderA.hash);

      // Shorthand Macro DSL expanded for BOTH aspects. The proof zone follows the
      // S-04 55% budget (`right-55`), the headline gets the remaining pane.
      const macro: ShotMacro = {
        durationInFrames: WEB_CONFIG.durationInFrames,
        layers: [
          {
            id: "proof-panel",
            use: "vcg.material.glass",
            layout: "right-55",
            slots: { ior: 1.52, roughness: 0.14, dispersion: 0.035 },
          },
          {
            id: "headline",
            use: "vcg.type.kinetic",
            layout: "left-45",
            slots: {
              headline: "Build faster",
              subhead: "Native motion",
              fontSize: 16,
              revealFrames: 8,
              accentColor: "#22d3ee",
            },
          },
        ],
      };

      const wide = expandShotMacro(macro, {
        width: WEB_CONFIG.width,
        height: WEB_CONFIG.height,
        fps: WEB_CONFIG.fps,
      });
      expect(wide.aspect).toBe("16:9");
      expect(wide.layers).toHaveLength(2);
      const wideFrame = await renderNative(
        "film1-wide",
        macroInvocations(wide, WEB_CONFIG),
        WEB_CONFIG,
        12,
      );
      const wideStats = pixelStats(wideFrame.bytes);
      expect(wideStats.uniqueColors).toBeGreaterThanOrEqual(16);
      recordFilm("software-promo", "software-promo", "native-chrome-cdp", {
        ...expectRich(wideFrame, "film1 16:9"),
        frame: 12,
      });

      // Same macro authored for the vertical aspect: the expander resolves a
      // different responsive grid and the native renderer honours the portrait
      // dimensions exactly.
      const tall = expandShotMacro(
        { ...macro, aspect: "9:16" },
        {
          width: VERTICAL_CONFIG.width,
          height: VERTICAL_CONFIG.height,
          fps: VERTICAL_CONFIG.fps,
        },
      );
      expect(tall.aspect).toBe("9:16");
      expect(tall.layers[0]?.box.width).not.toBe(wide.layers[0]?.box.width);
      const tallFrame = await renderNative(
        "film1-tall",
        macroInvocations(tall, VERTICAL_CONFIG),
        VERTICAL_CONFIG,
        12,
      );
      expect(tallFrame.width).toBe(90);
      expect(tallFrame.height).toBe(160);
      recordFilm("software-promo", "software-promo", "native-chrome-cdp", {
        ...expectRich(tallFrame, "film1 9:16"),
        frame: 12,
      });

      // Deterministic SHA-256: re-rendering the same 9:16 still is byte-identical.
      const tallAgain = await renderNative(
        "film1-tall-again",
        macroInvocations(tall, VERTICAL_CONFIG),
        VERTICAL_CONFIG,
        12,
      );
      expect(tallAgain.hash).toBe(tallFrame.hash);

      // --- Complete multi-frame MP4 delivery (CLOSURE-S3 / A14) --------------
      const filmMacro: ShotMacro = { ...macro, durationInFrames: 8 };
      const filmWide = expandShotMacro(filmMacro, {
        width: WEB_CONFIG.width,
        height: WEB_CONFIG.height,
        fps: WEB_CONFIG.fps,
      });
      const filmChrome = macroInvocations(filmWide, WEB_CONFIG);
      const filmConfig = {
        fps: WEB_CONFIG.fps,
        durationInFrames: 8,
        width: WEB_CONFIG.width,
        height: WEB_CONFIG.height,
      } as const;
      const film1 = await produceFilm({
        id: "software-promo",
        genre: "software-promo",
        title: "Frosted-glass software promo",
        renderConfig: filmConfig,
        frames: [
          { renderer: "blender", sourceFrame: 0, document: frostedDoc },
          { renderer: "blender", sourceFrame: 1, document: frostedDoc },
          { renderer: "blender", sourceFrame: 2, document: frostedDoc },
          ...[3, 4, 5, 6, 7].map((sourceFrame) => ({
            renderer: "native" as const,
            sourceFrame,
            invocations: filmChrome,
          })),
        ],
        shots: [
          {
            shotId: "shot-1",
            description:
              "Blender 4.2.9 frosted-glass plate (frames 0-2) + Shorthand Macro DSL (frames 3-7)",
            renderers: ["blender-cycles", "native-chrome-cdp"],
          },
        ],
        audio: true,
      });
      expect(film1.frameCount).toBe(8);
      expect(film1.decodeVerified).toBe(true);
      expect(film1.renderers).toContain("blender-cycles");
      expect(film1.renderers).toContain("native-chrome-cdp");
      expect(film1.audio.autoDucked).toBe(true);
      expect(film1.audio.codec).toBe("aac");

      // A15 — deterministic frame hashes across repeated renders (both engines).
      const blenderRepeat = await renderBlender(
        "film1-seq-repeat-blender",
        frostedDoc,
        filmConfig,
        0,
      );
      expect(blenderRepeat.hash).toBe(film1.frames[0]?.sha256);
      const nativeRepeat = await renderNative("film1-seq-repeat-native", filmChrome, filmConfig, 7);
      expect(nativeRepeat.hash).toBe(film1.frames[7]?.sha256);
    },
    TIMEOUT_MS,
  );

  it(
    "Film 2 tech-tutorial: CJK Kinsoku + auto-fit + @word cue + art-deco + BGM ducking",
    async () => {
      const narration =
        "这是一次真实渲染验收，确保中文标点不会出现在行首。每一帧都由本地引擎生成，";
      const lines = wrapTextLines({
        text: narration,
        locale: "zh",
        maxWidthPx: 200,
        fontPx: 18,
      });
      expect(lines.length).toBeGreaterThan(1);
      for (const line of lines) {
        const first = [...line][0] ?? "";
        expect(
          (KINSOKU_LINE_START_FORBIDDEN as readonly string[]).includes(first),
          `Kinsoku line must not start with ${JSON.stringify(first)}`,
        ).toBe(false);
      }

      const fitted = autoFitTextSlot({
        text: lines.join("\n"),
        maxWidthPx: 210,
        baseFontPx: 18,
        maxLines: 4,
        locale: "zh",
      });
      expect(fitted.ok).toBe(true);
      if (!fitted.ok) throw new Error("auto-fit unexpectedly overflowed");
      expect(fitted.lineCount).toBe(lines.length);
      expect(fitted.fontPx).toBeGreaterThan(0);

      const track = buildWordTimingTrack({
        text: narration,
        locale: "zh",
        fps: TECH_CONFIG.fps,
        totalDurationMs: 1500,
      });
      expect(track.words.length).toBeGreaterThan(5);
      expect(track.source).toBe("estimated-alignment");
      const cueIndex = 5;
      const cue = resolveWordCueFrame(track, `@word:${cueIndex}`, 2);
      expect(cue).toBeGreaterThanOrEqual(0);
      expect(cue).toBeLessThanOrEqual(track.words[cueIndex]?.startFrame ?? 0);

      const variant = variantOrThrow("art-deco.emerald-metropolis");
      const art = artInvocation(
        variant.id,
        TECH_CONFIG.width,
        TECH_CONFIG.height,
        0,
        0,
        TECH_CONFIG.durationInFrames,
      );
      const copy: Invocation = {
        capabilityId: "vcg.type.kinetic",
        version: "1",
        instanceId: "tutorial-copy",
        seed: SEED,
        params: {
          width: TECH_CONFIG.width - 40,
          height: 80,
          x: 20,
          y: 24,
          zIndex: 1,
          headline: fitted.lines.join("\n"),
          fontSize: Math.max(10, Math.round(fitted.fontPx * 0.75)),
          color: "#f8fafc",
          accentColor: "#34d399",
          revealFrames: 6,
        },
        time: { atFrame: cue, durationInFrames: TECH_CONFIG.durationInFrames - cue },
      };

      const first = await renderNative("film2-a", [art, copy], TECH_CONFIG, cue + 8);
      const second = await renderNative("film2-b", [art, copy], TECH_CONFIG, cue + 26);
      expect(first.hash).not.toBe(second.hash);
      recordFilm("tech-tutorial", "tech-tutorial", "native-chrome-cdp", {
        ...expectRich(first, "film2 frame A"),
        frame: cue + 8,
      });
      recordFilm("tech-tutorial", "tech-tutorial", "native-chrome-cdp", {
        ...expectRich(second, "film2 frame B"),
        frame: cue + 26,
      });

      // BGM auto-ducking: -12 dB bed under the real speech window, 15-frame release.
      const speechWindow = {
        startMs: track.words[0]?.startMs ?? 0,
        endMs: track.words.at(-1)?.endMs ?? 1500,
      };
      const ducking = buildBgmAutoDuckingFilter([speechWindow], {
        duckDb: -12,
        releaseFrames: 15,
        attackFrames: 4,
        fps: TECH_CONFIG.fps,
      });
      expect(ducking.filter.startsWith("volume=volume=")).toBe(true);
      expect(ducking.duckDb).toBe(-12);
      expect(ducking.releaseFrames).toBe(15);
      expect(ducking.keyframes.some((keyframe) => keyframe.phase === "duck")).toBe(true);
      // The post-speech release is a linear ramp back to base; the compressed
      // envelope records the base keyframe at the end of the 15-frame release.
      const releaseBase = ducking.keyframes.at(-1);
      expect(releaseBase?.phase).toBe("base");
      expect(releaseBase?.gainDb).toBe(0);
      expect(releaseBase?.timeMs).toBeGreaterThan(speechWindow.endMs);
      expect(ducking.expression).toContain("0.251189");

      // --- Complete multi-frame MP4 delivery (CLOSURE-S3 / A14) --------------
      const film2 = await produceFilm({
        id: "tech-tutorial",
        genre: "tech-tutorial",
        title: "CJK tech tutorial with narration + auto-ducked BGM",
        renderConfig: TECH_CONFIG,
        frames: Array.from({ length: 8 }, (_, index) => ({
          renderer: "native" as const,
          sourceFrame: Math.min(TECH_CONFIG.durationInFrames - 1, cue + index * 3),
          invocations: [art, copy],
        })),
        shots: [
          {
            shotId: "shot-1",
            description:
              "art-deco.emerald-metropolis + CJK Kinsoku/auto-fit kinetic copy + narration/BGM auto-ducking",
            narration,
            wordCount: track.words.length,
            cueFrame: cue,
          },
        ],
        audio: true,
      });
      expect(film2.frameCount).toBe(8);
      expect(film2.decodeVerified).toBe(true);
      expect(film2.audio.autoDucked).toBe(true);
      expect(film2.audio.codec).toBe("aac");
      expect(film2.ffprobe.hasAudio).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "Film 3 childrens-storybook: Blender PBR diorama + child/fox multi-rig + ukiyo-e",
    async () => {
      const diorama = materializeBlenderStageRequest("blender.storybook-miniature-diorama", {
        title: "STORYBOOK",
        primaryColor: "#e8d9c0",
        secondaryColor: "#c98b6b",
        accentColor: "#7fa7a0",
        roughness: 0.9,
        fStop: 1.8,
        cameraPreset: "orbit-reveal",
      });
      const dioramaDoc = {
        ...diorama,
        renderSettings: { ...diorama.renderSettings, samples: 4, useDenoising: false },
      };
      const blender = await renderBlender("film3-diorama", dioramaDoc, STORY_CONFIG, 0);
      expect(blender.colorType).toBe(2); // opaque RGB PBR
      recordFilm("childrens-storybook", "childrens-storybook", "blender-cycles", {
        ...expectRich(blender, "film3 Blender diorama", 100),
        frame: 0,
        colorType: blender.colorType,
      });

      const child = characterInvocation(
        "child-explorer",
        {
          rigFamily: "humanoid-child",
          appearanceId: "child-explorer",
          actionSequence: [{ clipId: "jump-cheer", startFrame: 0 }],
          accentColor: "#facc15",
        },
        STORY_CONFIG.width,
        STORY_CONFIG.height,
        1,
        0,
        STORY_CONFIG.durationInFrames,
      );
      const fox = characterInvocation(
        "animal-fox",
        {
          rigFamily: "quadruped-animal",
          appearanceId: "animal-fox",
          actionSequence: [{ clipId: "hop-play", startFrame: 0 }],
          propBinding: {
            socket: "collar",
            propKind: "star-badge",
            scale: 1,
            offsetX: 0,
            offsetY: 0,
          },
          energyLipsync: {
            kind: "energy-amplitude",
            samples: [0.15, 0.55, 0.25, 0.85, 0.35, 0.7, 0.2, 0.6],
          },
          accentColor: "#fde68a",
        },
        STORY_CONFIG.width,
        STORY_CONFIG.height,
        2,
        0,
        STORY_CONFIG.durationInFrames,
      );
      const ukiyo = artInvocation(
        "ukiyo-e.great-wave",
        STORY_CONFIG.width,
        STORY_CONFIG.height,
        0,
        0,
        STORY_CONFIG.durationInFrames,
      );

      const first = await renderNative("film3-a", [ukiyo, child, fox], STORY_CONFIG, 6);
      const second = await renderNative("film3-b", [ukiyo, child, fox], STORY_CONFIG, 18);
      expect(first.hash).not.toBe(second.hash);
      recordFilm("childrens-storybook", "childrens-storybook", "native-chrome-cdp", {
        ...expectRich(first, "film3 frame A"),
        frame: 6,
      });
      recordFilm("childrens-storybook", "childrens-storybook", "native-chrome-cdp", {
        ...expectRich(second, "film3 frame B"),
        frame: 18,
      });

      // --- Complete multi-frame MP4 delivery (CLOSURE-S3 / A14) --------------
      const film3 = await produceFilm({
        id: "childrens-storybook",
        genre: "childrens-storybook",
        title: "Storybook miniature diorama with child/fox multi-rig",
        renderConfig: STORY_CONFIG,
        frames: [
          { renderer: "blender", sourceFrame: 0, document: dioramaDoc },
          { renderer: "blender", sourceFrame: 1, document: dioramaDoc },
          { renderer: "blender", sourceFrame: 2, document: dioramaDoc },
          ...[3, 4, 5, 6, 7].map((sourceFrame) => ({
            renderer: "native" as const,
            sourceFrame,
            invocations: [ukiyo, child, fox],
          })),
        ],
        shots: [
          {
            shotId: "shot-1",
            description:
              "Blender storybook-miniature-diorama plate (frames 0-2) + ukiyo-e background with animal-fox/child-explorer multi-rig (frames 3-7)",
            renderers: ["blender-cycles", "native-chrome-cdp"],
            rigs: ["child-explorer", "animal-fox"],
          },
        ],
        audio: true,
      });
      expect(film3.frameCount).toBe(8);
      expect(film3.renderers).toContain("blender-cycles");
      expect(film3.renderers).toContain("native-chrome-cdp");
      expect(film3.decodeVerified).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "Film 4 continuous-story: CrossShotRecipe transitionOut + shared actions + cel-anime",
    async () => {
      const recipeContent: CrossShotRecipeContent = {
        recipeId: "m8-continuous-story",
        title: "Two-shot continuous story",
        parameters: [],
        shots: [
          {
            shotId: "shot-a",
            durationFrames: CONTINUOUS_CONFIG.durationInFrames,
            capabilities: [
              CHARACTER_RIG_COMPONENT_ID,
              CHARACTER_RIG_COMPONENT_ID,
              "vcg.art.cel-anime",
            ],
            transitionOut: { toShotId: "shot-b", kind: "crossfade", overlapFrames: 4 },
          },
          {
            shotId: "shot-b",
            durationFrames: CONTINUOUS_CONFIG.durationInFrames,
            capabilities: [
              CHARACTER_RIG_COMPONENT_ID,
              CHARACTER_RIG_COMPONENT_ID,
              "vcg.art.cel-anime",
            ],
          },
        ],
      };
      const validation = validateCrossShotRecipe(recipeContent);
      expect(validation.valid).toBe(true);
      expect(validation.issues).toEqual([]);

      const plan = materializeCrossShotRecipe(recipeContent, {}, { baseGroupId: "m8-continuous" });
      expect(plan.shots).toHaveLength(2);
      expect(plan.totalDurationFrames).toBe(CONTINUOUS_CONFIG.durationInFrames * 2);
      expect(plan.shots[0]?.transitionOut).toEqual({
        toShotId: "shot-b",
        kind: "crossfade",
        overlapFrames: 4,
      });
      expect(plan.shots[1]?.transitionOut).toBeNull();

      const shared = (hair: number, clip: string, instanceId: string, zIndex: number): Invocation =>
        characterInvocation(
          instanceId,
          {
            rigFamily: hair === 0 ? "humanoid-adult" : "humanoid-child",
            appearanceId: hair === 0 ? "adult-engineer" : "child-explorer",
            actionSequence: [{ clipId: clip, startFrame: 0 }],
            accentColor: hair === 0 ? "#38bdf8" : "#facc15",
          },
          CONTINUOUS_CONFIG.width,
          CONTINUOUS_CONFIG.height,
          zIndex,
          0,
          CONTINUOUS_CONFIG.durationInFrames,
        );

      const blended = (
        appearance: string,
        rigFamily: string,
        accent: string,
        zIndex: number,
      ): Invocation =>
        characterInvocation(
          `blend-${appearance}`,
          {
            rigFamily,
            appearanceId: appearance,
            actionSequence: [
              { clipId: "wave", startFrame: 0 },
              { clipId: "jump-cheer", startFrame: 12, blendFrames: 6 },
            ],
            blendFrames: 6,
            accentColor: accent,
          },
          CONTINUOUS_CONFIG.width,
          CONTINUOUS_CONFIG.height,
          zIndex,
          0,
          CONTINUOUS_CONFIG.durationInFrames,
        );

      const mecha = artInvocation(
        "cel-anime.mecha-dawn",
        CONTINUOUS_CONFIG.width,
        CONTINUOUS_CONFIG.height,
        0,
        0,
        CONTINUOUS_CONFIG.durationInFrames,
      );

      const shotA = await renderNative(
        "film4-shot-a",
        [mecha, shared(0, "wave", "adult-wave", 1), shared(1, "wave", "child-wave", 2)],
        CONTINUOUS_CONFIG,
        6,
      );
      const shotB = await renderNative(
        "film4-shot-b",
        [
          mecha,
          blended("adult-engineer", "humanoid-adult", "#38bdf8", 1),
          blended("child-explorer", "humanoid-child", "#facc15", 2),
        ],
        CONTINUOUS_CONFIG,
        12,
      );
      expect(shotA.hash).not.toBe(shotB.hash);
      recordFilm("continuous-story", "continuous-story", "native-chrome-cdp", {
        ...expectRich(shotA, "film4 shot A"),
        frame: 6,
      });
      recordFilm("continuous-story", "continuous-story", "native-chrome-cdp", {
        ...expectRich(shotB, "film4 shot B"),
        frame: 12,
      });

      // --- Complete two-shot multi-frame MP4 delivery (CLOSURE-S3 / A14) -----
      const continuousShotA = [0, 1, 2, 3].map((sourceFrame) => ({
        renderer: "native" as const,
        sourceFrame,
        invocations: [
          mecha,
          shared(0, "wave", "adult-wave", 1),
          shared(1, "wave", "child-wave", 2),
        ],
      }));
      const continuousShotB = [0, 1, 2, 3].map((sourceFrame) => ({
        renderer: "native" as const,
        sourceFrame,
        invocations: [
          mecha,
          blended("adult-engineer", "humanoid-adult", "#38bdf8", 1),
          blended("child-explorer", "humanoid-child", "#facc15", 2),
        ],
      }));
      const film4 = await produceFilm({
        id: "continuous-story",
        genre: "continuous-story",
        title: "Two-shot continuous story with action blend",
        renderConfig: CONTINUOUS_CONFIG,
        frames: [...continuousShotA, ...continuousShotB],
        shots: [
          {
            shotId: "shot-a",
            durationFrames: 4,
            transitionOut: { toShotId: "shot-b", kind: "crossfade", overlapFrames: 4 },
            actions: ["wave"],
          },
          {
            shotId: "shot-b",
            durationFrames: 4,
            actions: ["wave", "jump-cheer"],
            rigs: ["adult-engineer", "child-explorer"],
          },
        ],
        audio: true,
      });
      expect(film4.frameCount).toBe(8);
      expect(film4.decodeVerified).toBe(true);
      expect(film4.ffprobe.durationSec).toBeGreaterThan(0);
    },
    TIMEOUT_MS,
  );

  it(
    "Cross-project reuse (RA-18 / CF-10): promote Film 1 recipe, select in Project B, render the pin",
    async () => {
      // Rebuild Film 1's verified 16:9 recipe from the same expanded macro.
      const macro: ShotMacro = {
        durationInFrames: WEB_CONFIG.durationInFrames,
        layers: [
          {
            id: "proof-panel",
            use: "vcg.material.glass",
            layout: "right-55",
            slots: { ior: 1.52, roughness: 0.14, dispersion: 0.035 },
          },
          {
            id: "headline",
            use: "vcg.type.kinetic",
            layout: "left-45",
            slots: {
              headline: "Build faster",
              subhead: "Native motion",
              fontSize: 16,
              revealFrames: 8,
              accentColor: "#22d3ee",
            },
          },
        ],
      };
      const expanded = expandShotMacro(macro, {
        width: WEB_CONFIG.width,
        height: WEB_CONFIG.height,
        fps: WEB_CONFIG.fps,
      });
      const invocations = macroInvocations(expanded, WEB_CONFIG);
      const sourceFrame = await renderNative("reuse-source", invocations, WEB_CONFIG, 12);
      renderedBytes.set(sourceFrame.hash, sourceFrame.bytes);

      const instances = invocations.map((invocation) => ({
        instanceId: invocation.instanceId as string,
        capabilityId: invocation.capabilityId,
        componentVersion: invocation.version,
        params: invocation.params,
        time: {
          atFrame: invocation.time.atFrame,
          durationInFrames: invocation.time.durationInFrames,
        },
        seed: SEED,
      }));

      const payload: LibraryPayloadV2 = {
        schemaVersion: 2,
        kind: "recipe",
        requires: { adapterId: NATIVE_RENDERER_ID },
        dependencies: [],
        parameters: [],
        content: {
          kind: "recipe",
          instances,
          timeline: { startFrame: 0, durationInFrames: WEB_CONFIG.durationInFrames },
        },
        provenance: {
          sourceUrl: "https://video-master.local/m8/film1-frosted-glass",
          upstreamRef: "m8-film1-verified-recipe",
          license: "CC0-1.0",
          attribution: "Video Master M8 acceptance run",
        },
        declaredScope: { kind: "global" },
        selectionMeta: {
          intentSummary: "software promo frosted glass layered ui with kinetic headline",
          domains: ["software", "promo"],
          supportedAspects: ["16:9"],
          recommendedFrames: [24, 60],
          capacity: { textSlots: 2, maxHeadlineChars: 40, acceptsMediaSlot: false },
          tempo: "snappy",
          negativeUseCases: ["photorealistic live action"],
          originTier: "frontier-distilled",
        },
      };
      const digest = computeLibraryPayloadDigest(payload);
      const pin: LibraryItemPin = {
        id: "m8-film1-frosted-glass-promo",
        version: "1.0.0",
        digest,
      };
      const proof = {
        candidateDigest: digest,
        passed: true,
        checks: [
          "valid-png-magic",
          "exact-requested-dimensions",
          "non-blank-pixel-variance",
          "deterministic-sha256",
        ],
        verifiedAt: new Date().toISOString(),
        evidenceRefs: [sourceFrame.hash],
      };
      const envelope = {
        pin,
        kind: "recipe" as const,
        title: "Film 1 frosted-glass software promo",
        description:
          "Verified 16:9 software-promo recipe: frosted glass proof panel and kinetic headline.",
        tags: ["frosted-glass", "ui", "software-promo"],
        payload,
        proof,
      };

      const libraryRoot = join(workspace, "library");
      const readCasObject = (ref: string): Uint8Array | null => renderedBytes.get(ref) ?? null;
      const libraryA = createLocalAssetLibrary(libraryRoot, { readCasObject });
      const published = libraryA.publishPackage(envelope);
      expect(published.pin).toEqual(pin);
      const proofVerdict = verifyLibraryProof(published, {
        readObject: (ref) => renderedBytes.get(ref) ?? null,
      });
      expect(proofVerdict.verified).toBe(true);
      expect(proofVerdict.status).toBe("verified");

      libraryA.installPackage(
        pin,
        { adapters: [NATIVE_RENDERER_ID], rigFamilies: [] },
        { projectId: "project-a" },
        {
          requireVerifiedProof: true,
          verifyDependencies: true,
          readCasObject: (ref) => renderedBytes.get(ref) ?? null,
        },
      );
      expect(libraryA.listInstallRecords()[0]?.status).toBe("ready");

      // Project B is a FRESH library handle reading the same persisted store.
      const libraryB = createLocalAssetLibrary(libraryRoot, { readCasObject });
      const catalog = libraryB.listCatalog({ viewerScope: { projectId: "project-b" } });
      expect(catalog).toHaveLength(1);
      const discovered = catalog[0];
      if (discovered === undefined)
        throw new Error("Project B failed to discover the promoted pin");
      if (!isLibraryPayloadV2(discovered.payload)) {
        throw new Error("Project B discovered a non-V2 payload");
      }
      const discoveredPayload = discovered.payload;
      const candidate: SelectorCandidate = {
        pin: discovered.pin,
        kind: discovered.kind,
        title: discovered.title,
        description: discovered.description,
        tags: discovered.tags,
        ready: true,
        license: discoveredPayload.provenance.license,
        declaredScope: discoveredPayload.declaredScope,
        ...(discoveredPayload.selectionMeta === undefined
          ? {}
          : { selectionMeta: discoveredPayload.selectionMeta }),
      };
      const query: SelectorQuery = {
        intent: "software promo frosted glass layered ui with kinetic headline",
        aspect: "16:9",
        targetFrames: WEB_CONFIG.durationInFrames,
        requiredTextSlots: 1,
        headlineChars: 20,
        needsMediaSlot: false,
        allowedLicenses: ["CC0-1.0"],
        viewerScope: { projectId: "project-b" },
        domains: ["software", "promo"],
        tags: ["frosted-glass", "ui"],
      };
      const decision = await selectAssetWithPort(
        [candidate],
        query,
        createLocalHeuristicSelectorPort(),
      );
      expect(decision.decision).toBe("selected");
      if (decision.decision !== "selected") throw new Error("expected a selected pin");
      expect(decision.confidence).toBeGreaterThanOrEqual(0.65);
      expect(decision.pin).toEqual(pin);

      // Project B renders using the SELECTED pin's own persisted recipe content.
      const selectedEnvelope = libraryB.getPackage(decision.pin);
      expect(selectedEnvelope).not.toBeNull();
      if (selectedEnvelope === null) throw new Error("selected pin bytes are missing");
      if (!isLibraryPayloadV2(selectedEnvelope.payload)) {
        throw new Error("selected pin payload is not V2");
      }
      const selectedPayload = selectedEnvelope.payload;
      expect(selectedPayload.kind).toBe("recipe");
      const recipe = selectedPayload.content;
      if (recipe.kind !== "recipe") throw new Error("selected pin is not a recipe payload");
      const projectBInvocations: Invocation[] = recipe.instances.map((instance) => ({
        capabilityId: instance.capabilityId,
        version: instance.componentVersion ?? "1",
        instanceId: instance.instanceId,
        seed: instance.seed ?? SEED,
        params: { ...instance.params },
        time: {
          atFrame: instance.time?.atFrame ?? 0,
          durationInFrames: instance.time?.durationInFrames ?? WEB_CONFIG.durationInFrames,
        },
      }));
      const projectBRender = await renderNative(
        "project-b-reuse",
        projectBInvocations,
        WEB_CONFIG,
        12,
      );
      expect(projectBRender.hash).toBe(sourceFrame.hash);
      expect(Buffer.from(projectBRender.bytes).equals(Buffer.from(sourceFrame.bytes))).toBe(true);

      reuseEvidence = {
        promotedPin: pin,
        confidence: decision.confidence,
        proofStatus: proofVerdict.status,
        sourceFrameHash: sourceFrame.hash,
        projectBFrameHash: projectBRender.hash,
        byteIdentical: true,
      };
    },
    TIMEOUT_MS,
  );

  it("leaves zero new Chrome/Blender temp dirs", async () => {
    const nativeReport = nativeEngine.lastCleanupReport();
    expect(nativeReport.complete).toBe(true);
    for (const removed of nativeReport.removed) {
      expect(existsSync(removed), `still present: ${removed}`).toBe(false);
    }
    const blenderReport = blenderEngine.lastCleanupReport();
    expect(blenderReport.complete).toBe(true);
    for (const removed of blenderReport.removed) {
      expect(existsSync(removed), `still present: ${removed}`).toBe(false);
    }
    expect((await readdir(chromeTempRoot)).length).toBe(0);
    const after = await listTempDirs();
    expect(after.filter((dir) => !tempDirsBefore.includes(dir))).toEqual([]);
  }, 60_000);
});
