// ACR-HOST-COMPOSITE-001 — Pure mathematical foundations for Mainline B (`09` & `10`).
//
// Zero side effects, zero wall-clock reads, zero Math.random(): every function is a pure
// mathematical map of its arguments. Covers:
//   1. Smootherstep / ease-out / critically-damped spring progress curves
//   2. Linear-sRGB <-> OKLab perceptual color space interpolation (`VCG-01`)
//   3. N=12 closed cubic-Bezier shape presets + 5-point Gauss-Legendre arc-length (`VCG-01`)
//   4. Wilkinson/Heckbert nice axis ticks + Fritsch-Carlson monotone cubic spline (`VCG-03`)

import type { VcgVectorShapePreset } from "@motion/core/frame-component";

export function clamp01(t: number): number {
  if (!Number.isFinite(t) || t <= 0) return 0;
  if (t >= 1) return 1;
  return t;
}

export function easeOutCubic(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

export function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** Analytical critically-damped spring response `x(t)` for normalized `t in [0, 1]`. */
export function criticallyDampedSpring(t: number, omega = 8.5): number {
  const x = clamp01(t);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  return 1 - (1 + omega * x) * Math.exp(-omega * x);
}

/* ------------------------------------------- OKLab perceptual interpolation */

interface Rgb01 {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export function parseHexRgb01(color: string | undefined, fallback = "#38bdf8"): Rgb01 {
  const raw = (color ?? fallback).trim();
  const hex = raw.startsWith("#") ? raw.slice(1) : raw;
  if (/^[0-9a-fA-F]{6}$/.test(hex)) {
    return {
      r: parseInt(hex.slice(0, 2), 16) / 255,
      g: parseInt(hex.slice(2, 4), 16) / 255,
      b: parseInt(hex.slice(4, 6), 16) / 255,
    };
  }
  if (/^[0-9a-fA-F]{3}$/.test(hex)) {
    return {
      r: parseInt(hex[0]! + hex[0]!, 16) / 255,
      g: parseInt(hex[1]! + hex[1]!, 16) / 255,
      b: parseInt(hex[2]! + hex[2]!, 16) / 255,
    };
  }
  return parseHexRgb01(fallback, "#38bdf8");
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const clamped = clamp01(c);
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

interface Oklab {
  readonly L: number;
  readonly a: number;
  readonly b: number;
}

function rgbToOklab(rgb: Rgb01): Oklab {
  const r = srgbToLinear(rgb.r);
  const g = srgbToLinear(rgb.g);
  const b = srgbToLinear(rgb.b);

  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function oklabToRgb(lab: Oklab): Rgb01 {
  const l_ = lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
  const m_ = lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
  const s_ = lab.L - 0.0894841775 * lab.a - 1.291485548 * lab.b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  return {
    r: linearToSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  };
}

function byteHex(v: number): string {
  return Math.round(clamp01(v) * 255)
    .toString(16)
    .padStart(2, "0");
}

/** Interpolate two hex colors in perceptual OKLab space (`09` §2 / `VCG-01`). */
export function lerpOklabHex(fromColor: string, toColor: string, t: number): string {
  const u = clamp01(t);
  const c0 = rgbToOklab(parseHexRgb01(fromColor, "#38bdf8"));
  const c1 = rgbToOklab(parseHexRgb01(toColor, "#a855f7"));
  const rgb = oklabToRgb({
    L: c0.L + (c1.L - c0.L) * u,
    a: c0.a + (c1.a - c0.a) * u,
    b: c0.b + (c1.b - c0.b) * u,
  });
  return `#${byteHex(rgb.r)}${byteHex(rgb.g)}${byteHex(rgb.b)}`;
}

/* ------------------------- Cubic-Bezier Morph + Gauss-Legendre Arc Length */

export interface CubicSegment2D {
  readonly x0: number;
  readonly y0: number;
  readonly cx1: number;
  readonly cy1: number;
  readonly cx2: number;
  readonly cy2: number;
  readonly x1: number;
  readonly y1: number;
}

const GL5_ABSCISSAE = [-0.9061798459, -0.5384693101, 0, 0.5384693101, 0.9061798459] as const;
const GL5_WEIGHTS = [0.2369268851, 0.4786286705, 0.5688888889, 0.4786286705, 0.2369268851] as const;

/** 5-point Gauss-Legendre quadrature arc length of a single 2D cubic Bezier segment. */
export function cubicSegmentArcLength(seg: CubicSegment2D): number {
  let sum = 0;
  for (let i = 0; i < 5; i += 1) {
    const t = 0.5 * (GL5_ABSCISSAE[i]! + 1);
    const mt = 1 - t;
    const dx =
      3 * mt * mt * (seg.cx1 - seg.x0) +
      6 * mt * t * (seg.cx2 - seg.cx1) +
      3 * t * t * (seg.x1 - seg.cx2);
    const dy =
      3 * mt * mt * (seg.cy1 - seg.y0) +
      6 * mt * t * (seg.cy2 - seg.cy1) +
      3 * t * t * (seg.y1 - seg.cy2);
    sum += GL5_WEIGHTS[i]! * Math.hypot(dx, dy);
  }
  return 0.5 * sum;
}

const SHAPE_SEGMENTS = 12;

function radialRadiusForShape(preset: VcgVectorShapePreset, theta: number): number {
  switch (preset) {
    case "circle":
      return 1;
    case "diamond": {
      const c = Math.abs(Math.cos(theta));
      const s = Math.abs(Math.sin(theta));
      return 1 / Math.max(0.001, c + s);
    }
    case "rounded-rect": {
      // Superellipse n=4.5
      const n = 4.5;
      const c = Math.pow(Math.abs(Math.cos(theta)), n);
      const s = Math.pow(Math.abs(Math.sin(theta)), n);
      return Math.pow(c + s, -1 / n);
    }
    case "pill": {
      const rx = 1.18;
      const ry = 0.68;
      const c = Math.pow(Math.abs(Math.cos(theta)) / rx, 3.6);
      const s = Math.pow(Math.abs(Math.sin(theta)) / ry, 3.6);
      return Math.pow(c + s, -1 / 3.6);
    }
    case "hexagon": {
      const sector = Math.PI / 3;
      const local = ((theta % sector) + sector) % sector;
      return Math.cos(sector / 2) / Math.cos(local - sector / 2);
    }
    case "star": {
      // Smooth 6-point star harmonic (aligns cleanly with 12 segments!)
      return 0.72 + 0.28 * Math.cos(6 * theta);
    }
    case "shield": {
      const yBias = Math.sin(theta);
      const taper = yBias > 0 ? 1 - 0.22 * yBias * Math.abs(Math.cos(theta)) : 0.92;
      return taper * (0.88 + 0.12 * Math.cos(2 * theta));
    }
  }
}

/**
 * Sample a closed `SHAPE_SEGMENTS = 12` Catmull-Rom -> Cubic-Bezier contour so ANY two
 * presets share identical segment count, topology, and start angle (`-PI/2` top apex) —
 * guaranteeing zero self-intersection twist during morphing (`VCG-01`).
 */
export function buildPresetCubicContour(
  preset: VcgVectorShapePreset,
  cx: number,
  cy: number,
  radius: number,
): readonly CubicSegment2D[] {
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < SHAPE_SEGMENTS; i += 1) {
    const theta = -Math.PI / 2 + (i * 2 * Math.PI) / SHAPE_SEGMENTS;
    const r = radius * radialRadiusForShape(preset, theta);
    pts.push({ x: cx + r * Math.cos(theta), y: cy + r * Math.sin(theta) });
  }
  const segs: CubicSegment2D[] = [];
  const tension = preset === "diamond" || preset === "hexagon" || preset === "star" ? 0.35 : 1;
  for (let i = 0; i < SHAPE_SEGMENTS; i += 1) {
    const pPrev = pts[(i - 1 + SHAPE_SEGMENTS) % SHAPE_SEGMENTS]!;
    const p0 = pts[i]!;
    const p1 = pts[(i + 1) % SHAPE_SEGMENTS]!;
    const pNext = pts[(i + 2) % SHAPE_SEGMENTS]!;
    segs.push({
      x0: p0.x,
      y0: p0.y,
      cx1: p0.x + ((p1.x - pPrev.x) / 6) * tension,
      cy1: p0.y + ((p1.y - pPrev.y) / 6) * tension,
      cx2: p1.x - ((pNext.x - p0.x) / 6) * tension,
      cy2: p1.y - ((pNext.y - p0.y) / 6) * tension,
      x1: p1.x,
      y1: p1.y,
    });
  }
  return segs;
}

export function morphContoursToPath(
  fromContour: readonly CubicSegment2D[],
  toContour: readonly CubicSegment2D[],
  t: number,
): { readonly d: string; readonly totalLength: number } {
  const u = clamp01(t);
  const lerp = (a: number, b: number): number => a + (b - a) * u;
  const n = Math.min(fromContour.length, toContour.length);
  if (n === 0) return { d: "", totalLength: 0 };

  let totalLength = 0;
  const parts: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = fromContour[i]!;
    const b = toContour[i]!;
    const seg: CubicSegment2D = {
      x0: lerp(a.x0, b.x0),
      y0: lerp(a.y0, b.y0),
      cx1: lerp(a.cx1, b.cx1),
      cy1: lerp(a.cy1, b.cy1),
      cx2: lerp(a.cx2, b.cx2),
      cy2: lerp(a.cy2, b.cy2),
      x1: lerp(a.x1, b.x1),
      y1: lerp(a.y1, b.y1),
    };
    totalLength += cubicSegmentArcLength(seg);
    if (i === 0) {
      parts.push(`M ${seg.x0.toFixed(2)} ${seg.y0.toFixed(2)}`);
    }
    parts.push(
      `C ${seg.cx1.toFixed(2)} ${seg.cy1.toFixed(2)}, ${seg.cx2.toFixed(2)} ${seg.cy2.toFixed(2)}, ${seg.x1.toFixed(2)} ${seg.y1.toFixed(2)}`,
    );
  }
  parts.push("Z");
  return { d: parts.join(" "), totalLength };
}

/* --------------------- Wilkinson/Heckbert Ticks & Monotone Cubic Spline */

function niceNum(range: number, round: boolean): number {
  if (range <= 0 || !Number.isFinite(range)) return 1;
  const exponent = Math.floor(Math.log10(range));
  const fraction = range / Math.pow(10, exponent);
  let niceFraction: number;
  if (round) {
    if (fraction < 1.5) niceFraction = 1;
    else if (fraction < 3) niceFraction = 2;
    else if (fraction < 7) niceFraction = 5;
    else niceFraction = 10;
  } else {
    if (fraction <= 1) niceFraction = 1;
    else if (fraction <= 2) niceFraction = 2;
    else if (fraction <= 5) niceFraction = 5;
    else niceFraction = 10;
  }
  return niceFraction * Math.pow(10, exponent);
}

/** Compute human-readable axis bounds & ticks (Heckbert / Wilkinson nice numbers). */
export function computeNiceTicks(
  rawMin: number,
  rawMax: number,
  maxTicks = 5,
): {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly ticks: readonly number[];
} {
  const lo = Number.isFinite(rawMin) ? rawMin : 0;
  const hi = Number.isFinite(rawMax) && rawMax > lo ? rawMax : lo + 1;
  const range = niceNum(hi - lo, false);
  const step = niceNum(range / Math.max(2, maxTicks - 1), true);
  const niceMin = Math.floor(lo / step) * step;
  const niceMax = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = niceMin; v <= niceMax + step * 0.5; v += step) {
    const rounded = Number(v.toFixed(8));
    if (rounded <= niceMax + 1e-9) ticks.push(rounded);
    if (ticks.length > 16) break;
  }
  return { min: niceMin, max: niceMax, step, ticks };
}

/**
 * Fritsch-Carlson monotone cubic Hermite spline (`09` §4 / `VCG-03`):
 * guarantees zero overshoot between adjacent data points!
 */
export function buildMonotoneCubicPath(
  points: readonly { readonly x: number; readonly y: number }[],
): { readonly d: string; readonly totalLength: number } {
  if (points.length === 0) return { d: "", totalLength: 0 };
  if (points.length === 1) {
    const p = points[0]!;
    return { d: `M ${p.x.toFixed(2)} ${p.y.toFixed(2)}`, totalLength: 0 };
  }
  const n = points.length;
  const dx: number[] = [];
  const dy: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const dxi = Math.max(1e-4, points[i + 1]!.x - points[i]!.x);
    const dyi = points[i + 1]!.y - points[i]!.y;
    dx.push(dxi);
    dy.push(dyi);
    slopes.push(dyi / dxi);
  }

  const tangents: number[] = [slopes[0]!];
  for (let i = 1; i < n - 1; i += 1) {
    const s0 = slopes[i - 1]!;
    const s1 = slopes[i]!;
    if (s0 * s1 <= 0) {
      tangents.push(0);
    } else {
      tangents.push((s0 + s1) * 0.5);
    }
  }
  tangents.push(slopes[n - 2]!);

  // Fritsch-Carlson monotonicity clamp (alpha^2 + beta^2 <= 9)
  for (let i = 0; i < n - 1; i += 1) {
    const s = slopes[i]!;
    if (Math.abs(s) < 1e-8) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const alpha = tangents[i]! / s;
      const beta = tangents[i + 1]! / s;
      const hypot = Math.hypot(alpha, beta);
      if (hypot > 3) {
        const tau = 3 / hypot;
        tangents[i] = tau * alpha * s;
        tangents[i + 1] = tau * beta * s;
      }
    }
  }

  const parts: string[] = [`M ${points[0]!.x.toFixed(2)} ${points[0]!.y.toFixed(2)}`];
  let totalLength = 0;
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = points[i]!;
    const p1 = points[i + 1]!;
    const h = dx[i]!;
    const seg: CubicSegment2D = {
      x0: p0.x,
      y0: p0.y,
      cx1: p0.x + h / 3,
      cy1: p0.y + (tangents[i]! * h) / 3,
      cx2: p1.x - h / 3,
      cy2: p1.y - (tangents[i + 1]! * h) / 3,
      x1: p1.x,
      y1: p1.y,
    };
    totalLength += cubicSegmentArcLength(seg);
    parts.push(
      `C ${seg.cx1.toFixed(2)} ${seg.cy1.toFixed(2)}, ${seg.cx2.toFixed(2)} ${seg.cy2.toFixed(2)}, ${seg.x1.toFixed(2)} ${seg.y1.toFixed(2)}`,
    );
  }
  return { d: parts.join(" "), totalLength };
}
