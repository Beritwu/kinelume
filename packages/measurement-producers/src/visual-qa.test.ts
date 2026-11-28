import { describe, expect, it } from "vitest";

import {
  VISUAL_QA_GRID_HEIGHT,
  VISUAL_QA_GRID_WIDTH,
  analyzeMotionQa,
  analyzeMotionQaGrids,
  auditRestFrameLayoutBoxes,
  buildVisualQaRepairHints,
  downsampleGrayscale96x54,
  measurePosterFrameDensity,
  type RestFrameLayoutBox,
} from "./visual-qa.js";

const FPS_30 = { numerator: 30, denominator: 1 } as const;

function solidGrid(val: number): Uint8Array {
  const buf = new Uint8Array(VISUAL_QA_GRID_WIDTH * VISUAL_QA_GRID_HEIGHT);
  buf.fill(val);
  return buf;
}

function stripeGrid(phase: number): Uint8Array {
  const buf = new Uint8Array(VISUAL_QA_GRID_WIDTH * VISUAL_QA_GRID_HEIGHT);
  for (let y = 0; y < VISUAL_QA_GRID_HEIGHT; y += 1) {
    for (let x = 0; x < VISUAL_QA_GRID_WIDTH; x += 1) {
      buf[y * VISUAL_QA_GRID_WIDTH + x] = (x + y + phase) % 16 < 8 ? 220 : 25;
    }
  }
  return buf;
}

describe("Stage 1 — Deterministic Visual QA Probes", () => {
  it("downsamples RGBA8 frames deterministically using BT.709 luminance", () => {
    const w = 192;
    const h = 108;
    const rgba = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i += 1) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = 0;
      rgba[i * 4 + 2] = 0;
      rgba[i * 4 + 3] = 255;
    }
    const grid = downsampleGrayscale96x54(rgba, w, h);
    expect(grid.length).toBe(VISUAL_QA_GRID_WIDTH * VISUAL_QA_GRID_HEIGHT);
    // 0.2126 * 255 = 54.213 -> 54
    expect(grid[0]).toBe(54);
    expect(grid[grid.length - 1]).toBe(54);
  });

  it("detects a single-frame pop without false-positiving on a real hard cut", () => {
    // 10 frames of dark scene, frame 3 pops to white and snaps back, frame 7 hard-cuts to bright scene
    const grids: Uint8Array[] = [];
    for (let i = 0; i < 12; i += 1) {
      if (i === 3) grids.push(solidGrid(240));
      else if (i >= 7) grids.push(solidGrid(200));
      else grids.push(solidGrid(20));
    }
    const result = analyzeMotionQaGrids(grids, FPS_30);
    expect(result.pops).toHaveLength(1);
    expect(result.pops[0]?.frame).toBe(3);
    expect(result.pops[0]?.jump).toBeGreaterThan(200);
    expect(result.pops[0]?.aroundDiff).toBe(0);
  });

  it("detects dead motion stretches >= 1.2s and flags flat openings on >= 6s clips", () => {
    // 7 seconds (210 frames) completely static dark frame
    const staticGrids = Array.from({ length: 210 }, () => solidGrid(15));
    const staticResult = analyzeMotionQaGrids(staticGrids, FPS_30);
    expect(staticResult.deadSpans).toHaveLength(1);
    expect(staticResult.deadSpans[0]?.durationSeconds).toBeGreaterThanOrEqual(6.5);
    expect(staticResult.isFlatOpening).toBe(true);
    expect(staticResult.poster?.isEmptyPoster).toBe(true);

    // 7 seconds (210 frames) with animated moving stripes
    const livelyGrids = Array.from({ length: 210 }, (_, i) => stripeGrid(i));
    const livelyResult = analyzeMotionQaGrids(livelyGrids, FPS_30);
    expect(livelyResult.deadSpans).toHaveLength(0);
    expect(livelyResult.isFlatOpening).toBe(false);
    expect(livelyResult.poster?.isEmptyPoster).toBe(false);
    expect(livelyResult.openingPeakMotion).toBeGreaterThan(10);
  });

  it("measures poster frame density accurately for empty vs hero frames", () => {
    const empty = measurePosterFrameDensity(solidGrid(10));
    expect(empty.isEmptyPoster).toBe(true);
    expect(empty.contentRatio).toBe(0);
    expect(empty.edgeRatio).toBe(0);

    const hero = measurePosterFrameDensity(stripeGrid(0));
    expect(hero.isEmptyPoster).toBe(false);
    expect(hero.contentRatio).toBeGreaterThan(0.4);
    expect(hero.edgeRatio).toBeGreaterThan(0.1);
  });

  it("analyzes RGBA frame sequences end-to-end via analyzeMotionQa", () => {
    const makeFrame = (r: number) => {
      const rgba = new Uint8Array(96 * 54 * 4);
      for (let i = 0; i < 96 * 54; i += 1) {
        rgba[i * 4] = r;
        rgba[i * 4 + 1] = r;
        rgba[i * 4 + 2] = r;
        rgba[i * 4 + 3] = 255;
      }
      return { width: 96, height: 54, rgba };
    };
    const res = analyzeMotionQa(
      [makeFrame(20), makeFrame(20), makeFrame(230), makeFrame(20), makeFrame(20)],
      FPS_30,
    );
    expect(res.pops).toHaveLength(1);
    expect(res.pops[0]?.frame).toBe(2);
  });

  it("audits rest-frame layout boxes for off-frame cut, container clipping, and layer occlusion", () => {
    const boxes: RestFrameLayoutBox[] = [
      {
        id: "headline-cut",
        rect: { x: 1100, y: 40, width: 300, height: 48 },
        zIndex: 1,
        isText: true,
      },
      {
        id: "callout-clipped",
        rect: { x: 100, y: 100, width: 260, height: 90 },
        clipBounds: { x: 100, y: 100, width: 200, height: 90 },
        zIndex: 1,
        isText: true,
      },
      {
        id: "code-line-8",
        rect: { x: 200, y: 300, width: 400, height: 32 },
        zIndex: 1,
        isText: true,
      },
      {
        id: "floating-badge",
        rect: { x: 350, y: 290, width: 160, height: 52 },
        zIndex: 5,
        isText: false,
        opaque: true,
      },
      {
        id: "waived-zoom-text",
        rect: { x: -40, y: 500, width: 400, height: 60 },
        zIndex: 1,
        isText: true,
        allowOverflow: true,
      },
    ];

    const findings = auditRestFrameLayoutBoxes(boxes, { width: 1280, height: 720 });
    expect(findings.map((f) => `${f.boxId}:${f.code}`)).toEqual([
      "headline-cut:TEXT_CUT_OFF_FRAME",
      "callout-clipped:TEXT_CLIPPED_BY_CONTAINER",
      "code-line-8:TEXT_OCCLUDED_BY_LAYER",
    ]);

    const hints = buildVisualQaRepairHints({ layoutFindings: findings });
    expect(hints).toHaveLength(3);
    expect(hints.every((h) => h.severity === "error" && h.suggestedAction.length > 10)).toBe(true);
  });

  it("maps motion QA findings to structured repair hints", () => {
    const grids = Array.from({ length: 210 }, () => solidGrid(12));
    grids[10] = solidGrid(240); // 1-frame pop
    const motion = analyzeMotionQaGrids(grids, FPS_30);
    const hints = buildVisualQaRepairHints({ motion });
    const codes = new Set(hints.map((h) => h.code));
    expect(codes.has("SINGLE_FRAME_POP")).toBe(true);
    expect(codes.has("DEAD_MOTION_SPAN")).toBe(true);
    expect(codes.has("FLAT_OPENING")).toBe(true);
    expect(codes.has("EMPTY_POSTER_FRAME")).toBe(true);
  });
});
