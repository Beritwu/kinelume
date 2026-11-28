// M6-01 — deterministic multi-language segmentation & CJK Kinsoku line breaking.
//
// Pure typography primitives shared by the auto-fit guard, the responsive grid
// and the shorthand macro expander. Everything here is deterministic: the same
// text/locale/width always yields the same break units and lines.
//
// Word segmentation uses `Intl.Segmenter(locale, { granularity: "word" })`. The
// segmenter keeps Latin words intact; a segment that contains CJK/Hangul
// characters is additionally split into break units (CJK permits a line break
// between characters). Widths are measured in "em" units per character so the
// result does not depend on a font binary: wide (East-Asian) characters are one
// em, Latin letters/digits roughly half an em, whitespace a quarter em.
//
// Kinsoku (禁則処理):
//   - a line may not START with closing punctuation (`。，、！？》」）】；：…`);
//   - a line may not END with opening punctuation (`「《（【`).
// When a break would violate a rule the offending glyph is kept with its
// neighbour (the line may exceed the width by one glyph), which is always
// preferable to stranding punctuation.

/** The locales this module is specified for. */
export const TEXT_LAYOUT_LOCALES = ["zh", "en", "ja", "ko"] as const;
export type TextLayoutLocale = (typeof TEXT_LAYOUT_LOCALES)[number];

/** Characters that must never begin a line (CJK Kinsoku line-start set). */
export const KINSOKU_LINE_START_FORBIDDEN = [
  "。",
  "，",
  "、",
  "！",
  "？",
  "：",
  "；",
  "）",
  "】",
  "》",
  "」",
  "』",
  "〉",
  "〕",
  "｝",
  "〗",
  "〙",
  "〛",
  "…",
  "‥",
  "・",
  "ー",
  "々",
  "ゝ",
  "ゞ",
  "ヽ",
  "ヾ",
  "”",
  "’",
  ",",
  ".",
  "!",
  "?",
  ";",
  ":",
  "%",
  ")",
  "]",
  "}",
] as const;

/** Characters that must never end a line (opening punctuation). */
export const KINSOKU_LINE_END_FORBIDDEN = [
  "「",
  "『",
  "（",
  "【",
  "《",
  "〈",
  "〔",
  "｛",
  "〖",
  "〘",
  "〚",
  "“",
  "‘",
  "(",
  "[",
  "{",
] as const;

const LINE_START_FORBIDDEN = new Set<string>(KINSOKU_LINE_START_FORBIDDEN);
const LINE_END_FORBIDDEN = new Set<string>(KINSOKU_LINE_END_FORBIDDEN);

const CJK_CHAR = /[ᄀ-ᇿ⺀-⿿、-〿぀-ヿ㄰-㆏㐀-䶿一-鿿ꥠ-꥿가-힯豈-﫿︰-﹏＀-￯]/u;
const EMOJI_CHAR = /[\u{1f300}-\u{1faff}\u{2600}-\u{27bf}]/u;
const COMBINING_MARK = /\p{M}/u;
const WHITESPACE = /\s/u;

/** True when `ch` belongs to a CJK/Hangul block (including CJK punctuation). */
export function isCjkChar(ch: string): boolean {
  return CJK_CHAR.test(ch);
}

/** True when `ch` is rendered full-width (CJK or emoji). */
export function isWideChar(ch: string): boolean {
  return CJK_CHAR.test(ch) || EMOJI_CHAR.test(ch);
}

/** True when a line must not begin with `ch`. */
export function isLineStartForbidden(ch: string): boolean {
  return LINE_START_FORBIDDEN.has(ch);
}

/** True when a line must not end with `ch`. */
export function isLineEndForbidden(ch: string): boolean {
  return LINE_END_FORBIDDEN.has(ch);
}

/**
 * Approximate display width of one character in em units.
 *
 * Deterministic by construction (no font metrics):
 *   - combining marks 0,
 *   - whitespace 0.25,
 *   - wide (CJK / emoji) 1.0,
 *   - uppercase Latin & digits 0.6,
 *   - lowercase Latin 0.5,
 *   - other ASCII 0.35,
 *   - every other letter 0.6.
 */
export function charWidthEm(ch: string): number {
  if (ch.length === 0) return 0;
  if (COMBINING_MARK.test(ch)) return 0;
  if (WHITESPACE.test(ch)) return 0.25;
  if (isWideChar(ch)) return 1;
  if (/[A-Z0-9]/u.test(ch)) return 0.6;
  if (/[a-z]/u.test(ch)) return 0.5;
  if ((ch.codePointAt(0) ?? 0) <= 0x7f) return 0.35;
  return 0.6;
}

/** Sum of {@link charWidthEm} over the characters of `text`. */
export function measureTextEm(text: string): number {
  let total = 0;
  for (const ch of text) total += charWidthEm(ch);
  return total;
}

/** Measured width of `text` in pixels at `fontPx`. */
export function measureTextWidth(text: string, fontPx: number): number {
  if (!Number.isFinite(fontPx) || fontPx <= 0) {
    throw new RangeError("fontPx must be a finite number > 0");
  }
  return measureTextEm(text) * fontPx;
}

function assertLocale(locale: string): asserts locale is TextLayoutLocale {
  if (!(TEXT_LAYOUT_LOCALES as readonly string[]).includes(locale)) {
    throw new RangeError(
      `unsupported text-layout locale ${JSON.stringify(locale)}; expected one of ${TEXT_LAYOUT_LOCALES.join(", ")}`,
    );
  }
}

function firstChar(text: string): string {
  for (const ch of text) return ch;
  return "";
}

const segmenters = new Map<TextLayoutLocale, Intl.Segmenter>();

function segmenterFor(locale: TextLayoutLocale): Intl.Segmenter {
  let segmenter = segmenters.get(locale);
  if (segmenter === undefined) {
    segmenter = new Intl.Segmenter(locale, { granularity: "word" });
    segmenters.set(locale, segmenter);
  }
  return segmenter;
}

/**
 * Split `text` into line-break units.
 *
 * Latin words/digits stay intact; CJK/Hangul words are broken into individual
 * characters; every whitespace run becomes a single `" "` unit. The returned
 * units concatenate back to the input with whitespace normalised to one space
 * per run (explicit newlines are handled by {@link wrapTextLines}).
 */
export function segmentBreakUnits(text: string, locale: TextLayoutLocale): readonly string[] {
  assertLocale(locale);
  const units: string[] = [];
  for (const part of segmenterFor(locale).segment(text)) {
    const raw = part.segment;
    if (raw.length === 0) continue;
    if (/^\s+$/u.test(raw)) {
      units.push(" ");
      continue;
    }
    if (CJK_CHAR.test(raw)) {
      for (const ch of raw) {
        units.push(WHITESPACE.test(ch) ? " " : ch);
      }
      continue;
    }
    units.push(raw);
  }
  return units;
}

interface WrapSpec {
  readonly maxWidthPx: number;
  readonly fontPx: number;
}

/**
 * Split trailing opening punctuation (and any trailing whitespace) off a line
 * so it can be carried to the next line (Kinsoku line-end rule).
 */
function splitTrailingOpeners(text: string): readonly [string, string] {
  let end = text.length;
  while (end > 0 && WHITESPACE.test(text[end - 1] as string)) end -= 1;
  let cut = end;
  while (cut > 0 && LINE_END_FORBIDDEN.has(text[cut - 1] as string)) cut -= 1;
  if (cut === 0) return [text.slice(0, end), ""];
  return [text.slice(0, cut), text.slice(cut, end)];
}

function wrapParagraph(paragraph: string, locale: TextLayoutLocale, spec: WrapSpec): string[] {
  const units = segmentBreakUnits(paragraph, locale);
  const spaceWidth = measureTextWidth(" ", spec.fontPx);
  const lines: string[] = [];

  let current = "";
  let currentWidth = 0;

  const flush = (carry: string): void => {
    const trimmed = current.replace(/\s+$/u, "");
    if (trimmed.length > 0) lines.push(trimmed);
    current = carry;
    currentWidth = measureTextWidth(carry, spec.fontPx);
  };

  for (const unit of units) {
    if (unit === " ") {
      if (current.length === 0) continue;
      if (currentWidth + spaceWidth <= spec.maxWidthPx) {
        current += " ";
        currentWidth += spaceWidth;
      }
      // A space that does not fit is dropped; the break happens at the next glyph.
      continue;
    }

    const unitWidth = measureTextWidth(unit, spec.fontPx);

    if (current.length === 0) {
      current = unit;
      currentWidth = unitWidth;
      continue;
    }

    if (currentWidth + unitWidth <= spec.maxWidthPx) {
      current += unit;
      currentWidth += unitWidth;
      continue;
    }

    // Kinsoku line-start: never strand closing punctuation at the next line's head.
    if (isLineStartForbidden(firstChar(unit))) {
      current += unit;
      currentWidth += unitWidth;
      continue;
    }

    // Kinsoku line-end: never leave opening punctuation at the previous line's tail.
    const [kept, carry] = splitTrailingOpeners(current);
    current = kept;
    flush(carry);
    current = carry + unit;
    currentWidth = measureTextWidth(current, spec.fontPx);
  }

  flush("");
  return lines;
}

/** Specification for {@link wrapTextLines}. */
export interface WrapTextSpec {
  readonly text: string;
  readonly locale: TextLayoutLocale;
  /** Available line width in pixels. Must be finite and > 0. */
  readonly maxWidthPx: number;
  /** Font size in pixels used to measure widths. Must be finite and > 0. */
  readonly fontPx: number;
}

/**
 * Deterministically wrap `text` into lines that satisfy the CJK Kinsoku rules.
 *
 * Explicit `\n` starts a new paragraph; blank paragraphs are preserved as empty
 * lines when the input has more than one paragraph. A single glyph wider than
 * `maxWidthPx` is returned alone rather than dropped (no silent clipping).
 */
export function wrapTextLines(spec: WrapTextSpec): readonly string[] {
  assertLocale(spec.locale);
  if (!Number.isFinite(spec.maxWidthPx) || spec.maxWidthPx <= 0) {
    throw new RangeError("maxWidthPx must be a finite number > 0");
  }
  if (!Number.isFinite(spec.fontPx) || spec.fontPx <= 0) {
    throw new RangeError("fontPx must be a finite number > 0");
  }
  const paragraphs = spec.text.split(/\r?\n/u);
  if (paragraphs.length === 1 && paragraphs[0] === "") return [];

  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    if (paragraph.length === 0) {
      if (paragraphs.length > 1) lines.push("");
      continue;
    }
    lines.push(...wrapParagraph(paragraph, spec.locale, spec));
  }
  return lines;
}
