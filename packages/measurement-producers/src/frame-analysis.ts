// FP12-measurement-producers — pure per-frame analysis.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md §6
// item 1 (black-frame spans, adjacent-identical frame spans, luminance flash
// rate, text-reading-time inputs) and node doc §6/§10.
//
// Everything here is a pure, deterministic function of already-decoded frame
// pixels and content hashes: no I/O, no clock, no media decode (I-13). The
// constants below are MEASUREMENT parameters with a fixed, auditable definition,
// NOT verifier gate thresholds (AI-20): the raw `lumaSeries`/`frameHashes` are
// always emitted too, so a consumer can re-derive the spans from the numbers.
import type {
  FlashEventFact,
  FrameRate,
  FrameSpan,
} from "./contract.js";

/**
 * Fixed measurement constants (data-only definitions; never model-set).
 *
 * `blackLumaMax` and `flashLumaDeltaMin` are chosen to survive the limited-range
 * H.264 round-trip the kinocut export path produces (broadcast black decodes to
 * Y≈16 ≈ 0.06 and white to Y≈235 ≈ 0.92), so a deliberately black frame reads
 * black and a deliberate cut to white reads as a flash.
 */
export const FRAME_ANALYSIS_DEFAULTS = Object.freeze({
  /** Mean relative luminance at/below which a frame is a black frame. */
  blackLumaMax: 0.1,
  /** Minimum |luma delta| between adjacent frames to register a flash event. */
  flashLumaDeltaMin: 0.5,
  /** Minimum contiguous run length for a black/duplicate span. */
  minSpanFrames: 1,
} as const);

/** ITU-R BT.709 relative-luminance channel weights. */
const LUMA_R = 0.2126;
const LUMA_G = 0.7152;
const LUMA_B = 0.0722;

/** At most this many pixels are sampled per frame (deterministic stride). */
const MAX_LUMINANCE_SAMPLES = 65_536;

/**
 * Mean relative luminance of a row-major RGBA8 image, in [0, 1].
 *
 * Deterministic: a fixed stride derived from the pixel count caps the sample
 * budget so a large frame is measured in bounded time without randomness.
 */
export function meanFrameLuminance(rgba: Uint8Array): number {
  const pixels = Math.floor(rgba.length / 4);
  if (pixels === 0) {
    return 0;
  }
  const stride = Math.max(1, Math.floor(pixels / MAX_LUMINANCE_SAMPLES));
  let sum = 0;
  let count = 0;
  for (let pixel = 0; pixel < pixels; pixel += stride) {
    const offset = pixel * 4;
    const r = rgba[offset] ?? 0;
    const g = rgba[offset + 1] ?? 0;
    const b = rgba[offset + 2] ?? 0;
    sum += (LUMA_R * r + LUMA_G * g + LUMA_B * b) / 255;
    count += 1;
  }
  return count === 0 ? 0 : sum / count;
}

/** Contiguous runs of frames whose luminance is at/below `blackLumaMax`. */
export function detectBlackSpans(
  lumaSeries: readonly number[],
  blackLumaMax: number = FRAME_ANALYSIS_DEFAULTS.blackLumaMax,
  minSpanFrames: number = FRAME_ANALYSIS_DEFAULTS.minSpanFrames,
): readonly FrameSpan[] {
  const spans: FrameSpan[] = [];
  let start = -1;
  for (let i = 0; i <= lumaSeries.length; i += 1) {
    const isBlack = i < lumaSeries.length && (lumaSeries[i] ?? 1) <= blackLumaMax;
    if (isBlack) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      if (i - start >= minSpanFrames) {
        spans.push({ startFrame: start, endFrame: i - 1 });
      }
      start = -1;
    }
  }
  return Object.freeze(spans);
}

/**
 * Contiguous runs of >= 2 adjacent byte-identical frames (duplicate spans).
 *
 * Identity is the decoded-picture content hash, so two frames that render the
 * same content are duplicates regardless of their frame index.
 */
export function detectDuplicateSpans(
  frameHashes: readonly string[],
  minSpanFrames = 2,
): readonly FrameSpan[] {
  const spans: FrameSpan[] = [];
  let start = -1;
  for (let i = 1; i <= frameHashes.length; i += 1) {
    const same = i < frameHashes.length && frameHashes[i] === frameHashes[i - 1];
    if (same) {
      if (start === -1) start = i - 1;
    } else if (start !== -1) {
      const end = i - 1;
      if (end - start + 1 >= minSpanFrames) {
        spans.push({ startFrame: start, endFrame: end });
      }
      start = -1;
    }
  }
  return Object.freeze(spans);
}

/** Luminance flash events: adjacent-frame |delta| at/above `flashLumaDeltaMin`. */
export function detectFlashEvents(
  lumaSeries: readonly number[],
  flashLumaDeltaMin: number = FRAME_ANALYSIS_DEFAULTS.flashLumaDeltaMin,
): readonly FlashEventFact[] {
  const events: FlashEventFact[] = [];
  for (let i = 1; i < lumaSeries.length; i += 1) {
    const fromLuma = lumaSeries[i - 1] ?? 0;
    const toLuma = lumaSeries[i] ?? 0;
    const delta = toLuma - fromLuma;
    if (Math.abs(delta) >= flashLumaDeltaMin) {
      events.push({ frame: i, lumaDelta: delta, fromLuma, toLuma });
    }
  }
  return Object.freeze(events);
}

/** Flash events per second over the measured duration. */
export function flashRatePerSecond(
  events: readonly FlashEventFact[],
  frameCount: number,
  frameRate: FrameRate,
): number {
  const fps = frameRate.denominator > 0 ? frameRate.numerator / frameRate.denominator : 0;
  const durationSeconds = fps > 0 ? frameCount / fps : 0;
  return durationSeconds > 0 ? events.length / durationSeconds : 0;
}

/** `max - min` over a luma series (0 for an empty/constant series). */
export function lumaSpread(lumaSeries: readonly number[]): number {
  if (lumaSeries.length === 0) {
    return 0;
  }
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of lumaSeries) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return max - min;
}

/** One decoded frame's raw measurements. */
export interface MeasuredFrame {
  readonly luma: number;
  readonly hash: string;
}

/** The deterministic projection of a decoded frame sequence. */
export interface FrameAnalysisResult {
  readonly lumaSeries: readonly number[];
  readonly frameHashes: readonly string[];
  readonly blackSpans: readonly FrameSpan[];
  readonly duplicateSpans: readonly FrameSpan[];
  readonly flashEvents: readonly FlashEventFact[];
  readonly flashRatePerSecond: number;
  readonly lumaSpread: number;
}

/**
 * Project a decoded frame sequence into the frame-level facts.
 *
 * The raw `lumaSeries`/`frameHashes` are always present, so a downstream consumer
 * can re-derive the spans from the numbers rather than trust the projection.
 */
export function analyzeMeasuredFrames(
  frames: readonly MeasuredFrame[],
  frameRate: FrameRate,
  constants: Partial<typeof FRAME_ANALYSIS_DEFAULTS> = {},
): FrameAnalysisResult {
  const blackLumaMax = constants.blackLumaMax ?? FRAME_ANALYSIS_DEFAULTS.blackLumaMax;
  const flashLumaDeltaMin =
    constants.flashLumaDeltaMin ?? FRAME_ANALYSIS_DEFAULTS.flashLumaDeltaMin;
  const minSpanFrames = constants.minSpanFrames ?? FRAME_ANALYSIS_DEFAULTS.minSpanFrames;

  const lumaSeries = Object.freeze(frames.map((frame) => frame.luma));
  const frameHashes = Object.freeze(frames.map((frame) => frame.hash));
  const blackSpans = detectBlackSpans(lumaSeries, blackLumaMax, minSpanFrames);
  const duplicateSpans = detectDuplicateSpans(frameHashes);
  const flashEvents = detectFlashEvents(lumaSeries, flashLumaDeltaMin);

  return Object.freeze({
    lumaSeries,
    frameHashes,
    blackSpans,
    duplicateSpans,
    flashEvents,
    flashRatePerSecond: flashRatePerSecond(flashEvents, frames.length, frameRate),
    lumaSpread: lumaSpread(lumaSeries),
  });
}

/** Convert inclusive frame spans into second-based `TimeSegment`s for M9/D12. */
export function spansToTimeSegments(
  spans: readonly FrameSpan[],
  frameRate: FrameRate,
): readonly { readonly startSeconds: number; readonly endSeconds: number }[] {
  const fps = frameRate.denominator > 0 ? frameRate.numerator / frameRate.denominator : 0;
  if (fps <= 0) {
    return Object.freeze([]);
  }
  return Object.freeze(
    spans.map((span) => ({
      startSeconds: span.startFrame / fps,
      // Inclusive end frame => exclusive end time at endFrame + 1.
      endSeconds: (span.endFrame + 1) / fps,
    })),
  );
}
