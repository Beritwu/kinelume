/**
 * N04-01 Frame Clock Contract — reusable conformance test suite.
 *
 * Freezes the cross-adapter invariants from
 * docs/research/motion-mcp-arch-review/09-browser-runtime-unification.md §2.3/§4.1
 * as executable checks. Each adapter implements {@link FrameClock} and runs
 * {@link runFrameClockConformanceSuite} against its own factory; adapters keep their
 * own determinism guardrails (e.g. HyperFrames lint) — this suite never replaces them.
 *
 * Design note (N04-01 §12): a *generic* suite cannot observe arbitrary renderer state
 * through the narrow {@link FrameClock} interface. Callers therefore optionally supply
 * a `probe` that reads observable state off their concrete clock; when supplied, the
 * suite verifies seek order-independence against it. Without a probe only the generic
 * signature-level invariants run. This keeps the suite renderer-neutral and does not
 * expand scope to any concrete renderer.
 */

import { describe, expect, it } from "vitest";

import { type FrameClock, isPositiveInteger } from "./contract.js";

/** A single conformance violation. An empty list means the clock conforms. */
export interface FrameClockConformanceFinding {
  readonly id: string;
  readonly message: string;
}

/** Options for the frame clock conformance suite / checker. */
export interface FrameClockConformanceOptions {
  /** Human-readable label for the generated Vitest suite. */
  readonly name?: string;
  /**
   * Optional observable-state probe. When supplied, the suite verifies that seeking
   * to a frame yields the same probe value regardless of call order. The returned
   * value should be a primitive or a JSON-serializable value.
   */
  readonly probe?: (clock: FrameClock) => unknown;
}

const DEFAULT_SUITE_NAME = "FrameClock conformance";

interface WallClockProbe {
  readonly wallClockCalls: number;
  readonly rafCalls: number;
  /** Set when the probe's global detectors could not be installed (sealed/missing globals). */
  readonly environmentError: unknown;
  /** Set when a sampled `seekFrame` call threw while the probe was active. */
  readonly probeError: unknown;
}

interface PatchableGlobal {
  Date?: DateConstructor;
  performance?: { now?: () => number };
  requestAnimationFrame?: (callback: unknown) => number;
}

async function settleSeek(clock: FrameClock, frame: number): Promise<unknown> {
  try {
    await clock.seekFrame(frame);
    return null;
  } catch (error) {
    return error;
  }
}

function sameProbe(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

function sampleFrames(lastFrame: number): number[] {
  const unique = new Set<number>([0, Math.min(5, lastFrame), lastFrame]);
  return [...unique].filter((frame) => frame >= 0).sort((a, b) => a - b);
}

async function collectProbes(
  clock: FrameClock,
  probe: (clock: FrameClock) => unknown,
  order: readonly number[],
): Promise<Map<number, unknown>> {
  const collected = new Map<number, unknown>();
  for (const frame of order) {
    await clock.seekFrame(frame);
    collected.set(frame, probe(clock));
  }
  return collected;
}

/**
 * Count wall-clock accesses performed inside sampled `seekFrame` calls and
 * `requestAnimationFrame` accesses.
 *
 * The probe covers every sampled frame (not just frame 0 / the last frame) and
 * wraps the `Date` constructor as well as `Date.now` and `performance.now`, so a
 * clock that reads the wall clock selectively or via `new Date()` is still
 * observed. Detector installation and the probes themselves are wrapped so that a
 * sealed global or a seek that dereferences an unavailable global is reported as a
 * finding rather than escaping as a suite crash.
 */
async function countForbiddenAccess(clock: FrameClock): Promise<WallClockProbe> {
  const globalObject = globalThis as PatchableGlobal;
  const dateOriginal = globalObject.Date;
  const performanceObject = globalObject.performance;
  const performanceNowOriginal = performanceObject?.now;
  const rafOriginal = globalObject.requestAnimationFrame;

  let wallClockCalls = 0;
  let rafCalls = 0;
  let performancePatched = false;
  let datePatched = false;
  let environmentError: unknown;

  const countingDate =
    dateOriginal === undefined
      ? undefined
      : (new Proxy(dateOriginal, {
          apply(target, thisArg, args) {
            wallClockCalls += 1;
            return Reflect.apply(target, thisArg, args);
          },
          construct(target, args) {
            wallClockCalls += 1;
            return Reflect.construct(target, args);
          },
          get(target, property, receiver) {
            if (property === "now") {
              return () => {
                wallClockCalls += 1;
                return dateOriginal.now();
              };
            }
            return Reflect.get(target, property, receiver);
          },
        }) as DateConstructor);

  try {
    if (countingDate !== undefined) {
      globalObject.Date = countingDate;
      datePatched = true;
    }
    if (performanceObject !== undefined && performanceNowOriginal !== undefined) {
      try {
        performanceObject.now = () => {
          wallClockCalls += 1;
          return performanceNowOriginal.call(performanceObject);
        };
        performancePatched = true;
      } catch {
        performancePatched = false;
      }
    }
    if (rafOriginal !== undefined) {
      globalObject.requestAnimationFrame = (callback: unknown) => {
        rafCalls += 1;
        return rafOriginal.call(globalObject, callback);
      };
    }
  } catch (error) {
    environmentError = error;
  }

  let probeError: unknown;
  try {
    const lastFrame = clock.config.durationInFrames - 1;
    for (const frame of sampleFrames(lastFrame)) {
      const error = await settleSeek(clock, frame);
      if (error !== null && probeError === undefined) {
        probeError = error;
      }
    }
  } catch (error) {
    probeError = error;
  } finally {
    if (datePatched && dateOriginal !== undefined) {
      globalObject.Date = dateOriginal;
    }
    if (
      performancePatched &&
      performanceObject !== undefined &&
      performanceNowOriginal !== undefined
    ) {
      performanceObject.now = performanceNowOriginal;
    }
    if (rafOriginal !== undefined) {
      globalObject.requestAnimationFrame = rafOriginal;
    }
  }

  return { wallClockCalls, rafCalls, environmentError, probeError };
}

/**
 * Run every frame-clock invariant against one clock and return the violations.
 *
 * An empty array means the clock conforms. {@link runFrameClockConformanceSuite}
 * is a thin Vitest wrapper that asserts this array is empty.
 */
export async function checkFrameClockConformance(
  clock: FrameClock,
  options: FrameClockConformanceOptions = {},
): Promise<readonly FrameClockConformanceFinding[]> {
  const findings: FrameClockConformanceFinding[] = [];
  const { config } = clock;

  if (!isPositiveInteger(config.fps)) {
    findings.push({
      id: "config-fps",
      message: `config.fps must be a finite positive integer, received ${String(config.fps)}`,
    });
  }
  if (!isPositiveInteger(config.durationInFrames)) {
    findings.push({
      id: "config-duration",
      message:
        `config.durationInFrames must be a finite positive integer, received ` +
        `${String(config.durationInFrames)}`,
    });
  }
  if (!isPositiveInteger(config.width)) {
    findings.push({
      id: "config-width",
      message: `config.width must be a finite positive integer, received ${String(config.width)}`,
    });
  }
  if (!isPositiveInteger(config.height)) {
    findings.push({
      id: "config-height",
      message: `config.height must be a finite positive integer, received ${String(config.height)}`,
    });
  }

  const lastFrame = config.durationInFrames - 1;

  const zeroTimeFirst = clock.frameToTime(0);
  const zeroTimeSecond = clock.frameToTime(0);
  if (zeroTimeFirst !== 0 || zeroTimeSecond !== 0) {
    findings.push({
      id: "frame-to-time-zero",
      message: `frameToTime(0) must be 0 on every call, received ${String(zeroTimeFirst)} then ${String(zeroTimeSecond)}`,
    });
  }
  if (isPositiveInteger(config.fps) && lastFrame >= 0) {
    const expectedLastTime = lastFrame / config.fps;
    const lastTime = clock.frameToTime(lastFrame);
    if (lastTime !== expectedLastTime) {
      findings.push({
        id: "frame-to-time-last",
        message: `frameToTime(${lastFrame}) must be ${expectedLastTime} (= frame / fps), received ${String(lastTime)}`,
      });
    }
  }

  const zeroSeekError = await settleSeek(clock, 0);
  if (zeroSeekError !== null) {
    findings.push({
      id: "frame-zero-addressable",
      message: `seekFrame(0) must resolve, rejected with ${String(zeroSeekError)}`,
    });
  }

  if (lastFrame > 0) {
    const lastSeekError = await settleSeek(clock, lastFrame);
    if (lastSeekError !== null) {
      findings.push({
        id: "last-frame-addressable",
        message: `seekFrame(${lastFrame}) must resolve, rejected with ${String(lastSeekError)}`,
      });
    }
  }

  const belowSeekError = await settleSeek(clock, -1);
  if (belowSeekError === null) {
    findings.push({
      id: "out-of-range-rejected-negative",
      message: "seekFrame(-1) must reject with a FrameClockError, but it resolved",
    });
  }
  const aboveSeekError = await settleSeek(clock, config.durationInFrames);
  if (aboveSeekError === null) {
    findings.push({
      id: "out-of-range-rejected-above",
      message: `seekFrame(${config.durationInFrames}) must reject with a FrameClockError, but it resolved`,
    });
  }

  const nonAddressableFrames: ReadonlyArray<{
    readonly frame: number;
    readonly id: string;
    readonly label: string;
  }> = [
    { frame: 2.5, id: "out-of-range-rejected-fractional", label: "2.5" },
    { frame: Number.NaN, id: "out-of-range-rejected-nan", label: "NaN" },
    { frame: Number.POSITIVE_INFINITY, id: "out-of-range-rejected-infinite", label: "Infinity" },
  ];
  for (const { frame, id, label } of nonAddressableFrames) {
    const error = await settleSeek(clock, frame);
    if (error === null) {
      findings.push({
        id,
        message: `seekFrame(${label}) must reject with a FrameClockError, but it resolved`,
      });
    }
  }

  if (isPositiveInteger(config.fps) && lastFrame >= 2) {
    const points = [0, 1, lastFrame] as const;
    const firstTime = clock.frameToTime(points[0]);
    const middleTime = clock.frameToTime(points[1]);
    const lastTimePoint = clock.frameToTime(points[2]);
    if (!(firstTime < middleTime && middleTime < lastTimePoint)) {
      findings.push({
        id: "frame-to-time-monotonic",
        message:
          `frameToTime must be strictly increasing across frames ${points.join(", ")}, ` +
          `received ${[firstTime, middleTime, lastTimePoint].map((time) => String(time)).join(", ")}`,
      });
    }
  }

  const { probe } = options;
  if (probe !== undefined && lastFrame > 0) {
    const frames = sampleFrames(lastFrame);
    const forward = await collectProbes(clock, probe, frames);
    const reverse = await collectProbes(clock, probe, [...frames].reverse());
    for (const frame of frames) {
      if (!sameProbe(forward.get(frame), reverse.get(frame))) {
        findings.push({
          id: "seek-order-reproducible",
          message:
            `seekFrame(${frame}) produced different observable state depending on call ` +
            `order (ascending vs descending)`,
        });
      }
    }
  }

  const forbiddenAccess = await countForbiddenAccess(clock);
  if (forbiddenAccess.environmentError !== undefined) {
    findings.push({
      id: "environment-assumption",
      message:
        `the forbidden-access probe could not install its detectors in this environment ` +
        `(Date/performance/requestAnimationFrame may be sealed or absent): ` +
        `${String(forbiddenAccess.environmentError)}`,
    });
  }
  if (forbiddenAccess.probeError !== undefined) {
    const isUnavailableGlobal = forbiddenAccess.probeError instanceof ReferenceError;
    findings.push({
      id: isUnavailableGlobal ? "environment-assumption" : "forbidden-access-probe-failed",
      message: isUnavailableGlobal
        ? `a seekFrame call dereferenced a global that is unavailable in this environment ` +
          `(${String(forbiddenAccess.probeError)}); recorded as an environment assumption, ` +
          `not as a detected wall-clock/rAF access`
        : `the forbidden-access probe could not complete a sampled seekFrame call: ` +
          `${String(forbiddenAccess.probeError)}`,
    });
  }
  if (forbiddenAccess.wallClockCalls > 0) {
    findings.push({
      id: "no-wall-clock",
      message:
        `seekFrame read wall-clock time ${forbiddenAccess.wallClockCalls} time(s); ` +
        `Date.now()/performance.now() are forbidden inside a FrameClock`,
    });
  }
  if (forbiddenAccess.rafCalls > 0) {
    findings.push({
      id: "no-request-animation-frame",
      message:
        `seekFrame called requestAnimationFrame ${forbiddenAccess.rafCalls} time(s); ` +
        `requestAnimationFrame is forbidden inside a FrameClock`,
    });
  }

  return findings;
}

/**
 * Register a Vitest suite that asserts `factory()` satisfies the Frame Clock Contract.
 *
 * `factory` must return a fresh clock per call so the suite can probe independent
 * instances. See {@link FrameClockConformanceOptions} for the optional `probe`.
 */
export function runFrameClockConformanceSuite(
  factory: () => FrameClock,
  options: FrameClockConformanceOptions = {},
): void {
  const suiteName = options.name ?? DEFAULT_SUITE_NAME;
  describe(suiteName, () => {
    it("satisfies every frozen FrameClock invariant", async () => {
      const findings = await checkFrameClockConformance(factory(), options);
      expect(findings).toEqual([]);
    });

    it("derives identical frameToTime across independent instances", () => {
      const first = factory();
      const second = factory();
      const lastFrame = first.config.durationInFrames - 1;
      for (const frame of sampleFrames(lastFrame)) {
        expect(second.frameToTime(frame)).toBe(first.frameToTime(frame));
      }
      if (lastFrame >= 2) {
        const points = [0, 1, lastFrame] as const;
        const firstTime = first.frameToTime(points[0]);
        const middleTime = first.frameToTime(points[1]);
        const lastTime = first.frameToTime(points[2]);
        expect(firstTime).toBeLessThan(middleTime);
        expect(middleTime).toBeLessThan(lastTime);
      }
    });
  });
}
