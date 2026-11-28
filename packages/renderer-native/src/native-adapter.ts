// M1-01 Native Chrome CDP Renderer — unified `RendererAdapter` implementation.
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
  DEFAULT_NATIVE_MAX_FRAMES,
  NATIVE_COMPOSITION_KIND,
  NATIVE_FRAME_FORMAT,
  NATIVE_RENDERER_ID,
  NATIVE_RENDERER_VERSION,
  type NativeCompositionDocument,
  type NativeRenderEngine,
  type NativeRenderOptions,
} from "./contracts.js";
import { NativeRendererError } from "./errors.js";
import {
  assertLockedDirectory,
  createLockedOutputDirectory,
  resolveLockedFilePath,
  resolveLockedSubdirectory,
  type LockedOutputDirectory,
} from "./output-path-lock.js";
import { createNativeCdpRenderEngine } from "./native-engine.js";

/** Options for {@link createNativeRendererAdapter}. */
export interface NativeRendererAdapterOptions {
  /** Existing directory every produced PNG is locked into (I-7). */
  readonly outputRoot: string;
  /**
   * Optional constructor-bound scene document (tests/harness). When present
   * every call renders it and `params.document` is ignored; when absent the
   * caller must supply `params.document` on every call.
   */
  readonly document?: NativeCompositionDocument;
  /** Injected engine (test seam); defaults to the production CDP engine. */
  readonly engine?: NativeRenderEngine;
  /** Default worker-tab count; defaults to 2. */
  readonly concurrency?: number;
  /** Per-call wall-clock budget; defaults to 600 s. */
  readonly timeoutMs?: number;
  /** Ceiling on frames per `renderRange`; defaults to 10 000. */
  readonly maxFrames?: number;
  /** Explicit Chrome binary; otherwise resolved from the environment/defaults. */
  readonly chromeBinary?: string;
  /** Parent directory for throwaway Chrome profiles. */
  readonly tempRoot?: string;
  /** CAS/provenance version; defaults to the pinned native renderer version. */
  readonly rendererVersion?: string;
  /**
   * Renderer id recorded in every output. Defaults to the native id. The
   * composition root may select through a frozen Core composition-host id; the
   * ENGINE is still this native Chrome CDP renderer.
   */
  readonly rendererId?: string;
}

/** AI-06 output metadata carried by every native adapter output. */
export interface NativeAdapterOutputMeta {
  readonly rendererId: string;
  readonly rendererVersion: string;
  readonly preview_mode: PreviewMode;
  readonly reference_eligible: boolean;
}

/** Build the AI-06 output metadata for one render call. */
export function nativeAdapterOutputMeta(
  rendererVersion: string,
  previewMode: PreviewMode,
  rendererId: string = NATIVE_RENDERER_ID,
): NativeAdapterOutputMeta {
  return {
    rendererId,
    rendererVersion,
    preview_mode: previewMode,
    reference_eligible: referenceEligibleFor(previewMode),
  };
}

/** Validate the document kind of a Core-provided handle. */
function documentFromHandle(params: AdapterRenderParams): NativeCompositionDocument {
  const handle = params.document;
  if (handle === undefined) {
    throw new NativeRendererError(
      "NATIVE_DOCUMENT_REQUIRED",
      "this native adapter is not constructor-bound, so AdapterRenderParams.document is required",
    );
  }
  if (handle.kind !== NATIVE_COMPOSITION_KIND) {
    throw new NativeRendererError(
      "NATIVE_DOCUMENT_KIND_MISMATCH",
      `document kind ${JSON.stringify(handle.kind)} is not ${JSON.stringify(NATIVE_COMPOSITION_KIND)}`,
    );
  }
  return {
    kind: NATIVE_COMPOSITION_KIND,
    ref: handle.ref,
    entryPoint: handle.entryPoint,
  };
}

/**
 * Build a `RendererAdapter` backed by headless Chrome over raw CDP.
 *
 * The returned adapter declares `{ still: true, range: true, video: false }`
 * and implements exactly `renderStill`/`renderRange`.
 */
export function createNativeRendererAdapter(
  options: NativeRendererAdapterOptions,
): RendererAdapter {
  const locked: LockedOutputDirectory = createLockedOutputDirectory(options.outputRoot);
  const rendererVersion = options.rendererVersion ?? NATIVE_RENDERER_VERSION;
  const rendererId = options.rendererId ?? NATIVE_RENDERER_ID;
  const maxFrames = options.maxFrames ?? DEFAULT_NATIVE_MAX_FRAMES;
  const constructorDocument = options.document;
  const engine =
    options.engine ??
    createNativeCdpRenderEngine({
      ...(options.chromeBinary === undefined ? {} : { chromeBinary: options.chromeBinary }),
      ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      ...(options.tempRoot === undefined ? {} : { tempRoot: options.tempRoot }),
      maxFrames,
    });

  const validateConfig = (params: AdapterRenderParams): void => {
    try {
      validateFrameClockConfig(params.config);
    } catch (error) {
      if (error instanceof FrameClockError) {
        throw new NativeRendererError("NATIVE_INVALID_CONFIG", error.message, { cause: error });
      }
      throw error;
    }
  };

  const resolveDocument = (params: AdapterRenderParams): NativeCompositionDocument => {
    if (constructorDocument !== undefined) return constructorDocument;
    return documentFromHandle(params);
  };

  const renderOptions = (params: AdapterRenderParams, outputDir: string): NativeRenderOptions => ({
    config: params.config,
    seed: params.seed,
    outputDir,
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  });

  const documentFor = (params: AdapterRenderParams): NativeCompositionDocument => {
    const base = resolveDocument(params);
    const effectProps = params.effectInputProps;
    if (effectProps === undefined) return base;
    return {
      ...base,
      inputProps: { ...(base.inputProps ?? {}), ...effectProps },
    };
  };

  return resolveRendererAdapter({
    rendererId,
    rendererVersion,
    capabilities: { still: true, range: true, video: false },

    async renderStill(frame: number, params: AdapterRenderParams): Promise<StillAdapterOutput> {
      const previewMode = validatePreviewMode(params.preview_mode ?? DEFAULT_PREVIEW_MODE);
      const meta = nativeAdapterOutputMeta(rendererVersion, previewMode, rendererId);
      validateConfig(params);
      if (!isFrameInRange(params.config, frame)) {
        throw new NativeRendererError(
          "NATIVE_FRAME_OUT_OF_RANGE",
          `frame ${frame} is outside [0, ${params.config.durationInFrames})`,
          { frame },
        );
      }
      const outputPath = resolveLockedFilePath(locked, `still-frame-${frame}.png`);
      const result = await engine.captureStill({
        document: documentFor(params),
        frame,
        outputPath,
        options: renderOptions(params, locked.root),
      });
      return {
        kind: "still",
        ...meta,
        diagnostics: result.diagnostics,
        frame,
        contentHash: result.contentHash,
        format: NATIVE_FRAME_FORMAT,
      };
    },

    async renderRange(
      startFrame: number,
      endFrame: number,
      params: AdapterRenderParams,
    ): Promise<FramesAdapterOutput> {
      const previewMode = validatePreviewMode(params.preview_mode ?? DEFAULT_PREVIEW_MODE);
      const meta = nativeAdapterOutputMeta(rendererVersion, previewMode, rendererId);
      validateConfig(params);
      if (
        !Number.isInteger(startFrame) ||
        !Number.isInteger(endFrame) ||
        startFrame < 0 ||
        endFrame <= startFrame ||
        endFrame > params.config.durationInFrames
      ) {
        throw new NativeRendererError(
          "NATIVE_FRAME_OUT_OF_RANGE",
          `frame range [${startFrame}, ${endFrame}) is not a valid half-open sub-range of [0, ${params.config.durationInFrames})`,
          { frame: startFrame },
        );
      }
      if (endFrame - startFrame > maxFrames) {
        throw new NativeRendererError(
          "NATIVE_RANGE_TOO_LARGE",
          `frame range [${startFrame}, ${endFrame}) has ${endFrame - startFrame} frames, exceeding the ${maxFrames} frame ceiling`,
        );
      }

      const outputDir = resolveLockedSubdirectory(locked, `frames-${startFrame}-${endFrame}`);
      await mkdir(outputDir, { recursive: true });
      const canonicalOutputDir = assertLockedDirectory(locked, outputDir);
      const frames = Array.from(
        { length: endFrame - startFrame },
        (_unused, offset) => startFrame + offset,
      );
      const result = await engine.captureFrames({
        document: documentFor(params),
        frames,
        options: renderOptions(params, canonicalOutputDir),
      });

      const sequence: FrameSequenceEntry[] = result.frames.map((capture) => ({
        frame: capture.frame,
        contentHash: capture.contentHash as ContentHash,
        format: NATIVE_FRAME_FORMAT,
        diagnostics: capture.diagnostics,
      }));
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

/** Exposed for tests: the adapter's default still file name. */
export function nativeStillFileName(frame: number): string {
  return `still-frame-${frame}.png`;
}

/** Exposed for tests: the adapter's range output directory name. */
export function nativeRangeDirectoryName(startFrame: number, endFrame: number): string {
  return `frames-${startFrame}-${endFrame}`;
}

/** Re-exported for callers that only need the joined path shape. */
export function nativeStillOutputPath(outputRoot: string, frame: number): string {
  return join(outputRoot, nativeStillFileName(frame));
}
