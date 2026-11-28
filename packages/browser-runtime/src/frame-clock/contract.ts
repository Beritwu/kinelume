/**
 * N04-01 Frame Clock Contract — renderer-neutral frame-addressing types.
 *
 * Frozen invariants (docs/research/motion-mcp-arch-review/09-browser-runtime-unification.md
 * §2.3 and §4.1; docs/construction/ARCHITECTURE.md §2.2 AI-06):
 * - A frame is an integer and time is derived from it: `t = frame / fps`.
 * - Rendering never "plays": a FrameClock only seeks to an explicit integer frame.
 * - `seekFrame(frame)` is a pure function of `frame`: seeks work in any order and
 *   must not depend on the previously seeked frame, on accumulated state, or on
 *   wall-clock state.
 * - No wall clock (`Date.now()`, `performance.now()`) and no
 *   `requestAnimationFrame` inside frame-clock implementations.
 * - `fps`, `width`, `height` are fixed positive integers; `durationInFrames` is a
 *   finite positive integer (no unbounded timelines).
 *
 * This module freezes the contract only. Concrete renderer frame addressing is
 * delivered by N04-05/N04-06 (Canvas) and N05-02 (Remotion). Seeded random, asset
 * references and diagnostic envelopes are separate technical facts owned by
 * N04-02/N04-03/N04-04 respectively and are intentionally absent here.
 */

/** Fixed, finite framing configuration for a single render target. */
export interface FrameClockConfig {
  /** Fixed playback rate. Positive integer (e.g. `30`). */
  readonly fps: number;
  /**
   * Finite total number of addressable frames. Positive integer; addressable
   * frames are the integers `0 .. durationInFrames - 1`.
   */
  readonly durationInFrames: number;
  /** Fixed output width in pixels. Positive integer. */
  readonly width: number;
  /** Fixed output height in pixels. Positive integer. */
  readonly height: number;
}

/**
 * Renderer-neutral frame clock.
 *
 * Implementations are adapter-specific (a React hook, `SVGSVGElement.setCurrentTime`,
 * GSAP `totalTime(t)`, Skia `seekFrame`, ...). The contract deliberately freezes the
 * *interface*, never the implementation: each adapter keeps its own determinism
 * guardrails (see 09-browser-runtime-unification.md §2.3).
 */
export interface FrameClock {
  /** The fixed configuration this clock addresses frames against. */
  readonly config: FrameClockConfig;
  /**
   * Pure function `t = frame / fps`.
   *
   * Contract: returns the same value for the same `frame` on every call. Must not
   * depend on the previously seeked frame, on wall clock, or on any mutable state.
   */
  frameToTime(frame: number): number;
  /**
   * Move the clock to `frame` (a 0-based integer).
   *
   * Contract: for a given `frame`, the resulting observable state is identical
   * regardless of call order; seeks must be callable in any order and must not
   * accumulate incremental state from a previous seek. May be synchronous or
   * asynchronous. Out-of-range frames must be rejected with a `FrameClockError`.
   */
  seekFrame(frame: number): void | Promise<void>;
}

/** Stable error codes for the frame clock contract. */
export type FrameClockErrorCode = "FRAME_CLOCK_INVALID_CONFIG" | "FRAME_CLOCK_OUT_OF_RANGE";

/**
 * Structured error placeholder for frame-clock violations.
 *
 * A full Diagnostic envelope (`{ phase, severity, code, message, source, frame? }`)
 * is a separate technical fact owned by N04-04. This class only carries a stable
 * `code` and the offending `frame`, so adapters and the conformance suite can
 * assert on it without depending on the N04-04 envelope shape.
 */
export class FrameClockError extends Error {
  readonly code: FrameClockErrorCode;
  readonly frame: number | undefined;

  constructor(code: FrameClockErrorCode, message: string, frame: number | undefined = undefined) {
    super(message);
    this.name = "FrameClockError";
    this.code = code;
    this.frame = frame;
  }
}

/** True when `value` is a finite positive integer. */
export function isPositiveInteger(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

/**
 * Validate a {@link FrameClockConfig}.
 *
 * Rejects non-integer / non-positive `fps`/`width`/`height` and any
 * non-finite or non-positive `durationInFrames` (e.g. `Infinity`, `-1`, `2.5`).
 *
 * @throws {FrameClockError} code `FRAME_CLOCK_INVALID_CONFIG` on the first violation.
 */
export function validateFrameClockConfig(config: FrameClockConfig): FrameClockConfig {
  const { fps, durationInFrames, width, height } = config;
  if (!isPositiveInteger(fps)) {
    throw new FrameClockError(
      "FRAME_CLOCK_INVALID_CONFIG",
      `fps must be a finite positive integer, received ${String(fps)}`,
    );
  }
  if (!Number.isFinite(durationInFrames) || !isPositiveInteger(durationInFrames)) {
    throw new FrameClockError(
      "FRAME_CLOCK_INVALID_CONFIG",
      `durationInFrames must be a finite positive integer, received ${String(durationInFrames)}`,
    );
  }
  if (!isPositiveInteger(width)) {
    throw new FrameClockError(
      "FRAME_CLOCK_INVALID_CONFIG",
      `width must be a finite positive integer, received ${String(width)}`,
    );
  }
  if (!isPositiveInteger(height)) {
    throw new FrameClockError(
      "FRAME_CLOCK_INVALID_CONFIG",
      `height must be a finite positive integer, received ${String(height)}`,
    );
  }
  return config;
}

/** True when `frame` is an addressable integer frame for `config`. */
export function isFrameInRange(config: FrameClockConfig, frame: number): boolean {
  return Number.isInteger(frame) && frame >= 0 && frame < config.durationInFrames;
}
