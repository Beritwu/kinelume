/**
 * N04-01 Frame Clock Contract — unit + meta tests.
 *
 * Covers: (1) `FrameClockConfig` validation, (2) `frameToTime` purity,
 * (3) the conformance suite's own meta-behaviour — it must PASS a conforming
 * fixture and FAIL a deliberately violating fixture (wall-clock dependency,
 * order-dependent state).
 *
 * The fixtures below are test-only and are never exported from the package.
 */

import { describe, expect, it } from "vitest";

import {
  FrameClockError,
  type FrameClock,
  type FrameClockConfig,
  validateFrameClockConfig,
} from "./contract.js";
import { checkFrameClockConformance, runFrameClockConformanceSuite } from "./conformance.js";

const VALID_CONFIG: FrameClockConfig = Object.freeze({
  fps: 30,
  durationInFrames: 90,
  width: 1920,
  height: 1080,
});

interface ProbeableFrameClock extends FrameClock {
  probe(): number;
}

function assertInRange(config: FrameClockConfig, frame: number): void {
  if (!Number.isInteger(frame) || frame < 0 || frame >= config.durationInFrames) {
    throw new FrameClockError(
      "FRAME_CLOCK_OUT_OF_RANGE",
      `frame ${frame} is outside [0, ${config.durationInFrames})`,
      frame,
    );
  }
}

/** A conforming reference clock: pure f(t), stateless seek, structured rejection. */
function createReferenceClock(config: FrameClockConfig = VALID_CONFIG): ProbeableFrameClock {
  let current = -1;
  return {
    config,
    frameToTime(frame) {
      return frame / config.fps;
    },
    seekFrame(frame) {
      assertInRange(config, frame);
      current = frame;
    },
    probe() {
      return current;
    },
  };
}

/** Violating fixture: seek state accumulates across calls → order-dependent. */
function createAccumulatingClock(config: FrameClockConfig = VALID_CONFIG): ProbeableFrameClock {
  let current = 0;
  let previous = 0;
  return {
    config,
    frameToTime(frame) {
      return frame / config.fps;
    },
    seekFrame(frame) {
      assertInRange(config, frame);
      current = previous + frame;
      previous = frame;
    },
    probe() {
      return current;
    },
  };
}

/** Violating fixture: reads `Date.now()` inside `seekFrame`. */
function createWallClockClock(config: FrameClockConfig = VALID_CONFIG): ProbeableFrameClock {
  let current = -1;
  return {
    config,
    frameToTime(frame) {
      return frame / config.fps;
    },
    seekFrame(frame) {
      assertInRange(config, frame);
      current = frame + (Date.now() % 7);
    },
    probe() {
      return current;
    },
  };
}

/**
 * Violating fixture: rejects only `-1` and `durationInFrames`, silently accepts
 * fractional (`2.5`), `NaN` and `Infinity` frames. The frozen contract requires
 * every non-addressable frame to be rejected, so the conformance suite must
 * report these as violations.
 */
function createLooseRangeClock(config: FrameClockConfig = VALID_CONFIG): ProbeableFrameClock {
  let current = 0;
  return {
    config,
    frameToTime(frame) {
      return frame / config.fps;
    },
    seekFrame(frame) {
      if (frame === -1 || frame === config.durationInFrames) {
        throw new FrameClockError(
          "FRAME_CLOCK_OUT_OF_RANGE",
          `frame ${frame} is outside [0, ${config.durationInFrames})`,
          frame,
        );
      }
      current = frame;
    },
    probe() {
      return current;
    },
  };
}

/**
 * Violating fixture: reads `Date.now()` only at frame 5, i.e. outside the
 * frame clock's sample window `{0, 5, lastFrame}` was originally limited to
 * `{0, lastFrame}`. A probe that only seeks frame 0 and the last frame would
 * miss this.
 */
function createSelectiveWallClockClock(
  config: FrameClockConfig = VALID_CONFIG,
): ProbeableFrameClock {
  let current = -1;
  return {
    config,
    frameToTime(frame) {
      return frame / config.fps;
    },
    seekFrame(frame) {
      assertInRange(config, frame);
      current = frame === 5 ? frame + (Date.now() % 7) : frame;
    },
    probe() {
      return current;
    },
  };
}

/** Violating fixture: reads wall-clock time through `new Date()` instead of `Date.now()`. */
function createNewDateClock(config: FrameClockConfig = VALID_CONFIG): ProbeableFrameClock {
  let current = -1;
  return {
    config,
    frameToTime(frame) {
      return frame / config.fps;
    },
    seekFrame(frame) {
      assertInRange(config, frame);
      current = frame + (new Date().getTime() % 7);
    },
    probe() {
      return current;
    },
  };
}

/**
 * Violating fixture: dereferences `requestAnimationFrame`, which is unavailable in a
 * non-browser (node) environment, so `seekFrame(0)` throws a `ReferenceError`. The
 * conformance suite must report this as an environment-assumption finding instead of
 * letting the exception escape and crash the suite.
 */
function createRafReferenceErrorClock(config: FrameClockConfig = VALID_CONFIG): FrameClock {
  return {
    config,
    frameToTime(frame) {
      return frame / config.fps;
    },
    seekFrame(frame) {
      assertInRange(config, frame);
      if (frame === 0) {
        throw new ReferenceError("requestAnimationFrame is not defined");
      }
    },
  };
}

/**
 * Violating fixture: nondeterministic-in-frame `frameToTime` that is not strictly
 * increasing. Kept pure and correct at frame 0 and the last frame so the only
 * invariant it violates is monotonicity.
 */
function createNonMonotonicTimeClock(config: FrameClockConfig = VALID_CONFIG): FrameClock {
  const lastFrame = config.durationInFrames - 1;
  return {
    config,
    frameToTime(frame) {
      return frame === 1 ? lastFrame / config.fps : frame / config.fps;
    },
    seekFrame(frame) {
      assertInRange(config, frame);
    },
  };
}

const probe = (clock: FrameClock): unknown => (clock as ProbeableFrameClock).probe();

// The suite itself must pass against the conforming reference fixture.
runFrameClockConformanceSuite(() => createReferenceClock(), {
  name: "reference fixture conforms to the Frame Clock Contract",
  probe,
});

describe("validateFrameClockConfig", () => {
  it("accepts a valid config and returns it", () => {
    expect(validateFrameClockConfig(VALID_CONFIG)).toBe(VALID_CONFIG);
  });

  it("rejects a negative fps", () => {
    expect(() => validateFrameClockConfig({ ...VALID_CONFIG, fps: -1 })).toThrow(FrameClockError);
  });

  it("rejects a non-integer fps", () => {
    expect(() => validateFrameClockConfig({ ...VALID_CONFIG, fps: 2.5 })).toThrow(FrameClockError);
  });

  it("rejects an Infinity durationInFrames", () => {
    expect(() => validateFrameClockConfig({ ...VALID_CONFIG, durationInFrames: Infinity })).toThrow(
      FrameClockError,
    );
  });

  it("rejects a zero width", () => {
    expect(() => validateFrameClockConfig({ ...VALID_CONFIG, width: 0 })).toThrow(FrameClockError);
  });

  it("carries the FRAME_CLOCK_INVALID_CONFIG code", () => {
    try {
      validateFrameClockConfig({ ...VALID_CONFIG, fps: -1 });
      throw new Error("expected validateFrameClockConfig to throw");
    } catch (error) {
      expect(error).toBeInstanceOf(FrameClockError);
      expect((error as FrameClockError).code).toBe("FRAME_CLOCK_INVALID_CONFIG");
    }
  });
});

describe("FrameClock.frameToTime", () => {
  it("returns t = frame / fps for frame 0 and frame 29", () => {
    const clock = createReferenceClock();
    expect(clock.frameToTime(0)).toBe(0);
    expect(clock.frameToTime(29)).toBe(29 / 30);
  });

  it("is a pure function of frame (same input, same output on every call)", () => {
    const clock = createReferenceClock();
    expect(clock.frameToTime(29)).toBe(clock.frameToTime(29));
    expect(clock.frameToTime(0)).toBe(clock.frameToTime(0));
  });

  it("is strictly increasing across three increasing frames", () => {
    const clock = createReferenceClock();
    const zero = clock.frameToTime(0);
    const one = clock.frameToTime(1);
    const last = clock.frameToTime(VALID_CONFIG.durationInFrames - 1);
    expect(one).toBeGreaterThan(zero);
    expect(last).toBeGreaterThan(one);
  });

  it("returns identical values across independent instances for the same frame", () => {
    const first = createReferenceClock();
    const second = createReferenceClock();
    for (const frame of [0, 1, 5, VALID_CONFIG.durationInFrames - 1]) {
      expect(second.frameToTime(frame)).toBe(first.frameToTime(frame));
    }
  });
});

describe("FrameClock.seekFrame range rejection", () => {
  it("rejects frames below 0 and at/above durationInFrames with a structured error", () => {
    const clock = createReferenceClock();
    expect(() => clock.seekFrame(-1)).toThrow(FrameClockError);
    expect(() => clock.seekFrame(VALID_CONFIG.durationInFrames)).toThrow(FrameClockError);
  });
});

describe("checkFrameClockConformance meta-behaviour", () => {
  it("reports no findings for the conforming reference fixture", async () => {
    const findings = await checkFrameClockConformance(createReferenceClock(), { probe });
    expect(findings).toEqual([]);
  });

  it("detects a fixture that reads wall-clock time inside seekFrame", async () => {
    const findings = await checkFrameClockConformance(createWallClockClock());
    expect(findings.map((finding) => finding.id)).toContain("no-wall-clock");
  });

  it("detects a fixture whose seek state depends on call order", async () => {
    const findings = await checkFrameClockConformance(createAccumulatingClock(), { probe });
    expect(findings.map((finding) => finding.id)).toContain("seek-order-reproducible");
  });

  it("detects a fixture that accepts fractional, NaN and Infinity frames", async () => {
    const ids = (await checkFrameClockConformance(createLooseRangeClock())).map(
      (finding) => finding.id,
    );
    expect(ids).toContain("out-of-range-rejected-fractional");
    expect(ids).toContain("out-of-range-rejected-nan");
    expect(ids).toContain("out-of-range-rejected-infinite");
  });

  it("detects a selective wall-clock read outside the frame 0 / last frame window", async () => {
    const ids = (await checkFrameClockConformance(createSelectiveWallClockClock())).map(
      (finding) => finding.id,
    );
    expect(ids).toContain("no-wall-clock");
  });

  it("detects wall-clock access through the Date constructor", async () => {
    const ids = (await checkFrameClockConformance(createNewDateClock())).map(
      (finding) => finding.id,
    );
    expect(ids).toContain("no-wall-clock");
  });

  it("reports an environment-assumption finding when a seek dereferences an unavailable global", async () => {
    const findings = await checkFrameClockConformance(createRafReferenceErrorClock());
    expect(findings.map((finding) => finding.id)).toContain("environment-assumption");
  });

  it("detects a non-monotonic frameToTime", async () => {
    const ids = (await checkFrameClockConformance(createNonMonotonicTimeClock())).map(
      (finding) => finding.id,
    );
    expect(ids).toContain("frame-to-time-monotonic");
  });

  it("accepts arbitrary-order re-seeking for the reference fixture", async () => {
    const clock = createReferenceClock();
    await clock.seekFrame(5);
    expect(clock.probe()).toBe(5);
    await clock.seekFrame(0);
    expect(clock.probe()).toBe(0);
    await clock.seekFrame(5);
    expect(clock.probe()).toBe(5);
  });
});
