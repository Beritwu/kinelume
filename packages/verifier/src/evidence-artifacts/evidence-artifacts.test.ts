// FP13-inspection-evidence-artifacts — pure generator unit tests.
//
// Everything here is pure (no kinocut, no media, no process); the real-kinocut
// proof lives in @motion/export-ffmpeg's gated integration suite.
import { describe, expect, it } from "vitest";

import {
  composeStrip,
  composeTrackedCrop,
  countWords,
  cropImage,
  deriveReadingTime,
  exportReadingTimeLayoutBoxes,
  overlayBbox,
  type RgbaImage,
} from "./index.js";

/** Build a solid-colour RGBA image. */
function solid(width: number, height: number, color: readonly [number, number, number, number]): RgbaImage {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = color[0];
    rgba[i * 4 + 1] = color[1];
    rgba[i * 4 + 2] = color[2];
    rgba[i * 4 + 3] = color[3];
  }
  return { width, height, rgba };
}

/** Build an image where every pixel encodes (x, y) so a copy is verifiable. */
function coordinates(width: number, height: number): RgbaImage {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      rgba[offset] = x;
      rgba[offset + 1] = y;
      rgba[offset + 2] = 7;
      rgba[offset + 3] = 255;
    }
  }
  return { width, height, rgba };
}

function pixel(image: RgbaImage, x: number, y: number): number[] {
  const offset = (y * image.width + x) * 4;
  return [image.rgba[offset]!, image.rgba[offset + 1]!, image.rgba[offset + 2]!, image.rgba[offset + 3]!];
}

describe("cropImage", () => {
  it("returns exactly the box dimensions with the matching source pixels", () => {
    const source = coordinates(8, 6);
    const crop = cropImage(source, { x: 2, y: 1, width: 4, height: 3 });
    expect(crop.width).toBe(4);
    expect(crop.height).toBe(3);
    expect(pixel(crop, 0, 0)).toEqual([2, 1, 7, 255]);
    expect(pixel(crop, 3, 2)).toEqual([5, 3, 7, 255]);
  });

  it("refuses a box that leaves the frame", () => {
    const source = solid(4, 4, [10, 20, 30, 255]);
    expect(() => cropImage(source, { x: 3, y: 0, width: 4, height: 2 })).toThrow(/leaves the/);
  });
});

describe("composeStrip", () => {
  it("lays frames horizontally with a gap and keeps per-frame pixels", () => {
    const a = solid(3, 2, [255, 0, 0, 255]);
    const b = solid(2, 4, [0, 255, 0, 255]);
    const strip = composeStrip([a, b], { direction: "horizontal", gapPixels: 1 });
    expect(strip.width).toBe(3 + 1 + 2);
    expect(strip.height).toBe(4);
    expect(pixel(strip, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixel(strip, 3, 0)).toEqual([0, 0, 0, 255]);
    expect(pixel(strip, 4, 3)).toEqual([0, 255, 0, 255]);
  });

  it("lays frames vertically", () => {
    const strip = composeStrip([solid(2, 2, [1, 2, 3, 255]), solid(2, 2, [4, 5, 6, 255])], {
      direction: "vertical",
    });
    expect(strip.width).toBe(2);
    expect(strip.height).toBe(4);
    expect(pixel(strip, 0, 3)).toEqual([4, 5, 6, 255]);
  });

  it("requires at least one frame", () => {
    expect(() => composeStrip([])).toThrow(/at least one frame/);
  });
});

describe("composeTrackedCrop", () => {
  it("applies the same region to every frame in the interval", () => {
    const frames = [coordinates(6, 4), coordinates(6, 4), coordinates(6, 4)];
    const tracked = composeTrackedCrop(frames, { x: 1, y: 1, width: 2, height: 2 });
    expect(tracked.width).toBe(6);
    expect(tracked.height).toBe(2);
    // second tile starts at x = 2, and each tile's (0,0) is source (1,1)
    expect(pixel(tracked, 2, 0)).toEqual([1, 1, 7, 255]);
  });

  it("refuses when a frame cannot contain the tracked box", () => {
    const frames = [solid(6, 4, [1, 1, 1, 255]), solid(2, 2, [1, 1, 1, 255])];
    expect(() => composeTrackedCrop(frames, { x: 1, y: 1, width: 3, height: 3 })).toThrow(
      /tracked crop frame 1/,
    );
  });
});

describe("overlayBbox", () => {
  it("draws the outline, leaves the interior, and does not mutate the source", () => {
    const source = solid(5, 5, [10, 10, 10, 255]);
    const outlined = overlayBbox(source, { x: 1, y: 1, width: 3, height: 3 }, {
      color: [255, 0, 0, 255],
      thicknessPixels: 1,
    });
    expect(pixel(outlined, 1, 1)).toEqual([255, 0, 0, 255]);
    expect(pixel(outlined, 3, 3)).toEqual([255, 0, 0, 255]);
    expect(pixel(outlined, 2, 2)).toEqual([10, 10, 10, 255]);
    expect(pixel(source, 1, 1)).toEqual([10, 10, 10, 255]);
  });

  it("refuses a box that leaves the frame", () => {
    const source = solid(4, 4, [1, 1, 1, 255]);
    expect(() => overlayBbox(source, { x: 2, y: 2, width: 4, height: 1 })).toThrow(/leaves the/);
  });
});

describe("reading time", () => {
  it("counts whitespace-separated words", () => {
    expect(countWords("  hello   world  ")).toBe(2);
    expect(countWords("")).toBe(0);
    expect(countWords("   ")).toBe(0);
  });

  it("is stable on fixed text and flags adequacy deterministically", () => {
    const boxes = [
      { text: "one two three four", startFrame: 0, endFrame: 30 },
      { text: "a much longer sentence with many many words here now", startFrame: 30, endFrame: 35 },
    ];
    const first = deriveReadingTime(boxes, { fps: 30, wordsPerMinute: 200 });
    const second = deriveReadingTime(boxes, { fps: 30, wordsPerMinute: 200 });
    expect(first).toEqual(second);
    expect(first.totalWords).toBe(4 + 10);
    // 4 words at 200 wpm need 1.2 s; on screen for 1.0 s → not adequate.
    expect(first.segments[0]?.adequate).toBe(false);
    expect(first.segments[0]?.requiredSeconds).toBeCloseTo(1.2, 10);
    expect(first.segments[1]?.adequate).toBe(false);
  });

  it("refuses an invalid frame range", () => {
    expect(() =>
      deriveReadingTime([{ text: "x", startFrame: 5, endFrame: 5 }], { fps: 30 }),
    ).toThrow(RangeError);
    expect(() => deriveReadingTime([], { fps: 0 })).toThrow(RangeError);
  });

  it("exports layout boxes from host frame-render metadata (geometric fields dropped)", () => {
    const boxes = exportReadingTimeLayoutBoxes([
      { text: "hello world", startFrame: 0, endFrame: 30, x: 12, y: 40, width: 200, height: 60 },
    ]);
    expect(boxes).toEqual([{ text: "hello world", startFrame: 0, endFrame: 30 }]);
    // The exported boxes feed deriveReadingTime unchanged.
    expect(deriveReadingTime(boxes, { fps: 30 }).totalWords).toBe(2);
  });

  it("refuses host metadata with malformed geometry", () => {
    expect(() =>
      exportReadingTimeLayoutBoxes([
        { text: "x", startFrame: 0, endFrame: 30, x: -1, y: 0, width: 4, height: 4 },
      ]),
    ).toThrow(RangeError);
  });
});
