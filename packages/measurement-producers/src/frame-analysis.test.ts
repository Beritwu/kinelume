// FP12-measurement-producers — pure frame-analysis tests (no kinocut, no I/O).
//
// Covers node §10: a deliberately black span and a deliberate duplicate span and
// a deliberate flash are detected from a decoded frame sequence; the raw luma
// series is always emitted so the spans are re-derivable.
import { describe, expect, it } from "vitest";

import {
  FRAME_ANALYSIS_DEFAULTS,
  analyzeMeasuredFrames,
  detectBlackSpans,
  detectDuplicateSpans,
  detectFlashEvents,
  flashRatePerSecond,
  lumaSpread,
  meanFrameLuminance,
  spansToTimeSegments,
  type MeasuredFrame,
} from "./index.js";

const FRAME_RATE = { numerator: 25, denominator: 1 } as const;

function frame(luma: number, hash: string): MeasuredFrame {
  return { luma, hash };
}

describe("FP12 frame-analysis (pure)", () => {
  it("meanFrameLuminance of a solid black RGBA frame is 0 and of white is 1", () => {
    const black = new Uint8Array(4 * 4 * 4); // 4x4 black (all zero)
    expect(meanFrameLuminance(black)).toBe(0);
    const white = new Uint8Array(4 * 4 * 4).fill(255);
    expect(meanFrameLuminance(white)).toBeCloseTo(1, 6);
  });

  it("detects a deliberately black span and leaves non-black frames unspanned", () => {
    const lumas = [0.5, 0.06, 0.05, 0.04, 0.5, 0.6];
    expect(detectBlackSpans(lumas)).toEqual([{ startFrame: 1, endFrame: 3 }]);
  });

  it("detects an adjacent-identical (duplicate) frame span by content hash", () => {
    const hashes = ["a", "b", "b", "b", "c", "c"];
    expect(detectDuplicateSpans(hashes)).toEqual([
      { startFrame: 1, endFrame: 3 },
      { startFrame: 4, endFrame: 5 },
    ]);
  });

  it("detects a luminance flash event across a high-delta transition", () => {
    const lumas = [0.2, 0.2, 0.9, 0.9];
    const events = detectFlashEvents(lumas);
    expect(events).toHaveLength(1);
    expect(events[0]!.frame).toBe(2);
    expect(events[0]!.lumaDelta).toBeCloseTo(0.7, 6);
    expect(events[0]!.fromLuma).toBe(0.2);
    expect(events[0]!.toLuma).toBe(0.9);
  });

  it("computes the flash rate per second from the event count and duration", () => {
    const events = detectFlashEvents([0.2, 0.9, 0.2, 0.9]);
    // 3 events (0.2->0.9, 0.9->0.2, 0.2->0.9) over 4 frames at 25 fps = 0.16 s -> 18.75 events/s.
    expect(events).toHaveLength(3);
    expect(flashRatePerSecond(events, 4, FRAME_RATE)).toBeCloseTo(18.75, 6);
  });

  it("computes the luma spread and converts spans to time segments", () => {
    expect(lumaSpread([0.1, 0.7, 0.4])).toBeCloseTo(0.6, 6);
    expect(spansToTimeSegments([{ startFrame: 25, endFrame: 49 }], FRAME_RATE)).toEqual([
      { startSeconds: 1, endSeconds: 2 },
    ]);
  });

  it("analyzeMeasuredFrames (the fixture shape) yields black, duplicate and flash facts together", () => {
    // 8 frames at 25 fps: frames 0-1 black; frame 2 a bright cut (flash); frames
    // 3-7 identical mid-grey (duplicate span); all measurable together.
    const frames: MeasuredFrame[] = [
      frame(0.06, "sha256:black"),
      frame(0.06, "sha256:black"),
      frame(0.92, "sha256:flash"),
      frame(0.5, "sha256:mid"),
      frame(0.5, "sha256:mid"),
      frame(0.5, "sha256:mid"),
      frame(0.5, "sha256:mid"),
      frame(0.5, "sha256:mid"),
    ];
    const result = analyzeMeasuredFrames(frames, FRAME_RATE);

    expect(result.lumaSeries).toHaveLength(8);
    expect(result.blackSpans).toEqual([{ startFrame: 0, endFrame: 1 }]);
    expect(result.duplicateSpans).toEqual([
      { startFrame: 0, endFrame: 1 },
      { startFrame: 3, endFrame: 7 },
    ]);
    expect(result.flashEvents.map((event) => event.frame)).toEqual([2]);
    expect(result.lumaSpread).toBeCloseTo(0.86, 6);
  });

  it("emits no spurious spans for a clean, all-different sequence", () => {
    const frames = [0.2, 0.3, 0.5, 0.7, 0.9].map((luma, index) => frame(luma, `h${index}`));
    const result = analyzeMeasuredFrames(frames, FRAME_RATE);
    expect(result.blackSpans).toEqual([]);
    expect(result.duplicateSpans).toEqual([]);
    expect(result.flashEvents).toEqual([]);
  });

  it("the fixed black/flash constants are exported and dataless (never gate thresholds)", () => {
    expect(FRAME_ANALYSIS_DEFAULTS.blackLumaMax).toBeCloseTo(0.1, 6);
    expect(FRAME_ANALYSIS_DEFAULTS.flashLumaDeltaMin).toBeCloseTo(0.5, 6);
  });
});
