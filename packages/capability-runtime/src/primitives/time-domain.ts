// Time-domain conversion rule (ACR-FACTORY-FP08-001 §6 item 3, MF002-11).
//
// AI-06 keeps the IR frame-domain (`CapabilityInvocation.time.atFrame` /
// `.durationInFrames` are frame counts; `PRIMITIVE_UNITS` has no wall-clock
// unit). Before FP08 no rule mapped a shot-relative, frame or second input onto
// that frame range; this module is that single, pure rule.
//
// One rule, three input domains:
//   - `*Seconds` inputs convert through the Shot fps and REJECT a non-integral
//     frame result (never round silently);
//   - `*Frame` inputs are already frame-domain and pass through after an integer
//     check;
//   - the result is an ABSOLUTE frame range: `atFrame` is anchored at the Shot's
//     `startFrame`, so a shot-relative input becomes project-absolute.
//
// The rule is pure and total: it never reads a clock, never touches the
// filesystem and never evaluates a value (I-1/I-9). It produces a structured
// rejection naming the offending field so a caller fails closed before render.
import type { PrimitiveCallIssue } from "./contract.js";

/**
 * Floating-point tolerance for the second→frame product.
 *
 * `0.28 * 25` is `7.000000000000001` in IEEE-754; a genuine non-integral result
 * (e.g. `0.3 * 25` = `7.5`) is far outside this tolerance, so a real rounding
 * need is still rejected while binary float noise is not mistaken for one.
 */
export const SECONDS_TO_FRAMES_EPSILON = 1e-9;

/** The three input domains one absolute frame range may be expressed from. */
export interface FrameRangeInput {
  /** The Shot frame rate; must be a finite number > 0. */
  readonly fps: number;
  /** The Shot's absolute start frame; a relative input is anchored here (default 0). */
  readonly startFrame?: number;
  /** Shot-relative start, frame domain (safe integer >= 0). */
  readonly atFrame?: number;
  /** Shot-relative start, second domain (must convert to an integral frame). */
  readonly atSeconds?: number;
  /** Range length, frame domain (safe integer >= 1). */
  readonly durationInFrames?: number;
  /** Range length, second domain (must convert to an integral frame >= 1). */
  readonly durationSeconds?: number;
}

/** A resolved absolute frame range (`atFrame` project-absolute, half-open length). */
export interface ResolvedFrameRange {
  readonly atFrame: number;
  readonly durationInFrames: number;
}

/** Result of {@link resolveFrameRange}: a value or a structured rejection. */
export type FrameRangeResult =
  | { readonly ok: true; readonly range: ResolvedFrameRange }
  | { readonly ok: false; readonly issues: readonly PrimitiveCallIssue[] };

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Convert a wall-clock seconds value to a whole frame count.
 *
 * Returns `ok:false` with the exact non-integral product in the message when the
 * seconds value does not land on a frame boundary — it never rounds silently
 * (ACR-FACTORY-FP08-001 approval condition).
 */
export function secondsToFrames(
  seconds: number,
  fps: number,
): { readonly ok: true; readonly frames: number } | { readonly ok: false; readonly reason: string } {
  if (!isFiniteNumber(seconds)) {
    return { ok: false, reason: `seconds must be a finite number, got ${JSON.stringify(seconds)}` };
  }
  if (!isFiniteNumber(fps) || fps <= 0) {
    return { ok: false, reason: `fps must be a finite number > 0, got ${JSON.stringify(fps)}` };
  }
  if (seconds < 0) {
    return { ok: false, reason: `seconds must be >= 0, got ${seconds}` };
  }
  const raw = seconds * fps;
  const rounded = Math.round(raw);
  if (Math.abs(raw - rounded) > SECONDS_TO_FRAMES_EPSILON) {
    return {
      ok: false,
      reason:
        `${seconds}s at ${fps}fps is ${raw} frames, which is not a whole frame; ` +
        `refusing to round (the IR is frame-domain, AI-06)`,
    };
  }
  if (!Number.isSafeInteger(rounded)) {
    return { ok: false, reason: `${seconds}s at ${fps}fps exceeds the safe frame range (${raw})` };
  }
  return { ok: true, frames: rounded };
}

/**
 * Resolve a shot-relative / frame / second input into an absolute frame range.
 *
 * Pure and fail-closed: an invalid fps, a frame/second conflict, a negative or
 * fractional frame, a non-integral second→frame conversion, a missing duration
 * and a duration below one frame each produce a precise issue and `ok:false`.
 */
export function resolveFrameRange(input: FrameRangeInput): FrameRangeResult {
  const issues: PrimitiveCallIssue[] = [];
  const { fps } = input;

  if (!isFiniteNumber(fps) || fps <= 0) {
    issues.push({
      path: "fps",
      message: `fps must be a finite number > 0, got ${JSON.stringify(fps)}`,
    });
    return { ok: false, issues: Object.freeze(issues) };
  }

  const startFrame = input.startFrame ?? 0;
  if (!Number.isSafeInteger(startFrame) || startFrame < 0) {
    issues.push({
      path: "startFrame",
      message: `startFrame must be a safe integer >= 0, got ${JSON.stringify(input.startFrame)}`,
    });
  }

  // --- start offset ---------------------------------------------------------
  let offsetFrames = 0;
  const hasAtFrame = input.atFrame !== undefined;
  const hasAtSeconds = input.atSeconds !== undefined;
  if (hasAtFrame && hasAtSeconds) {
    issues.push({
      path: "atSeconds",
      message: "provide either atFrame or atSeconds, not both",
    });
  } else if (hasAtSeconds) {
    const converted = secondsToFrames(input.atSeconds as number, fps);
    if (converted.ok) {
      offsetFrames = converted.frames;
    } else {
      issues.push({ path: "atSeconds", message: converted.reason });
    }
  } else if (hasAtFrame) {
    const frame = input.atFrame as number;
    if (!Number.isSafeInteger(frame) || frame < 0) {
      issues.push({
        path: "atFrame",
        message: `atFrame must be a safe integer >= 0, got ${JSON.stringify(frame)}`,
      });
    } else {
      offsetFrames = frame;
    }
  }

  // --- duration -------------------------------------------------------------
  let durationInFrames: number | undefined;
  const hasDurationFrames = input.durationInFrames !== undefined;
  const hasDurationSeconds = input.durationSeconds !== undefined;
  if (hasDurationFrames && hasDurationSeconds) {
    issues.push({
      path: "durationSeconds",
      message: "provide either durationInFrames or durationSeconds, not both",
    });
  } else if (hasDurationSeconds) {
    const converted = secondsToFrames(input.durationSeconds as number, fps);
    if (converted.ok) {
      if (converted.frames < 1) {
        issues.push({
          path: "durationSeconds",
          message: `durationSeconds converts to ${converted.frames} frames; a duration must be >= 1 frame`,
        });
      } else {
        durationInFrames = converted.frames;
      }
    } else {
      issues.push({ path: "durationSeconds", message: converted.reason });
    }
  } else if (hasDurationFrames) {
    const frame = input.durationInFrames as number;
    if (!Number.isSafeInteger(frame) || frame < 1) {
      issues.push({
        path: "durationInFrames",
        message: `durationInFrames must be a safe integer >= 1, got ${JSON.stringify(frame)}`,
      });
    } else {
      durationInFrames = frame;
    }
  } else {
    issues.push({
      path: "durationInFrames",
      message: "a duration (durationInFrames or durationSeconds) is required",
    });
  }

  if (issues.length > 0 || durationInFrames === undefined) {
    return { ok: false, issues: Object.freeze(issues) };
  }

  return {
    ok: true,
    range: Object.freeze({ atFrame: startFrame + offsetFrames, durationInFrames }),
  };
}

/**
 * Validate a resolved range against the owning Shot's length.
 *
 * Rejects a range that starts before the Shot or runs past its end, before any
 * frame is produced (ACR-FACTORY-FP08-001 §6 item 3).
 */
export function validateFrameRangeAgainstShot(
  range: ResolvedFrameRange,
  shotDurationInFrames: number,
): readonly PrimitiveCallIssue[] {
  const issues: PrimitiveCallIssue[] = [];
  if (!Number.isSafeInteger(shotDurationInFrames) || shotDurationInFrames < 1) {
    issues.push({
      path: "time",
      message: `shot duration must be a safe integer >= 1, got ${JSON.stringify(shotDurationInFrames)}`,
    });
    return Object.freeze(issues);
  }
  if (range.atFrame < 0) {
    issues.push({ path: "time.atFrame", message: `time.atFrame must be >= 0, got ${range.atFrame}` });
  }
  if (range.durationInFrames < 1) {
    issues.push({
      path: "time.durationInFrames",
      message: `time.durationInFrames must be >= 1, got ${range.durationInFrames}`,
    });
  }
  if (range.atFrame + range.durationInFrames > shotDurationInFrames) {
    issues.push({
      path: "time",
      message:
        `time range [${range.atFrame}, ${range.atFrame + range.durationInFrames}) ` +
        `runs past the ${shotDurationInFrames}-frame Shot`,
    });
  }
  return Object.freeze(issues);
}
