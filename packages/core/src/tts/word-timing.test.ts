// M6-01 — word-level timing & `@word:` cue resolution tests.
//
// Pins:
//   - estimated alignment is deterministic and honestly tagged;
//   - real engine timings win and are tagged `tts-native`;
//   - index and substring cues resolve with a 2-frame visual lead, clamped >= 0;
//   - narration-derived shot durations include padding and never under-budget.

import { describe, expect, it } from "vitest";

import {
  WordTimingError,
  buildWordTimingTrack,
  deriveShotDurationFromNarration,
  resolveWordCueFrame,
} from "./word-timing.js";

describe("buildWordTimingTrack", () => {
  it("aligns spoken tokens deterministically with estimated-alignment honesty", () => {
    const track = buildWordTimingTrack({
      text: "缩短视频",
      locale: "zh",
      fps: 30,
      totalDurationMs: 1000,
    });
    expect(track.source).toBe("estimated-alignment");
    expect(track.fps).toBe(30);
    expect(track.totalDurationMs).toBe(1000);
    expect(track.words.map((word) => word.text)).toEqual(["缩", "短", "视", "频"]);
    expect(track.words.map((word) => [word.startFrame, word.endFrame])).toEqual([
      [0, 8],
      [8, 15],
      [15, 23],
      [23, 30],
    ]);
  });

  it("prefers real engine timings and tags the track tts-native", () => {
    const track = buildWordTimingTrack({
      text: "hello world",
      locale: "en",
      fps: 30,
      totalDurationMs: 1200,
      nativeTimings: [
        { text: "hello", startMs: 0, endMs: 500 },
        { text: "world", startMs: 500, endMs: 1200 },
      ],
    });
    expect(track.source).toBe("tts-native");
    expect(track.words.map((word) => [word.startFrame, word.endFrame])).toEqual([
      [0, 15],
      [15, 36],
    ]);
  });

  it("estimates the duration when none is supplied", () => {
    const track = buildWordTimingTrack({ text: "hello world", locale: "en", fps: 30 });
    expect(track.source).toBe("estimated-alignment");
    expect(track.totalDurationMs).toBeCloseTo((2 / 2.7) * 1000, 6);
  });

  it("returns an empty track for empty narration", () => {
    const track = buildWordTimingTrack({ text: "", locale: "zh", fps: 30 });
    expect(track.words).toEqual([]);
    expect(track.totalDurationMs).toBe(0);
  });

  it("fails closed on malformed or out-of-order native timings", () => {
    expect(() =>
      buildWordTimingTrack({
        text: "a b",
        locale: "en",
        fps: 30,
        nativeTimings: [
          { text: "a", startMs: 100, endMs: 200 },
          { text: "b", startMs: 150, endMs: 300 },
        ],
      }),
    ).toThrow(WordTimingError);
  });

  it("fails closed when native timings exceed the declared duration", () => {
    expect(() =>
      buildWordTimingTrack({
        text: "a",
        locale: "en",
        fps: 30,
        totalDurationMs: 100,
        nativeTimings: [{ text: "a", startMs: 0, endMs: 200 }],
      }),
    ).toThrow(WordTimingError);
  });
});

describe("resolveWordCueFrame", () => {
  const track = buildWordTimingTrack({
    text: "缩短视频",
    locale: "zh",
    fps: 30,
    totalDurationMs: 1000,
  });

  it("resolves an index cue with a 2-frame visual lead", () => {
    expect(resolveWordCueFrame(track, "@word:0")).toBe(0);
    expect(resolveWordCueFrame(track, "@word:1")).toBe(6);
  });

  it("resolves a substring cue across tokens", () => {
    expect(resolveWordCueFrame(track, "@word:短")).toBe(6);
    expect(resolveWordCueFrame(track, "@word:缩短")).toBe(0);
    expect(resolveWordCueFrame(track, "@word:视频")).toBe(13);
  });

  it("clamps the start frame to >= 0", () => {
    expect(resolveWordCueFrame(track, "@word:0", 10)).toBe(0);
  });

  it("honours an explicit lead of zero", () => {
    expect(resolveWordCueFrame(track, "@word:1", 0)).toBe(8);
  });

  it("rejects malformed cues", () => {
    expect(() => resolveWordCueFrame(track, "word:0")).toThrow(WordTimingError);
    expect(() => resolveWordCueFrame(track, "@word:")).toThrow(WordTimingError);
    expect(() => resolveWordCueFrame(track, "@word:-1")).toThrow(WordTimingError);
    expect(() => resolveWordCueFrame(track, "@word:0@word:1")).toThrow(WordTimingError);
  });

  it("rejects out-of-range indexes and missing substrings", () => {
    expect(() => resolveWordCueFrame(track, "@word:99")).toThrow(WordTimingError);
    expect(() => resolveWordCueFrame(track, "@word:不存在")).toThrow(WordTimingError);
  });
});

describe("deriveShotDurationFromNarration", () => {
  it("adds [lead, tail] padding to the speech duration", () => {
    expect(
      deriveShotDurationFromNarration(
        { text: "缩短视频", locale: "zh", totalDurationMs: 1000 },
        [2, 3],
        30,
      ),
    ).toBe(35);
  });

  it("treats a numeric padding as uniform lead/tail", () => {
    expect(
      deriveShotDurationFromNarration(
        { text: "缩短视频", locale: "zh", totalDurationMs: 1000 },
        2,
        30,
      ),
    ).toBe(34);
  });

  it("uses the locale estimate and never under-budgets", () => {
    expect(deriveShotDurationFromNarration({ text: "hello world", locale: "en" }, 0, 30)).toBe(23);
  });

  it("accepts a bare narration string as Mandarin", () => {
    expect(deriveShotDurationFromNarration("缩短视频", [0, 0], 30)).toBe(30);
  });
});
