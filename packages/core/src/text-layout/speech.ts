// M6-01 — locale-aware speech normalization & frame-budget estimation.
//
// A narrator must not be handed raw markup-like numeric forms. This module is a
// pure, deterministic pre-pass that rewrites versions, multipliers, percentages
// and currency into spoken forms for `zh`, `en`, `ja` and `ko`:
//
//   v2.4   -> 二点四版本            / version two point four
//   270×   -> 两百七十倍            / 270 times
//   25%    -> 百分之二十五          / 25 percent
//   $12.50 -> 十二点五美元          / 12.50 dollars
//
// It also estimates a narration frame budget from per-locale speaking rates
// (`zh` 4.0 chars/s, `en` 2.7 words/s, `ja` 6.5 kana/s, `ko` 4.5 chars/s), so a
// shot can be sized before TTS runs.

/** Locales supported by the speech pre-pass. */
export const SPEECH_LOCALES = ["zh", "en", "ja", "ko"] as const;
export type SpeechLocale = (typeof SPEECH_LOCALES)[number];

/** The unit a locale's speaking rate is expressed in. */
export type SpeechUnit = "chars" | "words" | "kana";

/** One locale's deterministic speaking rate. */
export interface SpeechRate {
  readonly unit: SpeechUnit;
  readonly unitsPerSecond: number;
}

/** Per-locale speaking rates (the node's frame-budget contract). */
export const SPEECH_RATES: Readonly<Record<SpeechLocale, SpeechRate>> = Object.freeze({
  zh: Object.freeze({ unit: "chars", unitsPerSecond: 4.0 }),
  en: Object.freeze({ unit: "words", unitsPerSecond: 2.7 }),
  ja: Object.freeze({ unit: "kana", unitsPerSecond: 6.5 }),
  ko: Object.freeze({ unit: "chars", unitsPerSecond: 4.5 }),
});

/** Kind of numeric form that was normalised. */
export type SpeechReplacementKind = "version" | "multiplier" | "percent" | "currency";

/** One normalisation step, retained for verification and provenance. */
export interface SpeechReplacement {
  readonly kind: SpeechReplacementKind;
  readonly source: string;
  readonly replacement: string;
}

/** Result of {@link normalizeSpeechText}. */
export interface SpeechNormalization {
  readonly text: string;
  readonly replacements: readonly SpeechReplacement[];
}

/** Result of {@link estimateSpeechBudget}. */
export interface SpeechBudget {
  readonly locale: SpeechLocale;
  readonly unit: SpeechUnit;
  readonly units: number;
  readonly unitsPerSecond: number;
  readonly durationMs: number;
  readonly frames: number;
}

/* ------------------------------------------------------------- number reading */

const ZH_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;
const ZH_POSITIONS = ["千", "百", "十", ""] as const;
const ZH_BIG_UNITS = ["", "万", "亿", "万亿"] as const;

function readChineseInteger(digits: string): string {
  if (!/^\d+$/u.test(digits)) return digits;
  if (/^0+$/u.test(digits)) return "零";
  const significant = digits.replace(/^0+(?=\d)/u, "");
  const groups: string[] = [];
  for (let end = significant.length; end > 0; end -= 4) {
    groups.unshift(significant.slice(Math.max(0, end - 4), end));
  }

  let out = "";
  let emitted = false;
  let pendingZero = false;
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index] as string;
    if (Number(group) === 0) {
      if (emitted) pendingZero = true;
      continue;
    }
    const padded = group.padStart(4, "0");
    let groupText = "";
    let zeroPending = false;
    for (let position = 0; position < 4; position += 1) {
      const digit = padded.charCodeAt(position) - 48;
      if (digit === 0) {
        zeroPending = true;
        continue;
      }
      if (zeroPending && groupText.length > 0) groupText += "零";
      zeroPending = false;
      groupText += (ZH_DIGITS[digit] as string) + (ZH_POSITIONS[position] as string);
    }
    if (emitted && (pendingZero || padded.startsWith("0"))) out += "零";
    if (!emitted && groupText.startsWith("一十")) groupText = groupText.slice(1);
    out += groupText + (ZH_BIG_UNITS[groups.length - 1 - index] ?? "");
    emitted = true;
    pendingZero = false;
  }

  if (out === "") return "零";
  // Colloquial leading "两" (两百七十, 两千) as required for multipliers.
  if (out.startsWith("二") && /^[百千万亿]/u.test(out.slice(1))) out = `两${out.slice(1)}`;
  return out;
}

const EN_ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
] as const;
const EN_TENS = [
  "",
  "",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
] as const;

function readEnglishBelowThousand(value: number): string {
  if (value < 20) return EN_ONES[value] as string;
  if (value < 100) {
    const tens = EN_TENS[Math.floor(value / 10)] as string;
    const rest = value % 10;
    return rest === 0 ? tens : `${tens}-${EN_ONES[rest] as string}`;
  }
  const hundreds = EN_ONES[Math.floor(value / 100)] as string;
  const rest = value % 100;
  return rest === 0
    ? `${hundreds} hundred`
    : `${hundreds} hundred ${readEnglishBelowThousand(rest)}`;
}

function readEnglishInteger(digits: string): string {
  const value = Number(digits);
  if (!Number.isSafeInteger(value) || value < 0) return digits;
  if (value === 0) return "zero";
  const scales: ReadonlyArray<readonly [number, string]> = [
    [1_000_000_000_000, "trillion"],
    [1_000_000_000, "billion"],
    [1_000_000, "million"],
    [1_000, "thousand"],
  ];
  const parts: string[] = [];
  let remaining = value;
  for (const [size, name] of scales) {
    if (remaining >= size) {
      parts.push(`${readEnglishBelowThousand(Math.floor(remaining / size))} ${name}`);
      remaining %= size;
    }
  }
  if (remaining > 0) parts.push(readEnglishBelowThousand(remaining));
  return parts.join(" ");
}

function splitQuantity(raw: string): { negative: boolean; integer: string; fraction: string } {
  const cleaned = raw.replace(/,/gu, "");
  const negative = cleaned.startsWith("-");
  const unsigned = negative ? cleaned.slice(1) : cleaned;
  const dot = unsigned.indexOf(".");
  return {
    negative,
    integer: dot === -1 ? unsigned : unsigned.slice(0, dot),
    fraction: dot === -1 ? "" : unsigned.slice(dot + 1).replace(/0+$/u, ""),
  };
}

function readChineseQuantity(raw: string): string {
  const { negative, integer, fraction } = splitQuantity(raw);
  const integerText = readChineseInteger(integer.length === 0 ? "0" : integer);
  const fractionText = [...fraction].map((digit) => ZH_DIGITS[Number(digit)] as string).join("");
  const value = fractionText.length > 0 ? `${integerText}点${fractionText}` : integerText;
  return negative ? `负${value}` : value;
}

function normalizeAmount(raw: string): string {
  return raw.replace(/,/gu, "");
}

/* --------------------------------------------------------------- normalising */

interface CurrencyUnits {
  readonly zh: string;
  readonly en: string;
  readonly ja: string;
  readonly ko: string;
}

const CURRENCY_UNITS: Readonly<Record<string, CurrencyUnits>> = Object.freeze({
  "¥": Object.freeze({ zh: "元", en: "yuan", ja: "円", ko: "원" }),
  "￥": Object.freeze({ zh: "元", en: "yuan", ja: "円", ko: "원" }),
  CNY: Object.freeze({ zh: "元", en: "yuan", ja: "円", ko: "원" }),
  元: Object.freeze({ zh: "元", en: "yuan", ja: "円", ko: "원" }),
  $: Object.freeze({ zh: "美元", en: "dollars", ja: "ドル", ko: "달러" }),
  USD: Object.freeze({ zh: "美元", en: "dollars", ja: "ドル", ko: "달러" }),
  美元: Object.freeze({ zh: "美元", en: "dollars", ja: "ドル", ko: "달러" }),
  "€": Object.freeze({ zh: "欧元", en: "euros", ja: "ユーロ", ko: "유로" }),
  EUR: Object.freeze({ zh: "欧元", en: "euros", ja: "ユーロ", ko: "유로" }),
  欧元: Object.freeze({ zh: "欧元", en: "euros", ja: "ユーロ", ko: "유로" }),
  "£": Object.freeze({ zh: "英镑", en: "pounds", ja: "ポンド", ko: "파운드" }),
  GBP: Object.freeze({ zh: "英镑", en: "pounds", ja: "ポンド", ko: "파운드" }),
  英镑: Object.freeze({ zh: "英镑", en: "pounds", ja: "ポンド", ko: "파운드" }),
});

function currencyText(amount: string, units: CurrencyUnits, locale: SpeechLocale): string {
  switch (locale) {
    case "zh":
    case "ja":
      return `${readChineseQuantity(amount)}${units[locale]}`;
    case "ko":
      return `${normalizeAmount(amount)} ${units.ko}`;
    case "en":
      return `${normalizeAmount(amount)} ${units.en}`;
  }
}

function replaceMatches(
  text: string,
  pattern: RegExp,
  kind: SpeechReplacementKind,
  replacer: (match: RegExpExecArray) => string,
  replacements: SpeechReplacement[],
): string {
  pattern.lastIndex = 0;
  let out = "";
  let last = 0;
  let match = pattern.exec(text);
  while (match !== null) {
    out += text.slice(last, match.index);
    const replacement = replacer(match);
    out += replacement;
    replacements.push({ kind, source: match[0], replacement });
    last = match.index + match[0].length;
    if (match[0].length === 0) pattern.lastIndex += 1;
    match = pattern.exec(text);
  }
  out += text.slice(last);
  return out;
}

const VERSION_PATTERN = /(?<![\p{L}\p{N}])v(\d+(?:\.\d+)+)(?![\p{L}\p{N}])/giu;
const CURRENCY_SYMBOL_PATTERN = /([¥￥$€£])\s?(-?\d[\d,]*(?:\.\d+)?)/gu;
const CURRENCY_SUFFIX_PATTERN = /(-?\d[\d,]*(?:\.\d+)?)\s*(元|美元|欧元|英镑|CNY|USD|EUR|GBP)/gu;
const PERCENT_PATTERN = /(-?\d[\d,]*(?:\.\d+)?)\s*%/gu;
const MULTIPLIER_PATTERN = /(-?\d[\d,]*(?:\.\d+)?)\s*[×✕✖]/gu;

function versionText(parts: readonly string[], locale: SpeechLocale): string {
  switch (locale) {
    case "zh":
    case "ja":
      return `${parts.map(readChineseInteger).join("点")}版本`;
    case "ko":
      return `버전 ${parts.join(".")}`;
    case "en":
      return `version ${parts.map(readEnglishInteger).join(" point ")}`;
  }
}

/**
 * Rewrite numeric forms in `text` into locale-appropriate spoken forms. Pure and
 * deterministic; the same input/locale always yields the same output.
 */
export function normalizeSpeechText(text: string, locale: SpeechLocale): SpeechNormalization {
  if (!(SPEECH_LOCALES as readonly string[]).includes(locale)) {
    throw new RangeError(
      `unsupported speech locale ${JSON.stringify(locale)}; expected one of ${SPEECH_LOCALES.join(", ")}`,
    );
  }

  const replacements: SpeechReplacement[] = [];
  let output = text;

  output = replaceMatches(
    output,
    VERSION_PATTERN,
    "version",
    (match) => versionText((match[1] as string).split("."), locale),
    replacements,
  );

  output = replaceMatches(
    output,
    CURRENCY_SYMBOL_PATTERN,
    "currency",
    (match) => {
      const units = CURRENCY_UNITS[match[1] as string] as CurrencyUnits;
      return currencyText(match[2] as string, units, locale);
    },
    replacements,
  );

  output = replaceMatches(
    output,
    CURRENCY_SUFFIX_PATTERN,
    "currency",
    (match) => {
      const units = CURRENCY_UNITS[match[2] as string] as CurrencyUnits;
      return currencyText(match[1] as string, units, locale);
    },
    replacements,
  );

  output = replaceMatches(
    output,
    PERCENT_PATTERN,
    "percent",
    (match) => {
      const amount = match[1] as string;
      switch (locale) {
        case "zh":
          return `百分之${readChineseQuantity(amount)}`;
        case "ja":
          return `${readChineseQuantity(amount)}パーセント`;
        case "ko":
          return `${normalizeAmount(amount)} 퍼센트`;
        case "en":
          return `${normalizeAmount(amount)} percent`;
      }
    },
    replacements,
  );

  output = replaceMatches(
    output,
    MULTIPLIER_PATTERN,
    "multiplier",
    (match) => {
      const amount = match[1] as string;
      switch (locale) {
        case "zh":
        case "ja":
          return `${readChineseQuantity(amount)}倍`;
        case "ko":
          return `${normalizeAmount(amount)}배`;
        case "en":
          return `${normalizeAmount(amount)} times`;
      }
    },
    replacements,
  );

  return { text: output, replacements };
}

/* ------------------------------------------------------------ frame budget */

const LATIN_WORD_PATTERN = /[\p{Script=Latin}\p{N}]+(?:['’.-][\p{Script=Latin}\p{N}]+)*/gu;
const HAN_PATTERN = /\p{Script=Han}/gu;
const KANA_PATTERN = /[\p{Script=Hiragana}\p{Script=Katakana}]/gu;
const HANGUL_PATTERN = /\p{Script=Hangul}/gu;

function countMatches(text: string, pattern: RegExp): number {
  return (text.match(pattern) ?? []).length;
}

function countSpeechUnits(text: string, locale: SpeechLocale): number {
  const latinWords = countMatches(text, LATIN_WORD_PATTERN);
  switch (locale) {
    case "zh":
      return countMatches(text, HAN_PATTERN) + latinWords;
    case "ja":
      return countMatches(text, KANA_PATTERN) + countMatches(text, HAN_PATTERN) + latinWords;
    case "ko":
      return countMatches(text, HANGUL_PATTERN) + latinWords;
    case "en":
      return latinWords;
  }
}

function assertFps(fps: number): void {
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new RangeError("fps must be a finite number > 0");
  }
}

/**
 * Estimate a narration's duration in milliseconds from the locale speaking rate.
 * Returns 0 for text with no countable speech units.
 */
export function estimateSpeechDurationMs(text: string, locale: SpeechLocale): number {
  if (!(SPEECH_LOCALES as readonly string[]).includes(locale)) {
    throw new RangeError(
      `unsupported speech locale ${JSON.stringify(locale)}; expected one of ${SPEECH_LOCALES.join(", ")}`,
    );
  }
  const units = countSpeechUnits(text, locale);
  if (units === 0) return 0;
  return (units / SPEECH_RATES[locale].unitsPerSecond) * 1000;
}

/** Estimate the number of frames a narration needs at `fps`. */
export function estimateSpeechFrames(text: string, locale: SpeechLocale, fps: number): number {
  assertFps(fps);
  const durationMs = estimateSpeechDurationMs(text, locale);
  if (durationMs === 0) return 0;
  return Math.max(1, Math.ceil((durationMs / 1000) * fps));
}

/** Full deterministic narration budget, including the counted speech units. */
export function estimateSpeechBudget(
  text: string,
  locale: SpeechLocale,
  fps: number,
): SpeechBudget {
  assertFps(fps);
  if (!(SPEECH_LOCALES as readonly string[]).includes(locale)) {
    throw new RangeError(
      `unsupported speech locale ${JSON.stringify(locale)}; expected one of ${SPEECH_LOCALES.join(", ")}`,
    );
  }
  const rate = SPEECH_RATES[locale];
  const units = countSpeechUnits(text, locale);
  const durationMs = units === 0 ? 0 : (units / rate.unitsPerSecond) * 1000;
  const frames = durationMs === 0 ? 0 : Math.max(1, Math.ceil((durationMs / 1000) * fps));
  return {
    locale,
    unit: rate.unit,
    units,
    unitsPerSecond: rate.unitsPerSecond,
    durationMs,
    frames,
  };
}
