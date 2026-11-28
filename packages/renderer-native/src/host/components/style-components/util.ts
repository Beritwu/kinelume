// M5-01 — shared deterministic helpers for the native procedural art components.
//
// Everything here is a pure function of its arguments. No wall clock, no
// `Math.random`, no network: layout jitter comes from the host-provided seeded
// `rng`, and animation comes from `frame` + `fps`.

import type { FrameComponentRng } from "@motion/core/frame-component";

export const SANS_STACK =
  "'Inter', 'Noto Sans CJK SC', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
export const DISPLAY_STACK =
  "'Inter', 'Arial Black', 'Noto Sans CJK SC', -apple-system, BlinkMacSystemFont, sans-serif";
export const SERIF_STACK =
  "'Cormorant Garamond', 'Playfair Display', 'Times New Roman', 'Noto Serif CJK SC', serif";
export const CJK_STACK =
  "'Noto Sans CJK SC', 'Noto Serif CJK SC', 'Hiragino Mincho ProN', 'Songti SC', serif";

export function clamp(value: number, minimum: number, maximum: number): number {
  return value < minimum ? minimum : value > maximum ? maximum : value;
}

export function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

/** Finite integer clamp (defensive against a bad direct call). */
export function clampInt(value: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return minimum;
  return Math.round(clamp(value, minimum, maximum));
}

/** Stable 32-bit FNV-1a hash of a string. */
export function hashString32(input: string): number {
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** SVG-id-safe deterministic namespace for one component instance. */
export function svgNamespace(
  algorithm: string,
  props: unknown,
  width: number,
  height: number,
): string {
  const hash = hashString32(`${algorithm}|${width}x${height}|${JSON.stringify(props)}`);
  return `vm-${algorithm}-${hash.toString(16).padStart(8, "0")}`;
}

/** Draw one deterministic unit value in `[0, 1)` from the host rng. */
export function nextUnit(rng: FrameComponentRng): number {
  const value = rng.next();
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 0.999999;
  return value;
}

/** Draw a deterministic value in `[minimum, maximum)`. */
export function nextRange(rng: FrameComponentRng, minimum: number, maximum: number): number {
  return minimum + nextUnit(rng) * (maximum - minimum);
}

/** Fixed-decimal string for an SVG numeric attribute. */
export function fmt(value: number, digits = 2): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "0";
}

/** Point on a circle. */
export function polar(
  cx: number,
  cy: number,
  radius: number,
  angleRadians: number,
): [number, number] {
  return [cx + Math.cos(angleRadians) * radius, cy + Math.sin(angleRadians) * radius];
}

/** Positive modulo, safe for negative frames/seeks. */
export function wrap(value: number, span: number): number {
  if (!Number.isFinite(span) || span <= 0) return 0;
  return ((value % span) + span) % span;
}

/**
 * Animation clock frame for a capture.
 *
 * The host mounts at frame 0 and the single-frame CDP engine warms up by seeking
 * to frame 1 before it captures frame 0. If those two commits rasterise even
 * slightly differently (a sub-pixel circle or hairline AA edge), a screenshot
 * taken between them can observe a partially repainted surface, which breaks
 * byte-identical determinism. Rendering the opening frame exactly like frame 1
 * removes that window while leaving every later frame at full 30 fps.
 */
export function animationFrameFor(frame: number): number {
  return frame === 0 ? 1 : frame;
}
