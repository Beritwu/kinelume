// Stage 1 — Deterministic Visual QA Probes (pure measurement + repair hints).
//
// Inspired by `alchaincyf/huashu-motion` (MIT) `cli/lib/qa.js` & `cli/lib/check.js`:
//   1. 96x54 grayscale motion-energy curve -> single-frame pops, dead motion
//      stretches (>= 1.2s), and flat openings (first 5s);
//   2. Frame-0 poster content & edge density -> catches blank/empty cover frames;
//   3. Rest-frame layout box geometry audit -> catches text cut off-frame,
//      clipped by ancestor overflow bounds, or occluded by a higher-z layer;
//   4. Structured repair hints -> maps each finding to a deterministic parameter
//      or timeline adjustment for the repair loop.
//
// Everything here is 100% pure & deterministic (no I/O, no wall clock, no RNG,
// no FFmpeg subprocess — I-13 compliant).

import type { FrameRate, FrameSpan } from "./contract.js";

export const VISUAL_QA_GRID_WIDTH = 96;
export const VISUAL_QA_GRID_HEIGHT = 54;

/** Fixed, auditable measurement constants for Visual QA probes. */
export const VISUAL_QA_DEFAULTS = Object.freeze({
  /** Minimum adjacent diff (0..255 scale) on both sides for a single-frame pop. */
  popMinJump: 6,
  /** Maximum ratio `skipOneDiff / min(prevDiff, nextDiff)` for a single-frame pop. */
  popReturnRatio: 1 / 3,
  /** Adjacent diff below which two consecutive frames count as motionless. */
  deadFrameMaxDiff: 0.25,
  /** Minimum continuous motionless duration (seconds) to flag dead time. */
  deadTimeMinSeconds: 1.2,
  /** Minimum duration (seconds) for flat-opening / flat-film evaluation. */
  flatEvalMinDurationSeconds: 6,
  /** Minimum peak per-second motion in the first 5s before flagging flat opening. */
  openingMinPeakMotion: 1.5,
  /** Motionless stretch (seconds) inside the first 5s that flags flat opening. */
  openingMaxStillSeconds: 1.5,
  /** Pixel deviation from frame-0 median luminance (0..255) counted as foreground. */
  posterContentDelta: 18,
  /** Neighbor pixel difference (0..255) counted as a structural edge on frame 0. */
  posterEdgeDelta: 15,
  /** Frame-0 foreground ratio below which (combined with low edges) poster is empty. */
  posterMinContentRatio: 0.025,
  /** Frame-0 edge ratio below which (combined with low content) poster is empty. */
  posterMinEdgeRatio: 0.012,
  /** Overflow tolerance in CSS pixels for rest-frame layout box checks. */
  layoutOverflowTolerancePx: 2,
  /** Minimum overlap ratio with a higher-z opaque layer to flag text occlusion. */
  layoutOcclusionMinRatio: 0.25,
} as const);

/** One decoded RGBA8 frame input for visual QA measurement. */
export interface VisualQaRgbaFrame {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/** A detected single-frame pop (jumps away and immediately snaps back). */
export interface SingleFramePopFact {
  readonly frame: number;
  readonly timeSeconds: number;
  readonly jump: number;
  readonly aroundDiff: number;
}

/** A detected motionless stretch lasting at least `deadTimeMinSeconds`. */
export interface DeadMotionSpanFact {
  readonly span: FrameSpan;
  readonly startSeconds: number;
  readonly endSeconds: number;
  readonly durationSeconds: number;
}

/** Frame-0 poster density facts. */
export interface PosterDensityFacts {
  readonly medianLuma: number;
  readonly contentRatio: number;
  readonly edgeRatio: number;
  readonly isEmptyPoster: boolean;
}

/** Motion-curve & temporal quality facts across a frame sequence. */
export interface MotionQaFacts {
  readonly frameCount: number;
  readonly fps: number;
  readonly durationSeconds: number;
  readonly adjacentDiffs: readonly number[];
  readonly perSecondMotion: readonly number[];
  readonly meanMotion: number;
  readonly pops: readonly SingleFramePopFact[];
  readonly deadSpans: readonly DeadMotionSpanFact[];
  readonly openingPeakMotion: number;
  readonly isFlatOpening: boolean;
  readonly poster: PosterDensityFacts | null;
}

/** Axis-aligned rectangle in viewport CSS pixels. */
export interface LayoutRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** One measured rest-frame element box exported by a host or layout solver. */
export interface RestFrameLayoutBox {
  readonly id: string;
  readonly label?: string;
  readonly rect: LayoutRect;
  readonly zIndex: number;
  readonly isText: boolean;
  /** Optional ancestor clip rectangle (`overflow: hidden` / `clip-path`). */
  readonly clipBounds?: LayoutRect;
  /** Opaque layers block text beneath them (defaults to true). */
  readonly opaque?: boolean;
  /** Explicit per-element waivers (e.g. intentional camera zoom crop). */
  readonly allowOverflow?: boolean;
  readonly allowOcclusion?: boolean;
}

export type LayoutAuditCode =
  "TEXT_CUT_OFF_FRAME" | "TEXT_CLIPPED_BY_CONTAINER" | "TEXT_OCCLUDED_BY_LAYER";

/** One deterministic rest-frame layout violation. */
export interface LayoutAuditFinding {
  readonly code: LayoutAuditCode;
  readonly boxId: string;
  readonly label?: string;
  readonly occluderId?: string;
  readonly overlapRatio?: number;
  readonly message: string;
}

export type VisualQaRepairCode =
  "SINGLE_FRAME_POP" | "DEAD_MOTION_SPAN" | "FLAT_OPENING" | "EMPTY_POSTER_FRAME" | LayoutAuditCode;

/** Structured, deterministic repair hint consumable by agent or repair loop. */
export interface VisualQaRepairHint {
  readonly code: VisualQaRepairCode;
  readonly severity: "error" | "warning";
  readonly targetId?: string;
  readonly frameSpan?: FrameSpan;
  readonly message: string;
  readonly suggestedAction: string;
}

/**
 * Downsample an RGBA8 image into a deterministic 96x54 BT.709 grayscale buffer
 * (values in 0..255). Pure, zero-allocation beyond the 5,184-byte output.
 */
export function downsampleGrayscale96x54(
  rgba: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const out = new Uint8Array(VISUAL_QA_GRID_WIDTH * VISUAL_QA_GRID_HEIGHT);
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return out;
  }
  for (let gy = 0; gy < VISUAL_QA_GRID_HEIGHT; gy += 1) {
    const sy = Math.min(height - 1, Math.floor(((gy + 0.5) * height) / VISUAL_QA_GRID_HEIGHT));
    const rowOffset = sy * width;
    for (let gx = 0; gx < VISUAL_QA_GRID_WIDTH; gx += 1) {
      const sx = Math.min(width - 1, Math.floor(((gx + 0.5) * width) / VISUAL_QA_GRID_WIDTH));
      const idx = (rowOffset + sx) * 4;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      out[gy * VISUAL_QA_GRID_WIDTH + gx] = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    }
  }
  return out;
}

/** Mean absolute difference between two equal-length grayscale grids (0..255). */
export function meanGrayDiff(a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  }
  return sum / len;
}

function medianByte(buf: Uint8Array): number {
  if (buf.length === 0) return 0;
  // Counting sort on 0..255 is O(N) and allocation-light.
  const hist = new Uint32Array(256);
  for (let i = 0; i < buf.length; i += 1) {
    hist[buf[i] ?? 0] = (hist[buf[i] ?? 0] ?? 0) + 1;
  }
  const mid = buf.length >> 1;
  let acc = 0;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v] ?? 0;
    if (acc > mid) return v;
  }
  return 0;
}

/** Measure frame-0 poster foreground content & edge density on a 96x54 grid. */
export function measurePosterFrameDensity(
  gray96x54: Uint8Array,
  constants: Partial<typeof VISUAL_QA_DEFAULTS> = {},
): PosterDensityFacts {
  const contentDelta = constants.posterContentDelta ?? VISUAL_QA_DEFAULTS.posterContentDelta;
  const edgeDelta = constants.posterEdgeDelta ?? VISUAL_QA_DEFAULTS.posterEdgeDelta;
  const minContent = constants.posterMinContentRatio ?? VISUAL_QA_DEFAULTS.posterMinContentRatio;
  const minEdge = constants.posterMinEdgeRatio ?? VISUAL_QA_DEFAULTS.posterMinEdgeRatio;

  const total = gray96x54.length;
  if (total === 0) {
    return Object.freeze({ medianLuma: 0, contentRatio: 0, edgeRatio: 0, isEmptyPoster: true });
  }
  const medianLuma = medianByte(gray96x54);
  let far = 0;
  let edges = 0;
  for (let y = 0; y < VISUAL_QA_GRID_HEIGHT; y += 1) {
    for (let x = 0; x < VISUAL_QA_GRID_WIDTH; x += 1) {
      const i = y * VISUAL_QA_GRID_WIDTH + x;
      const v = gray96x54[i] ?? 0;
      if (Math.abs(v - medianLuma) > contentDelta) {
        far += 1;
      }
      const rightEdge =
        x + 1 < VISUAL_QA_GRID_WIDTH && Math.abs(v - (gray96x54[i + 1] ?? 0)) > edgeDelta;
      const downEdge =
        y + 1 < VISUAL_QA_GRID_HEIGHT &&
        Math.abs(v - (gray96x54[i + VISUAL_QA_GRID_WIDTH] ?? 0)) > edgeDelta;
      if (rightEdge || downEdge) {
        edges += 1;
      }
    }
  }
  const contentRatio = far / total;
  const edgeRatio = edges / total;
  return Object.freeze({
    medianLuma,
    contentRatio,
    edgeRatio,
    isEmptyPoster: contentRatio < minContent && edgeRatio < minEdge,
  });
}

/**
 * Analyze a sequence of RGBA8 frames (or pre-downsampled 96x54 grayscale grids)
 * for single-frame pops, dead motion stretches, flat openings, and empty frame-0
 * posters.
 */
export function analyzeMotionQa(
  frames: readonly VisualQaRgbaFrame[],
  frameRate: FrameRate,
  constants: Partial<typeof VISUAL_QA_DEFAULTS> = {},
): MotionQaFacts {
  const grids = frames.map((f) => downsampleGrayscale96x54(f.rgba, f.width, f.height));
  return analyzeMotionQaGrids(grids, frameRate, constants);
}

/** Same analysis directly over pre-downsampled 96x54 grayscale frames. */
export function analyzeMotionQaGrids(
  grids: readonly Uint8Array[],
  frameRate: FrameRate,
  constants: Partial<typeof VISUAL_QA_DEFAULTS> = {},
): MotionQaFacts {
  const fps = frameRate.denominator > 0 ? frameRate.numerator / frameRate.denominator : 0;
  const frameCount = grids.length;
  const durationSeconds = fps > 0 ? frameCount / fps : 0;

  const popMinJump = constants.popMinJump ?? VISUAL_QA_DEFAULTS.popMinJump;
  const popReturnRatio = constants.popReturnRatio ?? VISUAL_QA_DEFAULTS.popReturnRatio;
  const deadFrameMaxDiff = constants.deadFrameMaxDiff ?? VISUAL_QA_DEFAULTS.deadFrameMaxDiff;
  const deadTimeMinSeconds = constants.deadTimeMinSeconds ?? VISUAL_QA_DEFAULTS.deadTimeMinSeconds;
  const flatMinDur =
    constants.flatEvalMinDurationSeconds ?? VISUAL_QA_DEFAULTS.flatEvalMinDurationSeconds;
  const openingMinPeak = constants.openingMinPeakMotion ?? VISUAL_QA_DEFAULTS.openingMinPeakMotion;
  const openingMaxStill =
    constants.openingMaxStillSeconds ?? VISUAL_QA_DEFAULTS.openingMaxStillSeconds;

  const adjacentDiffs: number[] = [];
  for (let i = 1; i < frameCount; i += 1) {
    adjacentDiffs.push(meanGrayDiff(grids[i - 1]!, grids[i]!));
  }

  const pops: SingleFramePopFact[] = [];
  for (let i = 1; i < frameCount - 1; i += 1) {
    const a = adjacentDiffs[i - 1] ?? 0;
    const b = adjacentDiffs[i] ?? 0;
    const around = meanGrayDiff(grids[i - 1]!, grids[i + 1]!);
    const minJump = Math.min(a, b);
    if (a > popMinJump && b > popMinJump && around < minJump * popReturnRatio) {
      pops.push(
        Object.freeze({
          frame: i,
          timeSeconds: fps > 0 ? Number((i / fps).toFixed(3)) : 0,
          jump: Number(minJump.toFixed(2)),
          aroundDiff: Number(around.toFixed(2)),
        }),
      );
    }
  }

  const deadSpans: DeadMotionSpanFact[] = [];
  let run = 0;
  for (let i = 0; i <= adjacentDiffs.length; i += 1) {
    if (i < adjacentDiffs.length && (adjacentDiffs[i] ?? 0) < deadFrameMaxDiff) {
      run += 1;
    } else {
      if (fps > 0 && run / fps >= deadTimeMinSeconds) {
        const startFrame = i - run;
        const endFrame = i;
        deadSpans.push(
          Object.freeze({
            span: Object.freeze({ startFrame, endFrame }),
            startSeconds: Number((startFrame / fps).toFixed(3)),
            endSeconds: Number((endFrame / fps).toFixed(3)),
            durationSeconds: Number((run / fps).toFixed(3)),
          }),
        );
      }
      run = 0;
    }
  }

  const perSecondMotion: number[] = [];
  if (fps > 0 && adjacentDiffs.length > 0) {
    for (let s = 0; s * fps < adjacentDiffs.length; s += 1) {
      const lo = Math.round(s * fps);
      const hi = Math.min(adjacentDiffs.length, Math.round((s + 1) * fps));
      if (hi <= lo) continue;
      let sum = 0;
      for (let i = lo; i < hi; i += 1) sum += adjacentDiffs[i] ?? 0;
      perSecondMotion.push(Number((sum / (hi - lo)).toFixed(2)));
    }
  }
  const meanMotion =
    perSecondMotion.length > 0
      ? Number((perSecondMotion.reduce((a, b) => a + b, 0) / perSecondMotion.length).toFixed(2))
      : 0;

  const head = perSecondMotion.slice(0, 5);
  const openingPeakMotion = head.length > 0 ? Math.max(...head) : 0;
  const stillInOpening = deadSpans.some(
    (d) => d.startSeconds < 5 && d.durationSeconds >= openingMaxStill,
  );
  const isFlatOpening =
    durationSeconds >= flatMinDur && (openingPeakMotion < openingMinPeak || stillInOpening);

  const poster = grids.length > 0 ? measurePosterFrameDensity(grids[0]!, constants) : null;

  return Object.freeze({
    frameCount,
    fps,
    durationSeconds: Number(durationSeconds.toFixed(3)),
    adjacentDiffs: Object.freeze(adjacentDiffs),
    perSecondMotion: Object.freeze(perSecondMotion),
    meanMotion,
    pops: Object.freeze(pops),
    deadSpans: Object.freeze(deadSpans),
    openingPeakMotion,
    isFlatOpening,
    poster,
  });
}

function intersectionArea(a: LayoutRect, b: LayoutRect): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  return x2 > x1 && y2 > y1 ? (x2 - x1) * (y2 - y1) : 0;
}

function containsPoint(rect: LayoutRect, px: number, py: number): boolean {
  return px >= rect.x && px <= rect.x + rect.width && py >= rect.y && py <= rect.y + rect.height;
}

/**
 * Pure geometry audit for rest-frame layout boxes: catches text cut off-frame,
 * clipped by an ancestor container, or occluded by a higher-z opaque layer.
 */
export function auditRestFrameLayoutBoxes(
  boxes: readonly RestFrameLayoutBox[],
  viewport: { readonly width: number; readonly height: number },
  constants: Partial<typeof VISUAL_QA_DEFAULTS> = {},
): readonly LayoutAuditFinding[] {
  const tol = constants.layoutOverflowTolerancePx ?? VISUAL_QA_DEFAULTS.layoutOverflowTolerancePx;
  const minOcc = constants.layoutOcclusionMinRatio ?? VISUAL_QA_DEFAULTS.layoutOcclusionMinRatio;
  const findings: LayoutAuditFinding[] = [];

  for (const box of boxes) {
    if (!box.isText) continue;
    const r = box.rect;
    if (r.width <= 0 || r.height <= 0) continue;

    // 1. Off-frame cut check (partially visible box extending beyond viewport)
    if (!box.allowOverflow) {
      const intersectsViewport =
        r.x + r.width > 0 && r.y + r.height > 0 && r.x < viewport.width && r.y < viewport.height;
      const exceedsViewport =
        r.x < -tol ||
        r.y < -tol ||
        r.x + r.width > viewport.width + tol ||
        r.y + r.height > viewport.height + tol;
      if (intersectsViewport && exceedsViewport) {
        findings.push(
          Object.freeze({
            code: "TEXT_CUT_OFF_FRAME",
            boxId: box.id,
            ...(box.label !== undefined ? { label: box.label } : {}),
            message: `Text box "${box.id}" extends outside the ${viewport.width}x${viewport.height} frame.`,
          }),
        );
      }

      // 2. Ancestor clip check
      if (box.clipBounds !== undefined) {
        const c = box.clipBounds;
        const clipped =
          r.x < c.x - tol ||
          r.y < c.y - tol ||
          r.x + r.width > c.x + c.width + tol ||
          r.y + r.height > c.y + c.height + tol;
        if (clipped) {
          findings.push(
            Object.freeze({
              code: "TEXT_CLIPPED_BY_CONTAINER",
              boxId: box.id,
              ...(box.label !== undefined ? { label: box.label } : {}),
              message: `Text box "${box.id}" is clipped by its container bounds.`,
            }),
          );
        }
      }
    }

    // 3. Occlusion by higher-z opaque layer
    if (!box.allowOcclusion) {
      const area = r.width * r.height;
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      for (const other of boxes) {
        if (other.id === box.id || other.zIndex <= box.zIndex || other.opaque === false) continue;
        const overlap = intersectionArea(r, other.rect);
        const ratio = area > 0 ? overlap / area : 0;
        if (ratio >= minOcc || containsPoint(other.rect, cx, cy)) {
          findings.push(
            Object.freeze({
              code: "TEXT_OCCLUDED_BY_LAYER",
              boxId: box.id,
              ...(box.label !== undefined ? { label: box.label } : {}),
              occluderId: other.id,
              overlapRatio: Number(ratio.toFixed(3)),
              message: `Text box "${box.id}" is occluded by higher layer "${other.id}" (${Math.round(ratio * 100)}% overlap).`,
            }),
          );
          break;
        }
      }
    }
  }

  return Object.freeze(findings);
}

/**
 * Convert raw motion & layout QA facts into deterministic, structured repair
 * hints that an agent or repair pipeline can execute directly via `update_shot`.
 */
export function buildVisualQaRepairHints(input: {
  readonly motion?: MotionQaFacts;
  readonly layoutFindings?: readonly LayoutAuditFinding[];
}): readonly VisualQaRepairHint[] {
  const hints: VisualQaRepairHint[] = [];

  if (input.motion !== undefined) {
    for (const pop of input.motion.pops) {
      hints.push(
        Object.freeze({
          code: "SINGLE_FRAME_POP",
          severity: "error",
          frameSpan: Object.freeze({ startFrame: pop.frame, endFrame: pop.frame }),
          message: `Single-frame pop detected at frame ${pop.frame} (${pop.timeSeconds}s, jump=${pop.jump}).`,
          suggestedAction:
            "Check transition boundary or keyframe interpolation around this frame so adjacent layers do not flash or drop for 1 frame.",
        }),
      );
    }

    for (const dead of input.motion.deadSpans) {
      hints.push(
        Object.freeze({
          code: "DEAD_MOTION_SPAN",
          severity: "warning",
          frameSpan: dead.span,
          message: `Motionless stretch of ${dead.durationSeconds}s (frames ${dead.span.startFrame}..${dead.span.endFrame}).`,
          suggestedAction:
            "Tighten shot durationFrames, add a subtle camera push / ambient motion, or trigger the next reveal beat earlier.",
        }),
      );
    }

    if (input.motion.isFlatOpening) {
      hints.push(
        Object.freeze({
          code: "FLAT_OPENING",
          severity: "warning",
          frameSpan: Object.freeze({
            startFrame: 0,
            endFrame: Math.min(input.motion.frameCount - 1, Math.round(input.motion.fps * 5)),
          }),
          message: `Opening 5s has low motion energy (peak=${input.motion.openingPeakMotion}).`,
          suggestedAction:
            "Start the first reveal or camera move within the first 15 frames and avoid long static holds in the hook.",
        }),
      );
    }

    if (input.motion.poster?.isEmptyPoster === true) {
      hints.push(
        Object.freeze({
          code: "EMPTY_POSTER_FRAME",
          severity: "warning",
          frameSpan: Object.freeze({ startFrame: 0, endFrame: 0 }),
          message: `Frame 0 is visually empty (content=${(input.motion.poster.contentRatio * 100).toFixed(1)}%, edges=${(input.motion.poster.edgeRatio * 100).toFixed(1)}%).`,
          suggestedAction:
            "Pre-mount the hero subject or editor frame at frame 0 (instead of fading up from solid black/empty) so the video poster is legible.",
        }),
      );
    }
  }

  for (const f of input.layoutFindings ?? []) {
    hints.push(
      Object.freeze({
        code: f.code,
        severity: "error",
        targetId: f.boxId,
        message: f.message,
        suggestedAction:
          f.code === "TEXT_CUT_OFF_FRAME"
            ? "Reduce fontSize, shorten copy, or inset the element within safe margins."
            : f.code === "TEXT_CLIPPED_BY_CONTAINER"
              ? "Increase container height/padding or enable auto-fit typography scaling."
              : `Reposition "${f.boxId}" or "${f.occluderId ?? "occluder"}" so callouts do not overlap active text.`,
      }),
    );
  }

  return Object.freeze(hints);
}
