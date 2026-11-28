// M6-01 `@motion/export-ffmpeg/bgm-ducking` tests.
//
// Pins:
//   - overlapping/adjacent speech windows merge cleanly;
//   - the FFmpeg volume expression is deterministic and exact;
//   - ducking reaches -12 dB during speech and restores 15 frames after it;
//   - empty/silence-only narration is a constant gain;
//   - invalid options fail closed.

import { describe, expect, it } from "vitest";

import { buildBgmAutoDuckingFilter, normalizeSpeechWindows } from "./bgm-ducking.js";

describe("normalizeSpeechWindows", () => {
  it("sorts and merges overlapping windows", () => {
    expect(
      normalizeSpeechWindows([
        { startMs: 500, endMs: 1500 },
        { startMs: 0, endMs: 1000 },
      ]),
    ).toEqual([{ startMs: 0, endMs: 1500 }]);
  });

  it("merges adjacent (touching) windows", () => {
    expect(
      normalizeSpeechWindows([
        { startMs: 0, endMs: 100 },
        { startMs: 100, endMs: 200 },
      ]),
    ).toEqual([{ startMs: 0, endMs: 200 }]);
  });

  it("keeps separated windows apart unless mergeGapMs bridges them", () => {
    const windows = [
      { startMs: 0, endMs: 100 },
      { startMs: 200, endMs: 300 },
    ];
    expect(normalizeSpeechWindows(windows)).toEqual(windows);
    expect(normalizeSpeechWindows(windows, { mergeGapMs: 100 })).toEqual([
      { startMs: 0, endMs: 300 },
    ]);
  });

  it("drops zero-length windows", () => {
    expect(
      normalizeSpeechWindows([
        { startMs: 100, endMs: 100 },
        { startMs: 200, endMs: 300 },
      ]),
    ).toEqual([{ startMs: 200, endMs: 300 }]);
  });

  it("fails closed on malformed windows", () => {
    expect(() => normalizeSpeechWindows([{ startMs: 100, endMs: 0 }])).toThrow(RangeError);
    expect(() => normalizeSpeechWindows([{ startMs: -1, endMs: 10 }])).toThrow(RangeError);
    expect(() => normalizeSpeechWindows([{ startMs: 0, endMs: Number.NaN }])).toThrow(RangeError);
  });
});

describe("buildBgmAutoDuckingFilter", () => {
  it("returns a constant base gain for no speech", () => {
    const result = buildBgmAutoDuckingFilter([]);
    expect(result.expression).toBe("1.000000");
    expect(result.filter).toBe("volume=volume='1.000000':eval=frame");
    expect(result.keyframes).toHaveLength(1);
    expect(result.keyframes[0]).toMatchObject({ frame: 0, gainDb: 0, phase: "base" });
    expect(result.speechWindows).toEqual([]);
  });

  it("treats silence-only windows as no speech", () => {
    expect(buildBgmAutoDuckingFilter([{ startMs: 500, endMs: 500 }]).filter).toBe(
      "volume=volume='1.000000':eval=frame",
    );
  });

  it("emits an exact deterministic piecewise volume expression", () => {
    const result = buildBgmAutoDuckingFilter([{ startMs: 1000, endMs: 2000 }], {
      fps: 10,
      attackFrames: 1,
      releaseFrames: 2,
    });

    const expectedExpression =
      "if(lt(t,0.900000),1.000000," +
      "if(lt(t,1.000000),1.000000+(0.251189-1.000000)*(t-0.900000)/(1.000000-0.900000)," +
      "if(lt(t,2.000000),0.251189," +
      "if(lt(t,2.200000),0.251189+(1.000000-0.251189)*(t-2.000000)/(2.200000-2.000000)," +
      "1.000000))))";

    expect(result.expression).toBe(expectedExpression);
    expect(result.filter).toBe(`volume=volume='${expectedExpression}':eval=frame`);
    expect(result.keyframes.map((keyframe) => keyframe.frame)).toEqual([0, 9, 10, 20, 22]);
    expect(result.keyframes.map((keyframe) => keyframe.phase)).toEqual([
      "base",
      "attack",
      "duck",
      "duck",
      "base",
    ]);
    expect(result.keyframes[2]?.gainDb).toBeCloseTo(-12, 6);
    expect(result.keyframes[0]?.gainDb).toBeCloseTo(0, 10);
  });

  it("ducks during speech and restores releaseFrames after it ends", () => {
    const result = buildBgmAutoDuckingFilter([{ startMs: 1000, endMs: 2000 }]);
    expect(result.fps).toBe(30);
    expect(result.attackFrames).toBe(4);
    expect(result.releaseFrames).toBe(15);

    const frame60 = result.keyframes.find((keyframe) => keyframe.frame === 60);
    expect(frame60?.phase).toBe("duck");
    expect(frame60?.gainDb).toBeCloseTo(-12, 6);

    // 2000 ms speech end + 15 frames @30fps = 2500 ms = frame 75.
    const last = result.keyframes[result.keyframes.length - 1];
    expect(last?.frame).toBe(75);
    expect(last?.gainDb).toBeCloseTo(0, 10);
    expect(last?.phase).toBe("base");
  });

  it("merges overlapping speech into one duck region", () => {
    const result = buildBgmAutoDuckingFilter([
      { startMs: 0, endMs: 1000 },
      { startMs: 500, endMs: 1500 },
    ]);
    expect(result.speechWindows).toEqual([{ startMs: 0, endMs: 1500 }]);
    const duckKeyframes = result.keyframes.filter((keyframe) => keyframe.phase === "duck");
    expect(duckKeyframes.length).toBeGreaterThan(0);
    for (const keyframe of duckKeyframes) expect(keyframe.gainDb).toBeCloseTo(-12, 6);
  });

  it("supports a non-zero base gain", () => {
    const result = buildBgmAutoDuckingFilter([], { baseGainDb: -3 });
    expect(result.expression).toBe("0.707946");
    expect(result.keyframes[0]?.gainDb).toBe(-3);
  });

  it("is deterministic across repeated calls", () => {
    const windows = [
      { startMs: 250, endMs: 750 },
      { startMs: 1000, endMs: 1600 },
    ];
    expect(buildBgmAutoDuckingFilter(windows, { fps: 24 })).toEqual(
      buildBgmAutoDuckingFilter(windows, { fps: 24 }),
    );
  });

  it("produces balanced parentheses in the expression", () => {
    const { expression } = buildBgmAutoDuckingFilter([{ startMs: 0, endMs: 1000 }]);
    let depth = 0;
    for (const char of expression) {
      if (char === "(") depth += 1;
      if (char === ")") depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
  });

  it("fails closed on invalid options", () => {
    expect(() => buildBgmAutoDuckingFilter([], { fps: 0 })).toThrow(RangeError);
    expect(() => buildBgmAutoDuckingFilter([], { attackFrames: -1 })).toThrow(RangeError);
    expect(() => buildBgmAutoDuckingFilter([], { releaseFrames: 1.5 })).toThrow(RangeError);
    expect(() => buildBgmAutoDuckingFilter([], { duckDb: -200 })).toThrow(RangeError);
    expect(() => buildBgmAutoDuckingFilter([], { baseGainDb: -20, duckDb: -12 })).toThrow(
      RangeError,
    );
  });
});
