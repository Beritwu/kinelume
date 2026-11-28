// N05-01 Renderer Adapter Interface — Canvas conformance wrapper.
//
// Sources of truth:
//   - Node doc docs/construction/N05-rendering-export/N05-01-renderer-adapter-interface.md
//     §6.3 (a THIN conformance wrapper over the existing N04-05/N04-06 Canvas
//     adapters so they satisfy the new `RendererAdapter` interface) and §7
//     (this wrapper is the only allowed area here; the frozen frame/seed/asset
//     implementation files must not be touched).
//   - docs/research/motion-mcp-arch-review/08-renderer-scope-classification.md
//     §1.3 (Canvas CORE; still/range are the two required methods).
//
// This layer ONLY adapts shapes. It calls the frozen N04-05 `renderStill` and
// N04-06 `renderRange` unchanged — it never re-implements headless driving,
// frame addressing, seeding or capture. The underlying `StillRenderResult`
// returns `imageBytes` in-process; the wrapper deliberately DROPS the bytes and
// keeps only the `sha256:` content hash, per node §6.2 / AI-18.

import type {
  AdapterRenderParams,
  ContentHash,
  FramesAdapterOutput,
  PreviewMode,
  RendererAdapter,
  StillAdapterOutput,
} from "@motion/core/renderer-adapter";
import {
  DEFAULT_PREVIEW_MODE,
  referenceEligibleFor,
  resolveRendererAdapter,
} from "@motion/core/renderer-adapter";
import type { Browser } from "puppeteer";

import { LOCKED_CHROME_VERSION } from "../chrome-version-lock/index.js";
import { renderRange, type RangeRenderResult } from "../range-render.js";
import { renderStill, type StillRenderResult } from "../still-render.js";
import type { RegisteredCanvasScene } from "../scene-source-gate.js";

/** The frozen renderer id this adapter binds to (N02-01 `renderer-binding` enum). */
export const CANVAS_RENDERER_ID = "canvas";

/** Per-frame output media type produced by the N04-05 still path. */
export const CANVAS_FRAME_FORMAT = "png";

/** Options for {@link createCanvasRendererAdapter}. */
export interface CanvasRendererAdapterOptions {
  /**
   * A scene registered at the FP10 scene-source gate (ACR-VL-07). Only a
   * `RegisteredCanvasScene` (see `registerCanvasScene`) is accepted: the ungated
   * "any function source reaches `new Function`" path no longer exists.
   */
  readonly scene: RegisteredCanvasScene;
  /**
   * Renderer version recorded for the CAS derived key/provenance. Defaults to
   * the N04-07 locked Chrome build, which is what actually determines Canvas
   * rendering output.
   */
  readonly rendererVersion?: string;
  /** Per-frame wall-clock budget (I-4); passed through to N04-05. */
  readonly timeoutMs?: number;
  /** Whole-range wall-clock budget (I-4); passed through to N04-06. */
  readonly totalTimeoutMs?: number;
  /** Per-frame output byte ceiling (I-4); passed through to N04-05/N04-06. */
  readonly maxOutputBytes?: number;
  /** Test seam; passed through to N04-05/N04-06 (defaults to headless launch). */
  readonly launchBrowser?: () => Promise<Browser>;
}

/** Metadata common to every mapped {@link import("@motion/core/renderer-adapter").AdapterOutput}. */
export interface AdapterOutputMeta {
  readonly rendererId: string;
  readonly rendererVersion: string;
  readonly preview_mode: PreviewMode;
  readonly reference_eligible: boolean;
}

/** Derive the AI-06 output metadata for one render call. */
export function adapterOutputMeta(
  rendererVersion: string,
  previewMode: PreviewMode,
): AdapterOutputMeta {
  return {
    rendererId: CANVAS_RENDERER_ID,
    rendererVersion,
    preview_mode: previewMode,
    reference_eligible: referenceEligibleFor(previewMode),
  };
}

/**
 * Map an N04-05 {@link StillRenderResult} to a content-addressed still output.
 *
 * Pure shape adaptation: bytes are dropped, only the N04-03 `sha256:` hash is
 * carried. `frame`/`format`/`diagnostics` are copied verbatim.
 */
export function toStillAdapterOutput(
  result: StillRenderResult,
  meta: AdapterOutputMeta,
): StillAdapterOutput {
  return {
    kind: "still",
    rendererId: meta.rendererId,
    rendererVersion: meta.rendererVersion,
    preview_mode: meta.preview_mode,
    reference_eligible: meta.reference_eligible,
    diagnostics: result.diagnostics,
    frame: result.frame,
    contentHash: result.contentHash as ContentHash,
    format: result.format,
  };
}

/**
 * Map an N04-06 {@link RangeRenderResult} to a content-addressed frame sequence.
 *
 * Range-level diagnostics stay on the output; each frame keeps its own
 * diagnostics on its entry (N04-06 node §6.1/§6.3).
 */
export function toFramesAdapterOutput(
  result: RangeRenderResult,
  startFrame: number,
  endFrame: number,
  meta: AdapterOutputMeta,
): FramesAdapterOutput {
  return {
    kind: "frames",
    rendererId: meta.rendererId,
    rendererVersion: meta.rendererVersion,
    preview_mode: meta.preview_mode,
    reference_eligible: meta.reference_eligible,
    diagnostics: result.diagnostics,
    startFrame,
    endFrame,
    frames: result.frames.map((frame) => ({
      frame: frame.frame,
      contentHash: frame.contentHash as ContentHash,
      format: frame.format,
      diagnostics: frame.diagnostics,
    })),
  };
}

/**
 * Wrap the frozen Canvas adapters (N04-05/N04-06) as a {@link RendererAdapter}.
 *
 * Capabilities are `{ still: true, range: true, video: false }`: Canvas renders
 * stills and frame sequences, but native video encoding is the FFmpeg export
 * node (N05-04), so `renderVideo` is intentionally absent.
 *
 * The returned adapter is produced by the single mandatory access entry
 * `resolveRendererAdapter`, so the in-repo Canvas path is kind-enforced and
 * conformance-gated exactly like every other adapter (N05-01-FIX-01-R3).
 */
export function createCanvasRendererAdapter(
  options: CanvasRendererAdapterOptions,
): RendererAdapter {
  const rendererVersion = options.rendererVersion ?? LOCKED_CHROME_VERSION;

  return resolveRendererAdapter({
    rendererId: CANVAS_RENDERER_ID,
    rendererVersion,
    capabilities: { still: true, range: true, video: false },
    async renderStill(frame: number, params: AdapterRenderParams): Promise<StillAdapterOutput> {
      const previewMode = params.preview_mode ?? DEFAULT_PREVIEW_MODE;
      const result = await renderStill(options.scene, frame, params.config, {
        seed: params.seed,
        ...(params.assets !== undefined ? { assets: params.assets } : {}),
        ...(params.assetResolver !== undefined ? { assetResolver: params.assetResolver } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
        ...(options.launchBrowser !== undefined ? { launchBrowser: options.launchBrowser } : {}),
      });
      return toStillAdapterOutput(result, adapterOutputMeta(rendererVersion, previewMode));
    },
    async renderRange(
      startFrame: number,
      endFrame: number,
      params: AdapterRenderParams,
    ): Promise<FramesAdapterOutput> {
      const previewMode = params.preview_mode ?? DEFAULT_PREVIEW_MODE;
      const result = await renderRange(options.scene, { startFrame, endFrame }, params.config, {
        seed: params.seed,
        ...(params.assets !== undefined ? { assets: params.assets } : {}),
        ...(params.assetResolver !== undefined ? { assetResolver: params.assetResolver } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.totalTimeoutMs !== undefined ? { totalTimeoutMs: options.totalTimeoutMs } : {}),
        ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
        ...(options.launchBrowser !== undefined ? { launchBrowser: options.launchBrowser } : {}),
      });
      return toFramesAdapterOutput(
        result,
        startFrame,
        endFrame,
        adapterOutputMeta(rendererVersion, previewMode),
      );
    },
  });
}
