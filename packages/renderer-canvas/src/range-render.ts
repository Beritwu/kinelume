// N04-06 Canvas Adapter — range (frame-sequence) render.
//
// Sources of truth:
//   - Node doc docs/construction/N04-browser-runtime/N04-06-canvas-adapter-range-render.md
//     §6/§7/§8/§10/§11/§13.
//   - docs/research/motion-mcp-arch-review/08-renderer-scope-classification.md §1.3
//     (frame sequence is a distinct CORE output from video; video encoding is
//     N05-04).
//   - docs/research/motion-mcp-arch-review/09-browser-runtime-unification.md §2.4
//     (capture is not unified into one implementation; only the artifact
//     contract `frameIndex → { bytes, format, hash }` and the "frame sequence →
//     encoder" handoff are unified).
//   - docs/construction/ARCHITECTURE.md §2.4 AI-18 (frame bytes never cross a
//     Protobuf/JSON message boundary; the frame sequence is a same-process
//     function return and is referenced by file/hash, never inlined into a
//     protocol message) and §3 I-4 (resource quota: byte cap + wall-clock
//     timeout + full process-tree cleanup).
//
// This node builds range rendering ON TOP OF N04-05's single-frame path. It
// does not re-implement the headless browser driver, the screenshot capture, or
// the native-signal → DiagnosticEnvelope mapping: every frame is produced by
// calling `renderStill` from ./still-render.js. The conservative
// "one independent still render per frame" strategy is chosen over a
// single-session multi-seek session (node §6.2/§12): a shared session's
// continuous `seek` sequence is not proven here to preserve the N04-01
// "seek in any order is reproducible" invariant, so the adapter stays on the
// path whose determinism N04-05 already proved.
//
// Forbidden here (node §8): video encoding (N05-04), and HyperFrames / SVG /
// Three.js / Blender / Manim sequence rendering.

import {
  isPositiveInteger,
  validateFrameClockConfig,
  type FrameClockConfig,
} from "@motion/browser-runtime/frame-clock";
import { createDiagnostic, type DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import type { AssetReference, AssetResolver } from "@motion/browser-runtime/asset-reference";
import type { Browser } from "puppeteer";

import {
  DEFAULT_STILL_RENDER_TIMEOUT_MS,
  contentHashOf,
  renderStill,
  type StillRenderResult,
} from "./still-render.js";
import type { RegisteredCanvasScene } from "./scene-source-gate.js";

/** Default wall-clock budget for a whole range render (I-4), in milliseconds. */
export const DEFAULT_RANGE_RENDER_TOTAL_TIMEOUT_MS = 120_000;

/** Stable diagnostic codes emitted by the range-render path. */
export const RANGE_RENDER_DIAGNOSTIC_CODES = {
  INVALID_RANGE: "RANGE_RENDER_INVALID_RANGE",
  TIMEOUT: "RANGE_RENDER_TIMEOUT",
  INCOMPLETE_FRAME: "RANGE_RENDER_INCOMPLETE_FRAME",
} as const;

/**
 * Half-open frame interval `[startFrame, endFrame)` (node §6.1).
 *
 * `endFrame` is exclusive: a `[0, 5)` range produces frames `0, 1, 2, 3, 4`.
 */
export interface FrameRange {
  readonly startFrame: number;
  readonly endFrame: number;
}

/**
 * Result of a range render (node §6.1).
 *
 * `frames` is ordered by ascending frame number and always contains exactly
 * `endFrame - startFrame` entries when the range itself is valid — including
 * entries for frames that failed individually (their `diagnostics` carry the
 * error, node §6.3) and for frames that were never attempted because the
 * range-level wall-clock budget (I-4, node §6.4) was exhausted (their
 * `diagnostics` carry {@link RANGE_RENDER_DIAGNOSTIC_CODES.INCOMPLETE_FRAME}).
 *
 * `diagnostics` collects RANGE-level problems only (invalid interval, total
 * timeout); per-frame problems live on the corresponding `frames[i].diagnostics`
 * so callers can decide frame-by-frame (node §6.1/§6.3). `frames` is a
 * same-process function return value; nothing here is designed to be serialized
 * across a JSON-RPC/Protobuf message boundary (AI-18, node §8).
 */
export interface RangeRenderResult {
  readonly frames: StillRenderResult[];
  readonly diagnostics: DiagnosticEnvelope[];
}

/**
 * Optional inputs beyond the fixed `(scene, range, config)` triple (node §6).
 *
 * `timeoutMs` bounds each individual frame (delegated to N04-05);
 * `totalTimeoutMs` is the additional RANGE-level wall-clock cap required by
 * node §6.4 / I-4 and is distinct from the per-frame budget.
 */
export interface RangeRenderOptions {
  /** Explicit PRNG seed reused for every frame (N04-02). Required. */
  readonly seed: string | number;
  /** Content-addressed assets the scene depends on, keyed by scene-local id. */
  readonly assets?: ReadonlyMap<string, AssetReference>;
  /** Resolver mapping each {@link AssetReference} to a browser-loadable form. */
  readonly assetResolver?: AssetResolver;
  /** Per-frame budget; overrides {@link DEFAULT_STILL_RENDER_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** Whole-range budget; overrides {@link DEFAULT_RANGE_RENDER_TOTAL_TIMEOUT_MS}. */
  readonly totalTimeoutMs?: number;
  /** Per-frame output byte ceiling; overrides {@link DEFAULT_STILL_RENDER_MAX_OUTPUT_BYTES}. */
  readonly maxOutputBytes?: number;
  /** Test seam passed through to N04-05; defaults to a headless Chrome launch. */
  readonly launchBrowser?: () => Promise<Browser>;
}

/**
 * Render every frame of `range` by delegating each frame to N04-05's
 * {@link renderStill}.
 *
 * Fast-fails (throws) on unrecoverable configuration errors exactly like
 * `renderStill`: invalid frame config (via N04-01), a non-function scene, a
 * missing `seed`, or a non-positive per-frame/range timeout. An invalid
 * *interval* is NOT an exception: it returns a failed result with a non-empty
 * range-level `diagnostics` and zero `frames`, without attempting any render
 * (node §6.1). Per-frame failures do not abort the range (node §6.3); only the
 * range-level deadline truncates it, marking the remaining frames incomplete
 * (node §6.4).
 */
export async function renderRange(
  scene: RegisteredCanvasScene,
  range: FrameRange,
  config: FrameClockConfig,
  options: RangeRenderOptions,
): Promise<RangeRenderResult> {
  validateFrameClockConfig(config);
  if (typeof scene !== "object" || scene === null || typeof scene.scene !== "function") {
    throw new TypeError(
      "renderRange: scene must be a RegisteredCanvasScene (use registerCanvasScene); " +
        "the ungated path no longer exists (ACR-VL-07).",
    );
  }
  if (options === undefined || options === null) {
    throw new TypeError("renderRange: options is required");
  }
  if (options.seed === undefined) {
    throw new TypeError("renderRange: options.seed is required");
  }
  const perFrameTimeoutMs = options.timeoutMs ?? DEFAULT_STILL_RENDER_TIMEOUT_MS;
  if (!isPositiveInteger(perFrameTimeoutMs)) {
    throw new RangeError(
      `renderRange: options.timeoutMs must be a positive integer, received ${String(perFrameTimeoutMs)}`,
    );
  }
  const totalTimeoutMs = options.totalTimeoutMs ?? DEFAULT_RANGE_RENDER_TOTAL_TIMEOUT_MS;
  if (!isPositiveInteger(totalTimeoutMs)) {
    throw new RangeError(
      `renderRange: options.totalTimeoutMs must be a positive integer, received ${String(totalTimeoutMs)}`,
    );
  }

  const invalid = invalidRangeDiagnostic(range, config);
  if (invalid !== undefined) {
    return { frames: [], diagnostics: [invalid] };
  }

  const frames: StillRenderResult[] = [];
  const diagnostics: DiagnosticEnvelope[] = [];
  const deadline = Date.now() + totalTimeoutMs;
  let budgetExhausted = false;

  for (let frame = range.startFrame; frame < range.endFrame; frame += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      budgetExhausted = true;
      frames.push(incompleteFrameResult(frame));
      continue;
    }
    // Clamp the per-frame budget to the remaining range budget so the in-flight
    // frame's own N04-05 deadline (which performs the process-tree cleanup) also
    // enforces the range cap.
    const frameBudgetMs = Math.max(1, Math.min(perFrameTimeoutMs, remainingMs));
    const result = await renderStill(scene, frame, config, {
      seed: options.seed,
      timeoutMs: frameBudgetMs,
      ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
      ...(options.assets !== undefined ? { assets: options.assets } : {}),
      ...(options.assetResolver !== undefined ? { assetResolver: options.assetResolver } : {}),
      ...(options.launchBrowser !== undefined ? { launchBrowser: options.launchBrowser } : {}),
    });
    frames.push(result);
  }

  if (budgetExhausted) {
    const incompleteFrames = frames
      .filter((entry) =>
        entry.diagnostics.some(
          (diagnostic) => diagnostic.code === RANGE_RENDER_DIAGNOSTIC_CODES.INCOMPLETE_FRAME,
        ),
      )
      .map((entry) => entry.frame);
    diagnostics.push(
      createDiagnostic({
        phase: "capture",
        severity: "error",
        code: RANGE_RENDER_DIAGNOSTIC_CODES.TIMEOUT,
        message: `range render exceeded the ${totalTimeoutMs}ms wall-clock budget`,
        rendererSpecific: {
          incompleteFrames,
          totalTimeoutMs,
          startFrame: range.startFrame,
          endFrame: range.endFrame,
        },
      }),
    );
  }

  return { frames, diagnostics };
}

/**
 * Classify an interval as invalid and, when so, produce its range-level
 * diagnostic (node §6.1): `startFrame >= 0`, `endFrame > startFrame` and
 * `endFrame <= config.durationInFrames`, both integers.
 */
function invalidRangeDiagnostic(
  range: FrameRange,
  config: FrameClockConfig,
): DiagnosticEnvelope | undefined {
  const { startFrame, endFrame } = range;
  let reason: string | undefined;
  if (!Number.isInteger(startFrame) || startFrame < 0) {
    reason = "startFrame must be a non-negative integer";
  } else if (!Number.isInteger(endFrame)) {
    reason = "endFrame must be an integer";
  } else if (endFrame <= startFrame) {
    reason = "endFrame must be greater than startFrame";
  } else if (endFrame > config.durationInFrames) {
    reason = "endFrame must not exceed config.durationInFrames";
  }
  if (reason === undefined) {
    return undefined;
  }
  return createDiagnostic({
    phase: "capture",
    severity: "error",
    code: RANGE_RENDER_DIAGNOSTIC_CODES.INVALID_RANGE,
    message: `invalid range [${String(startFrame)}, ${String(endFrame)}): ${reason}`,
    rendererSpecific: {
      startFrame,
      endFrame,
      durationInFrames: config.durationInFrames,
      reason,
    },
  });
}

/**
 * Placeholder for a frame the range-level budget prevented from rendering.
 *
 * It keeps the {@link StillRenderResult} shape so the `frames` array stays
 * index-addressable by frame number (node §6.4: "explicitly mark which frames
 * are incomplete"). Bytes are empty and the diagnostic identifies the reason.
 */
function incompleteFrameResult(frame: number): StillRenderResult {
  const imageBytes = Buffer.alloc(0);
  return {
    frame,
    imageBytes,
    format: "png",
    contentHash: contentHashOf(imageBytes),
    diagnostics: [
      createDiagnostic({
        phase: "capture",
        severity: "error",
        code: RANGE_RENDER_DIAGNOSTIC_CODES.INCOMPLETE_FRAME,
        message: `frame ${frame} was not rendered because the range wall-clock budget was exhausted`,
        frame,
        rendererSpecific: { reason: "range-timeout-budget-exhausted" },
      }),
    ],
  };
}
