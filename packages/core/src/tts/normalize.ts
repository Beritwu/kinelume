// FP34-tts-provider (phase A) — the deterministic narration text normalizer
// (ACR-FACTORY-FP34-002 §6 item 1; owner listening decision 2026-10-17).
//
// MeloTTS's own front end does not read Arabic numerals, percent signs, times,
// dates, decimals, version strings or thousands separators the way a Mandarin
// narrator does (and reads some of them wrongly). This module is a PURE,
// DETERMINISTIC function that rewrites those numeric forms into their Mandarin
// reading BEFORE the text reaches the engine, and it NEVER guesses: anything
// numeric it does not recognise is passed through byte-for-byte and reported in
// `unnormalizedFragments`.
//
// Integer reading follows the `cn2an` `an2cn` convention (the owner named that
// library); it is implemented here in-tree rather than by adding a dependency,
// because the workspace lockfile is frozen and the module must stay offline and
// deterministic. Rule table (also recorded in the node document §6 and the proof):
//
//   98%        -> 百分之九十八          0.5%     -> 百分之零点五
//   12.5       -> 十二点五              3.14     -> 三点一四
//   -5.5       -> 负五点五
//   12:30      -> 十二点三十分          12:00    -> 十二点整     9:05 -> 九点零五分
//   3.11.15    -> 三点十一点十五
//   2026-10-17 -> 二零二六年十月十七日   2026/10/17 -> 二零二六年十月十七日
//   1,234.56   -> 一千二百三十四点五六
//   2026年     -> 二零二六年
//   <integer>  -> an2cn reading (3 -> 三, 10 -> 十, 101 -> 一百零一)

/** The normalizer's deterministic output. */
export interface NormalizeResult {
  /** The text handed to the engine (never contains a normalised numeral). */
  readonly text: string;
  /**
   * Numeric-looking spans the normalizer recognised as "needs reading" but has no
   * rule for (for example `1,23`, `12:60`, `2026-13-45`, a digit run glued to an
   * ASCII word). They are passed through unchanged, in order of appearance.
   */
  readonly unnormalizedFragments: readonly string[];
}

const DIGIT_WORDS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;
const POSITION_UNITS = ["千", "百", "十", ""] as const;
const BIG_UNITS = ["", "万", "亿", "万亿", "亿亿"] as const;

function digitWord(code: number): string {
  return DIGIT_WORDS[code] ?? "零";
}

function readFraction(fraction: string): string {
  let out = "";
  for (let i = 0; i < fraction.length; i += 1) {
    out += digitWord(fraction.charCodeAt(i) - 48);
  }
  return out;
}

/** Reads one 4-digit group (leading-zero handling); optionally trims a leading 一十. */
function readGroup(padded: string, trimLeadingTen: boolean): string {
  let result = "";
  let zeroPending = false;
  for (let i = 0; i < 4; i += 1) {
    const digit = padded.charCodeAt(i) - 48;
    if (digit === 0) {
      zeroPending = true;
      continue;
    }
    if (zeroPending && result.length > 0) result += "零";
    zeroPending = false;
    result += digitWord(digit) + (POSITION_UNITS[i] ?? "");
  }
  if (trimLeadingTen && result.startsWith("一十")) result = result.slice(1);
  return result;
}

/** Reads a non-negative decimal-digit integer using the `an2cn` convention. */
function readInteger(digits: string): string {
  if (/^0+$/.test(digits)) return "零";
  const significant = digits.replace(/^0+(?=\d)/, "");
  const groups: string[] = [];
  for (let end = significant.length; end > 0; end -= 4) {
    groups.unshift(significant.slice(Math.max(0, end - 4), end));
  }
  const total = groups.length;
  let out = "";
  let emitted = false;
  let pendingZero = false;
  for (let i = 0; i < total; i += 1) {
    const group = groups[i] as string;
    const value = Number(group);
    if (value === 0) {
      if (emitted) pendingZero = true;
      continue;
    }
    const bigUnit = BIG_UNITS[total - 1 - i] ?? "";
    const padded = group.padStart(4, "0");
    const groupText = readGroup(padded, !emitted);
    if (emitted && (pendingZero || padded.startsWith("0"))) out += "零";
    out += groupText + bigUnit;
    emitted = true;
    pendingZero = false;
  }
  return out === "" ? "零" : out;
}

/** Reads a signed decimal-digit integer (`-5` -> 负五). */
function readSignedInteger(digits: string): string {
  return digits.startsWith("-") ? "负" + readInteger(digits.slice(1)) : readInteger(digits);
}

/** Reads a decimal number (`-5.5` -> 负五点五, `12.5` -> 十二点五). */
function readDecimal(body: string): string {
  const negative = body.startsWith("-");
  const unsigned = negative ? body.slice(1) : body;
  const dot = unsigned.indexOf(".");
  const integerPart = dot === -1 ? unsigned : unsigned.slice(0, dot);
  const fractionPart = dot === -1 ? "" : unsigned.slice(dot + 1);
  const text =
    readInteger(integerPart) + (fractionPart.length > 0 ? "点" + readFraction(fractionPart) : "");
  return negative ? "负" + text : text;
}

function readYear(year: string): string {
  return readFraction(year);
}

interface Classified {
  /** `null` means "no rule matched": pass through and report the fragment. */
  readonly value: string | null;
}

const DATE = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/;
const TIME = /^(\d{1,2}):(\d{2})$/;
const VERSION = /^\d+(?:\.\d+){2,}$/;
const THOUSANDS = /^-?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const DECIMAL = /^-?\d+\.\d+$/;
const PERCENT = /^(-?\d+(?:\.\d+)?)%$/;
const INTEGER = /^-?\d+$/;

function classify(body: string, hasPercent: boolean, followingChar: string): Classified {
  if (hasPercent) {
    const match = PERCENT.exec(body);
    if (match === null) return { value: null };
    return { value: "百分之" + readDecimal(match[1] as string) };
  }

  const date = DATE.exec(body);
  if (date !== null) {
    const month = Number(date[3]);
    const day = Number(date[4]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return { value: null };
    return {
      value:
        readYear(date[1] as string) +
        "年" +
        readInteger(String(month)) +
        "月" +
        readInteger(String(day)) +
        "日",
    };
  }

  const time = TIME.exec(body);
  if (time !== null) {
    const hour = Number(time[1]);
    const minute = Number(time[2]);
    if (hour > 23 || minute > 59) return { value: null };
    const hourText = readInteger(String(hour));
    if (minute === 0) return { value: hourText + "点整" };
    const minuteText = minute < 10 ? "零" + readInteger(String(minute)) : readInteger(String(minute));
    return { value: hourText + "点" + minuteText + "分" };
  }

  if (VERSION.test(body)) {
    return { value: body.split(".").map((part) => readInteger(part)).join("点") };
  }

  if (THOUSANDS.test(body)) {
    return { value: readDecimal(body.replace(/,/g, "")) };
  }

  if (DECIMAL.test(body)) {
    return { value: readDecimal(body) };
  }

  if (INTEGER.test(body)) {
    const negative = body.startsWith("-");
    const digits = negative ? body.slice(1) : body;
    // A standalone four-digit integer immediately followed by 年 is a YEAR and is
    // read digit by digit (`2026年` -> 二零二六年); the 年 itself is left in place.
    if (!negative && digits.length === 4 && followingChar === "年") {
      return { value: readFraction(digits) };
    }
    return { value: readSignedInteger(body) };
  }

  return { value: null };
}

const NUMBER_TOKEN = /\d+(?:[.,:/-]\d+)*/g;

function isAsciiLetter(ch: string): boolean {
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z");
}

function isSignBoundary(ch: string): boolean {
  return !isAsciiLetter(ch) && !(ch >= "0" && ch <= "9");
}

/**
 * Rewrites the numeric forms in `text` into their Mandarin reading. Pure and
 * deterministic: the same input always yields the same {@link NormalizeResult},
 * and normalising an already-normalised string is a no-op.
 */
export function normalizeNarration(text: string): NormalizeResult {
  let out = "";
  const fragments: string[] = [];
  let last = 0;
  NUMBER_TOKEN.lastIndex = 0;
  let match = NUMBER_TOKEN.exec(text);
  while (match !== null) {
    const rawStart = match.index;
    const rawEnd = rawStart + match[0].length;

    let start = rawStart;
    if (start > 0 && text[start - 1] === "-" && (start - 1 === 0 || isSignBoundary(text[start - 2] as string))) {
      start -= 1;
    }
    let end = rawEnd;
    let hasPercent = false;
    if (text[end] === "%") {
      hasPercent = true;
      end += 1;
    }

    const token = text.slice(start, end);
    const before = start > 0 ? (text[start - 1] as string) : "";
    const after = end < text.length ? (text[end] as string) : "";
    const embedded = isAsciiLetter(before) || isAsciiLetter(after);

    const { value } = embedded ? { value: null } : classify(token, hasPercent, after);
    out += text.slice(last, start);
    if (value === null) {
      out += token;
      fragments.push(token);
    } else {
      out += value;
    }
    last = end;
    match = NUMBER_TOKEN.exec(text);
  }
  out += text.slice(last);
  return { text: out, unnormalizedFragments: fragments };
}
