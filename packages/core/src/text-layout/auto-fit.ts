// M6-01 — slot overflow guard & auto-fit.
//
// Before any frame is rendered a text slot is measured purely: the largest font
// scale in `[minFontScale, 1.0]` whose wrapped line count still fits `maxLines`.
// The search is a fixed-iteration binary search, so it is deterministic.
//
// When even the minimum scale overflows the slot returns a STRUCTURED failure
// (`SLOT_TEXT_OVERFLOW`) carrying the measured line count, the line budget and a
// suggested character budget. It never clips, truncates or silently drops text.

import { charWidthEm, wrapTextLines, type TextLayoutLocale } from "./segment.js";

/** Default minimum font scale (a 28 % reduction from the base size). */
export const AUTO_FIT_DEFAULT_MIN_SCALE = 0.72;
/** Default line-height multiplier. */
export const AUTO_FIT_DEFAULT_LINE_HEIGHT = 1.2;

/** Input to {@link autoFitTextSlot}. */
export interface AutoFitTextSlotSpec {
  readonly text: string;
  /** Available slot width in pixels. */
  readonly maxWidthPx: number;
  /** Font size at scale 1.0. */
  readonly baseFontPx: number;
  /** Maximum number of wrapped lines the slot admits. */
  readonly maxLines: number;
  /** Lower bound of the binary search; defaults to {@link AUTO_FIT_DEFAULT_MIN_SCALE}. */
  readonly minFontScale?: number;
  /** Line-height multiplier used for the returned pixel height. */
  readonly lineHeight?: number;
  readonly locale: TextLayoutLocale;
}

/** Successful fit: every line is present in `lines`. */
export interface AutoFitSuccess {
  readonly ok: true;
  /** Font size actually chosen (may be fractional). */
  readonly fontPx: number;
  /** Chosen scale in `[minFontScale, 1.0]`. */
  readonly scale: number;
  readonly lines: readonly string[];
  readonly lineCount: number;
  readonly lineHeightPx: number;
}

/** Fail-closed overflow: the slot cannot hold the text at the minimum scale. */
export interface AutoFitOverflow {
  readonly ok: false;
  readonly code: "SLOT_TEXT_OVERFLOW";
  /** Lines produced at the minimum scale (the best achievable). */
  readonly measuredLines: number;
  readonly maxLines: number;
  /** Rough character budget that would fit at the base font size. */
  readonly suggestedMaxChars: number;
  readonly message: string;
}

export type AutoFitResult = AutoFitSuccess | AutoFitOverflow;

const AUTO_FIT_ITERATIONS = 32;

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a finite number > 0`);
  }
}

function suggestMaxChars(
  text: string,
  baseFontPx: number,
  maxWidthPx: number,
  maxLines: number,
): number {
  const characters = [...text].filter((ch) => !/\s/u.test(ch));
  if (characters.length === 0) return 0;
  const totalEm = characters.reduce((sum, ch) => sum + charWidthEm(ch), 0);
  const averageEm = totalEm / characters.length;
  const averagePx = Math.max(1e-6, averageEm * baseFontPx);
  const perLine = Math.max(0, Math.floor(maxWidthPx / averagePx));
  return perLine * maxLines;
}

function linesAt(spec: AutoFitTextSlotSpec, scale: number): readonly string[] {
  return wrapTextLines({
    text: spec.text,
    locale: spec.locale,
    maxWidthPx: spec.maxWidthPx,
    fontPx: spec.baseFontPx * scale,
  });
}

/**
 * Binary-search the largest font scale in `[minFontScale, 1.0]` that keeps the
 * wrapped text within `maxLines`.
 *
 * @throws RangeError for invalid numeric input (`maxWidthPx`, `baseFontPx`,
 *   `maxLines`, `minFontScale`, `lineHeight`).
 */
export function autoFitTextSlot(spec: AutoFitTextSlotSpec): AutoFitResult {
  assertPositiveFinite(spec.maxWidthPx, "maxWidthPx");
  assertPositiveFinite(spec.baseFontPx, "baseFontPx");
  if (!Number.isInteger(spec.maxLines) || spec.maxLines < 1) {
    throw new RangeError("maxLines must be an integer >= 1");
  }
  const minFontScale = spec.minFontScale ?? AUTO_FIT_DEFAULT_MIN_SCALE;
  if (!Number.isFinite(minFontScale) || minFontScale <= 0 || minFontScale > 1) {
    throw new RangeError("minFontScale must be in (0, 1]");
  }
  const lineHeight = spec.lineHeight ?? AUTO_FIT_DEFAULT_LINE_HEIGHT;
  assertPositiveFinite(lineHeight, "lineHeight");

  const minimumLines = linesAt(spec, minFontScale);
  if (minimumLines.length > spec.maxLines) {
    const suggestedMaxChars = suggestMaxChars(
      spec.text,
      spec.baseFontPx,
      spec.maxWidthPx,
      spec.maxLines,
    );
    return {
      ok: false,
      code: "SLOT_TEXT_OVERFLOW",
      measuredLines: minimumLines.length,
      maxLines: spec.maxLines,
      suggestedMaxChars,
      message:
        `Text needs ${minimumLines.length} line(s) at the minimum scale ${minFontScale} but the ` +
        `slot allows ${spec.maxLines}; shorten the text to about ${suggestedMaxChars} ` +
        "characters, raise maxLines, or widen the slot.",
    };
  }

  const fullScaleLines = linesAt(spec, 1);
  let scale: number;
  let lines: readonly string[];
  if (fullScaleLines.length <= spec.maxLines) {
    scale = 1;
    lines = fullScaleLines;
  } else {
    let low = minFontScale;
    let high = 1;
    for (let i = 0; i < AUTO_FIT_ITERATIONS; i += 1) {
      const mid = (low + high) / 2;
      if (linesAt(spec, mid).length <= spec.maxLines) {
        low = mid;
      } else {
        high = mid;
      }
    }
    // Round down to 6 decimals so the returned scale never rounds UP into overflow.
    scale = Math.max(minFontScale, Math.floor(low * 1e6) / 1e6);
    lines = linesAt(spec, scale);
  }

  const fontPx = spec.baseFontPx * scale;
  return {
    ok: true,
    fontPx,
    scale,
    lines,
    lineCount: lines.length,
    lineHeightPx: fontPx * lineHeight,
  };
}
