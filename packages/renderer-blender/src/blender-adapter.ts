// M3-01 Blender Cycles Renderer — unified `RendererAdapter` implementation.
//
// Satisfies packages/core/src/renderer-adapter/contract.ts verbatim and is
// wrapped by the mandatory `resolveRendererAdapter` access entry, so
// `checkRendererAdapterConformance(adapter).ok === true` and the N05-03
// selection trust gate accepts it exactly like the other renderers.
//
// Like every non-FFmpeg adapter this one deliberately implements only
// `renderStill` and `renderRange` (`video: false`): native video encoding
// remains the sole FFmpeg call point (ARCHITECTURE.md I-13).

import { mkdir } from "node:fs/promises";
import { join } from "node:path";

import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import {
  FrameClockError,
  isFrameInRange,
  validateFrameClockConfig,
} from "@motion/browser-runtime/frame-clock";
import type {
  AdapterRenderParams,
  ContentHash,
  FrameSequenceEntry,
  FramesAdapterOutput,
  PreviewMode,
  RendererAdapter,
  StillAdapterOutput,
} from "@motion/core/renderer-adapter";
import {
  DEFAULT_PREVIEW_MODE,
  referenceEligibleFor,
  resolveRendererAdapter,
  validatePreviewMode,
} from "@motion/core/renderer-adapter";

import {
  BLENDER_CYCLE_DEVICES,
  BLENDER_DEFAULT_MAX_FRAMES,
  BLENDER_DEFAULT_SAMPLES,
  BLENDER_FRAME_FORMAT,
  BLENDER_RENDERER_ID,
  BLENDER_RENDERER_VERSION,
  BLENDER_SCENE_KIND,
  BLENDER_STAGE_PRESETS,
  type BlenderCycleDevice,
  type BlenderRenderEngine,
  type BlenderRenderSettings,
  type BlenderSceneDocument,
  type BlenderSceneDocumentInput,
  type BlenderSceneSlots,
  type BlenderStagePreset,
} from "./contracts.js";
import {
  evaluateCinematicCamera,
  validateCinematicCameraRig,
  type EvaluatedCameraPose,
} from "./camera-rig.js";
import { BlenderRendererError } from "./errors.js";
import { deriveCyclesSeed } from "./hash.js";
import { createBlenderRenderEngine } from "./blender-engine.js";
import { assertValidScreenImagePath } from "./screen-image.js";
import {
  assertLockedDirectory,
  createLockedOutputDirectory,
  resolveLockedFilePath,
  resolveLockedSubdirectory,
  type LockedOutputDirectory,
} from "./output-path-lock.js";

/** Options for {@link createBlenderRendererAdapter}. */
export interface BlenderRendererAdapterOptions {
  /** Existing directory every produced PNG is locked into (I-7). */
  readonly outputRoot: string;
  /** Constructor-bound scene document (stage, slots, camera, settings). */
  readonly document: BlenderSceneDocumentInput;
  /** Injected engine (test seam); defaults to the production Cycles engine. */
  readonly engine?: BlenderRenderEngine;
  /** Per-call wall-clock budget; defaults to 600 s. */
  readonly timeoutMs?: number;
  /** Ceiling on frames per `renderRange`; defaults to 10 000. */
  readonly maxFrames?: number;
  /** Explicit Blender binary; otherwise resolved from the environment/defaults. */
  readonly blenderBinary?: string;
  /** Parent directory for throwaway job dirs. */
  readonly tempRoot?: string;
  /** Cycles thread count. */
  readonly threads?: number;
  /** CAS/provenance version; defaults to the pinned Blender renderer version. */
  readonly rendererVersion?: string;
  /** Renderer id recorded in every output; defaults to `blender-cycles`. */
  readonly rendererId?: string;
}

/** AI-06 output metadata carried by every Blender adapter output. */
export interface BlenderAdapterOutputMeta {
  readonly rendererId: string;
  readonly rendererVersion: string;
  readonly preview_mode: PreviewMode;
  readonly reference_eligible: boolean;
}

/** Build the AI-06 output metadata for one render call. */
export function blenderAdapterOutputMeta(
  rendererVersion: string,
  previewMode: PreviewMode,
  rendererId: string = BLENDER_RENDERER_ID,
): BlenderAdapterOutputMeta {
  return {
    rendererId,
    rendererVersion,
    preview_mode: previewMode,
    reference_eligible: referenceEligibleFor(previewMode),
  };
}

function invalidInput(message: string): never {
  throw new BlenderRendererError("BLENDER_INVALID_INPUT", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNumberInRange(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    invalidInput(
      `${label} must be a finite number within [${min}, ${max}], received ${String(value)}`,
    );
  }
  return value;
}

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function readColor(value: unknown, label: string): string {
  if (typeof value !== "string" || !HEX_COLOR_PATTERN.test(value)) {
    invalidInput(`${label} must be a #rgb or #rrggbb colour, received ${String(value)}`);
  }
  return value;
}

function normalizeSlots(input: unknown): BlenderSceneSlots {
  if (input === undefined) return {};
  if (!isRecord(input)) invalidInput("slots must be an object");

  const colors =
    input.colors === undefined
      ? undefined
      : (() => {
          if (!Array.isArray(input.colors)) invalidInput("slots.colors must be an array");
          return input.colors.map((color, index) => readColor(color, `slots.colors[${index}]`));
        })();
  const values =
    input.values === undefined
      ? undefined
      : (() => {
          if (!Array.isArray(input.values)) invalidInput("slots.values must be an array");
          return input.values.map((value, index) => {
            if (typeof value !== "number" || !Number.isFinite(value)) {
              invalidInput(`slots.values[${index}] must be a finite number`);
            }
            return value;
          });
        })();
  const accentColor =
    input.accentColor === undefined ? undefined : readColor(input.accentColor, "slots.accentColor");
  if (input.title !== undefined && (typeof input.title !== "string" || input.title.length > 200)) {
    invalidInput("slots.title must be a string of at most 200 characters");
  }
  if (input.screenImagePath !== undefined) {
    if (typeof input.screenImagePath !== "string") {
      invalidInput("slots.screenImagePath must be a string");
    }
    assertValidScreenImagePath(input.screenImagePath);
  }

  return {
    ...(colors === undefined ? {} : { colors }),
    ...(accentColor === undefined ? {} : { accentColor }),
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(values === undefined ? {} : { values }),
    ...(input.screenImagePath === undefined ? {} : { screenImagePath: input.screenImagePath }),
    ...(input.lightIntensity === undefined
      ? {}
      : {
          lightIntensity: readNumberInRange(input.lightIntensity, "slots.lightIntensity", 0, 1_000),
        }),
    ...(input.roughness === undefined
      ? {}
      : { roughness: readNumberInRange(input.roughness, "slots.roughness", 0, 1) }),
    ...(input.metallic === undefined
      ? {}
      : { metallic: readNumberInRange(input.metallic, "slots.metallic", 0, 1) }),
  };
}

function normalizeRenderSettings(input: unknown): BlenderRenderSettings {
  if (input === undefined) {
    return {
      device: "CPU",
      samples: BLENDER_DEFAULT_SAMPLES,
      useDenoising: false,
      transparentBackground: false,
    };
  }
  if (!isRecord(input)) invalidInput("renderSettings must be an object");

  let device: BlenderCycleDevice = "CPU";
  if (input.device !== undefined) {
    if (
      typeof input.device !== "string" ||
      !(BLENDER_CYCLE_DEVICES as readonly string[]).includes(input.device)
    ) {
      invalidInput(
        `renderSettings.device must be one of ${BLENDER_CYCLE_DEVICES.join(", ")}, received ${String(input.device)}`,
      );
    }
    device = input.device as BlenderCycleDevice;
  }

  let samples = BLENDER_DEFAULT_SAMPLES;
  if (input.samples !== undefined) {
    if (
      !Number.isInteger(input.samples) ||
      (input.samples as number) < 1 ||
      (input.samples as number) > 65_536
    ) {
      invalidInput(
        `renderSettings.samples must be an integer within [1, 65536], received ${String(input.samples)}`,
      );
    }
    samples = input.samples as number;
  }

  const useDenoising = input.useDenoising === undefined ? false : input.useDenoising;
  if (typeof useDenoising !== "boolean") {
    invalidInput("renderSettings.useDenoising must be a boolean");
  }
  const transparentBackground =
    input.transparentBackground === undefined ? false : input.transparentBackground;
  if (typeof transparentBackground !== "boolean") {
    invalidInput("renderSettings.transparentBackground must be a boolean");
  }

  return { device, samples, useDenoising, transparentBackground };
}

/**
 * Validate and normalize a Blender scene document.
 *
 * @throws {BlenderRendererError} `BLENDER_INVALID_INPUT` for stage/slot/settings
 *   violations and `BLENDER_INVALID_CAMERA` for an invalid camera rig.
 */
export function normalizeBlenderSceneDocument(input: unknown): BlenderSceneDocument {
  if (!isRecord(input)) invalidInput("scene document must be an object");
  if (input.kind !== undefined && input.kind !== BLENDER_SCENE_KIND) {
    invalidInput(`document kind must be ${JSON.stringify(BLENDER_SCENE_KIND)}`);
  }
  if (
    typeof input.stage !== "string" ||
    !(BLENDER_STAGE_PRESETS as readonly string[]).includes(input.stage)
  ) {
    invalidInput(
      `stage must be one of ${BLENDER_STAGE_PRESETS.join(", ")}, received ${String(input.stage)}`,
    );
  }
  const stage = input.stage as BlenderStagePreset;

  return {
    kind: BLENDER_SCENE_KIND,
    stage,
    slots: normalizeSlots(input.slots),
    camera: validateCinematicCameraRig(input.camera),
    renderSettings: normalizeRenderSettings(input.renderSettings),
  };
}

/** Build the per-frame pose for a document. */
export function evaluateBlenderCameraPose(
  document: BlenderSceneDocument,
  frame: number,
  durationInFrames: number,
): EvaluatedCameraPose {
  return evaluateCinematicCamera(document.camera, frame, durationInFrames);
}

function validateConfig(params: AdapterRenderParams): void {
  try {
    validateFrameClockConfig(params.config);
  } catch (error) {
    if (error instanceof FrameClockError) {
      throw new BlenderRendererError("BLENDER_INVALID_INPUT", error.message, { cause: error });
    }
    throw error;
  }
}

/**
 * Build a `RendererAdapter` backed by headless Blender/Cycles.
 *
 * The returned adapter declares `{ still: true, range: true, video: false }`
 * and implements exactly `renderStill`/`renderRange`.
 */
export function createBlenderRendererAdapter(
  options: BlenderRendererAdapterOptions,
): RendererAdapter {
  const locked: LockedOutputDirectory = createLockedOutputDirectory(options.outputRoot);
  const document = normalizeBlenderSceneDocument(options.document);
  const rendererVersion = options.rendererVersion ?? BLENDER_RENDERER_VERSION;
  const rendererId = options.rendererId ?? BLENDER_RENDERER_ID;
  const maxFrames = options.maxFrames ?? BLENDER_DEFAULT_MAX_FRAMES;
  const engine =
    options.engine ??
    createBlenderRenderEngine({
      ...(options.blenderBinary === undefined ? {} : { blenderBinary: options.blenderBinary }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.tempRoot === undefined ? {} : { tempRoot: options.tempRoot }),
      ...(options.threads === undefined ? {} : { threads: options.threads }),
    });

  const renderRequest = (
    params: AdapterRenderParams,
    frames: readonly {
      readonly frame: number;
      readonly outputPath: string;
      readonly cameraPose: EvaluatedCameraPose;
    }[],
  ) => ({
    document,
    width: params.config.width,
    height: params.config.height,
    fps: params.config.fps,
    durationInFrames: params.config.durationInFrames,
    frames: frames.map((frame) => ({
      frame: frame.frame,
      seed: deriveCyclesSeed(params.seed, frame.frame),
      outputPath: frame.outputPath,
      cameraPose: frame.cameraPose,
    })),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });

  return resolveRendererAdapter({
    rendererId,
    rendererVersion,
    capabilities: { still: true, range: true, video: false },

    async renderStill(frame: number, params: AdapterRenderParams): Promise<StillAdapterOutput> {
      const previewMode = validatePreviewMode(params.preview_mode ?? DEFAULT_PREVIEW_MODE);
      const meta = blenderAdapterOutputMeta(rendererVersion, previewMode, rendererId);
      validateConfig(params);
      if (!isFrameInRange(params.config, frame)) {
        throw new BlenderRendererError(
          "BLENDER_INVALID_INPUT",
          `frame ${frame} is outside [0, ${params.config.durationInFrames})`,
          { frame },
        );
      }

      const cameraPose = evaluateBlenderCameraPose(document, frame, params.config.durationInFrames);
      const outputPath = resolveLockedFilePath(locked, blenderStillFileName(frame));
      const result = await engine.renderFrames(
        renderRequest(params, [{ frame, outputPath, cameraPose }]),
      );
      const rendered = result.frames[0];
      if (rendered === undefined) {
        throw new BlenderRendererError(
          "BLENDER_CAPTURE_FAILED",
          `Blender engine produced no output for frame ${frame}`,
          { frame },
        );
      }

      return {
        kind: "still",
        ...meta,
        diagnostics: rendered.diagnostics,
        frame,
        contentHash: rendered.contentHash,
        format: BLENDER_FRAME_FORMAT,
      };
    },

    async renderRange(
      startFrame: number,
      endFrame: number,
      params: AdapterRenderParams,
    ): Promise<FramesAdapterOutput> {
      const previewMode = validatePreviewMode(params.preview_mode ?? DEFAULT_PREVIEW_MODE);
      const meta = blenderAdapterOutputMeta(rendererVersion, previewMode, rendererId);
      validateConfig(params);
      if (
        !Number.isInteger(startFrame) ||
        !Number.isInteger(endFrame) ||
        startFrame < 0 ||
        endFrame <= startFrame ||
        endFrame > params.config.durationInFrames
      ) {
        throw new BlenderRendererError(
          "BLENDER_INVALID_INPUT",
          `frame range [${startFrame}, ${endFrame}) is not a valid half-open sub-range of [0, ${params.config.durationInFrames})`,
          { frame: startFrame },
        );
      }
      if (endFrame - startFrame > maxFrames) {
        throw new BlenderRendererError(
          "BLENDER_INVALID_INPUT",
          `frame range [${startFrame}, ${endFrame}) has ${endFrame - startFrame} frames, exceeding the ${maxFrames} frame ceiling`,
        );
      }

      const outputDir = resolveLockedSubdirectory(
        locked,
        blenderRangeDirectoryName(startFrame, endFrame),
      );
      await mkdir(outputDir, { recursive: true });
      const canonicalOutputDir = assertLockedDirectory(locked, outputDir);

      const frames = Array.from(
        { length: endFrame - startFrame },
        (_unused, offset) => startFrame + offset,
      );
      const jobs = frames.map((frame) => ({
        frame,
        outputPath: join(canonicalOutputDir, blenderFrameFileName(frame)),
        cameraPose: evaluateBlenderCameraPose(document, frame, params.config.durationInFrames),
      }));

      const result = await engine.renderFrames(renderRequest(params, jobs));
      const byFrame = new Map(result.frames.map((rendered) => [rendered.frame, rendered]));
      const sequence: FrameSequenceEntry[] = frames.map((frame) => {
        const rendered = byFrame.get(frame);
        if (rendered === undefined) {
          throw new BlenderRendererError(
            "BLENDER_CAPTURE_FAILED",
            `Blender engine produced no output for frame ${frame}`,
            { frame },
          );
        }
        return {
          frame,
          contentHash: rendered.contentHash as ContentHash,
          format: BLENDER_FRAME_FORMAT,
          diagnostics: rendered.diagnostics,
        };
      });

      const rangeDiagnostics: readonly DiagnosticEnvelope[] = result.diagnostics;
      return {
        kind: "frames",
        ...meta,
        diagnostics: rangeDiagnostics,
        startFrame,
        endFrame,
        frames: sequence,
      };
    },
  });
}

/** Exposed for tests: the adapter's still file name. */
export function blenderStillFileName(frame: number): string {
  return `still-frame-${frame}.png`;
}

/** Exposed for tests: the adapter's range output directory name. */
export function blenderRangeDirectoryName(startFrame: number, endFrame: number): string {
  return `frames-${startFrame}-${endFrame}`;
}

/** Exposed for tests: the adapter's per-frame file name inside the range directory. */
export function blenderFrameFileName(frame: number): string {
  return `frame-${frame}.png`;
}
