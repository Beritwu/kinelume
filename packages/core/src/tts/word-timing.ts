// M6-01 — word-level timing & `@word:` cue resolution.
//
// A narration may or may not carry real per-word timestamps from the TTS engine.
// This module produces a deterministic {@link WordTimingTrack} either way:
//
//   - `source: "tts-native"`        — the engine really emitted word timestamps;
//   - `source: "estimated-alignment"` — a deterministic locale-aware alignment
//     fallback distributes the narration duration across spoken tokens.
//
// The honesty tag is part of the contract: callers can always tell whether a
// cue was resolved from measured timing or from an estimate.
//
// Cues are authored as `@word:<index>` (`@word:0`) or `@word:<substring>`
// (`@word:缩短`). Resolution subtracts a visual lead (`leadFrames`, default 2)
// so an animation starts slightly before the word is spoken, clamped to >= 0.

import {
  SPEECH_LOCALES,
  estimateSpeechDurationMs,
  type SpeechLocale,
} from "../text-layout/speech.js";

/** Where a track's timings came from. */
export type WordTimingSource = "tts-native" | "estimated-alignment";

/** One timed word. `text` is the spoken token, frames are integer timeline frames. */
export interface WordTiming {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly startFrame: number;
  readonly endFrame: number;
}

/** A complete, ordered word-timing track for one narration. */
export interface WordTimingTrack {
  readonly source: WordTimingSource;
  readonly fps: number;
  readonly totalDurationMs: number;
  readonly words: readonly WordTiming[];
}

/** A word timestamp supplied by a real TTS engine. */
export interface NativeWordTiming {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
}

/** Input to {@link buildWordTimingTrack}. */
export interface BuildWordTimingTrackInput {
  readonly text: string;
  readonly locale: SpeechLocale;
  /** Frames per second used to derive `startFrame` / `endFrame`. */
  readonly fps: number;
  /** Total narration duration; estimated when omitted. */
  readonly totalDurationMs?: number;
  /** Real engine timestamps; when present the track is tagged `tts-native`. */
  readonly nativeTimings?: readonly NativeWordTiming[];
}

/** Narration input accepted by {@link deriveShotDurationFromNarration}. */
export interface NarrationTimingInput {
  readonly text: string;
  readonly locale?: SpeechLocale;
  readonly totalDurationMs?: number;
  readonly wordTimings?: readonly NativeWordTiming[];
}

/** Padding around narration, either a uniform frame count or `[lead, tail]`. */
export type NarrationPadding = number | readonly [number, number];

/** The `@word:` cue prefix. */
export const WORD_CUE_PREFIX = "@word:";

/** A validated cue shape (`@word:0`, `@word:缩短`, ...). */
export type WordCue = `${typeof WORD_CUE_PREFIX}${string}`;

/** Stable timing error codes. */
export type WordTimingErrorCode =
  "INVALID_FPS" | "INVALID_TIMING" | "INVALID_WORD_CUE" | "WORD_CUE_NOT_FOUND";

/** Fail-closed word-timing error. */
export class WordTimingError extends Error {
  readonly code: WordTimingErrorCode;

  constructor(code: WordTimingErrorCode, message: string) {
    super(message);
    this.name = "WordTimingError";
    this.code = code;
  }
}

const SPOKEN_TOKEN_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{Script=Latin}\p{N}]+(?:['’.-][\p{Script=Latin}\p{N}]+)*/gu;

function assertFps(fps: number): void {
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new WordTimingError("INVALID_FPS", "fps must be a finite number > 0");
  }
}

function assertLocale(locale: string): asserts locale is SpeechLocale {
  if (!(SPEECH_LOCALES as readonly string[]).includes(locale)) {
    throw new WordTimingError(
      "INVALID_TIMING",
      `unsupported speech locale ${JSON.stringify(locale)}; expected one of ${SPEECH_LOCALES.join(", ")}`,
    );
  }
}

/** Convert milliseconds to a clamped integer frame index. */
export function msToFrame(ms: number, fps: number): number {
  assertFps(fps);
  if (!Number.isFinite(ms)) {
    throw new WordTimingError("INVALID_TIMING", "milliseconds must be finite");
  }
  return Math.max(0, Math.round((ms / 1000) * fps));
}

/** Split narration text into deterministic spoken tokens for alignment. */
export function splitSpokenTokens(text: string): readonly string[] {
  return text.match(SPOKEN_TOKEN_PATTERN) ?? [];
}

function tokenWeight(token: string, locale: SpeechLocale): number {
  const characters = [...token];
  if (characters.length === 1) return 1;
  return Math.max(1, characters.length * (locale === "en" ? 1 : 0.6));
}

function estimatedWords(
  text: string,
  locale: SpeechLocale,
  fps: number,
  totalDurationMs: number,
): readonly WordTiming[] {
  const tokens = splitSpokenTokens(text);
  if (tokens.length === 0 || totalDurationMs === 0) return [];

  const weights = tokens.map((token) => tokenWeight(token, locale));
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  if (totalWeight === 0) return [];

  const words: WordTiming[] = [];
  let cumulativeWeight = 0;
  for (const [index, token] of tokens.entries()) {
    const startMs = (cumulativeWeight / totalWeight) * totalDurationMs;
    cumulativeWeight += weights[index] as number;
    const endMs =
      index === tokens.length - 1
        ? totalDurationMs
        : (cumulativeWeight / totalWeight) * totalDurationMs;
    words.push({
      text: token,
      startMs,
      endMs,
      startFrame: msToFrame(startMs, fps),
      endFrame: msToFrame(endMs, fps),
    });
  }
  return words;
}

function nativeWords(
  timings: readonly NativeWordTiming[],
  fps: number,
  totalDurationMs: number,
): readonly WordTiming[] {
  let previousEnd = 0;
  const words: WordTiming[] = [];
  for (const [index, timing] of timings.entries()) {
    if (typeof timing.text !== "string" || timing.text.length === 0) {
      throw new WordTimingError("INVALID_TIMING", `nativeTimings[${index}].text must be non-empty`);
    }
    if (
      !Number.isFinite(timing.startMs) ||
      !Number.isFinite(timing.endMs) ||
      timing.startMs < 0 ||
      timing.endMs < timing.startMs
    ) {
      throw new WordTimingError(
        "INVALID_TIMING",
        `nativeTimings[${index}] must satisfy 0 <= startMs <= endMs`,
      );
    }
    if (timing.startMs + 1e-6 < previousEnd) {
      throw new WordTimingError(
        "INVALID_TIMING",
        `nativeTimings[${index}].startMs is earlier than the previous word's end`,
      );
    }
    if (timing.endMs > totalDurationMs + 1e-6) {
      throw new WordTimingError(
        "INVALID_TIMING",
        `nativeTimings[${index}].endMs exceeds totalDurationMs (${totalDurationMs})`,
      );
    }
    previousEnd = timing.endMs;
    words.push({
      text: timing.text,
      startMs: timing.startMs,
      endMs: timing.endMs,
      startFrame: msToFrame(timing.startMs, fps),
      endFrame: msToFrame(timing.endMs, fps),
    });
  }
  return words;
}

/**
 * Build a deterministic word-timing track.
 *
 * Real `nativeTimings` win and tag the track `tts-native`; otherwise spoken
 * tokens are aligned across the narration duration and the track is tagged
 * `estimated-alignment`. A malformed native timestamp fails closed.
 */
export function buildWordTimingTrack(input: BuildWordTimingTrackInput): WordTimingTrack {
  const { text, locale, fps } = input;
  assertFps(fps);
  assertLocale(locale);
  if (typeof text !== "string") {
    throw new WordTimingError("INVALID_TIMING", "text must be a string");
  }
  if (input.totalDurationMs !== undefined) {
    if (!Number.isFinite(input.totalDurationMs) || input.totalDurationMs < 0) {
      throw new WordTimingError("INVALID_TIMING", "totalDurationMs must be a finite number >= 0");
    }
  }

  if (input.nativeTimings !== undefined && input.nativeTimings.length > 0) {
    const last = input.nativeTimings[input.nativeTimings.length - 1] as NativeWordTiming;
    const totalDurationMs = input.totalDurationMs ?? last.endMs;
    if (last.endMs > totalDurationMs + 1e-6) {
      throw new WordTimingError(
        "INVALID_TIMING",
        "totalDurationMs must not be shorter than the last native word",
      );
    }
    return {
      source: "tts-native",
      fps,
      totalDurationMs,
      words: nativeWords(input.nativeTimings, fps, totalDurationMs),
    };
  }

  const totalDurationMs = input.totalDurationMs ?? estimateSpeechDurationMs(text, locale);
  return {
    source: "estimated-alignment",
    fps,
    totalDurationMs,
    words: estimatedWords(text, locale, fps, totalDurationMs),
  };
}

function normalizePadding(paddingFrames: NarrationPadding): readonly [number, number] {
  if (typeof paddingFrames === "number") {
    if (!Number.isInteger(paddingFrames) || paddingFrames < 0) {
      throw new WordTimingError("INVALID_TIMING", "paddingFrames must be an integer >= 0");
    }
    return [paddingFrames, paddingFrames];
  }
  const [lead, tail] = paddingFrames;
  if (!Number.isInteger(lead) || !Number.isInteger(tail) || lead < 0 || tail < 0) {
    throw new WordTimingError(
      "INVALID_TIMING",
      "paddingFrames must be [lead, tail] with non-negative integer frames",
    );
  }
  return [lead, tail];
}

/**
 * Derive an exact shot duration from a narration plus visual padding.
 *
 * Uses real `wordTimings`/`totalDurationMs` when supplied, otherwise the locale
 * speaking-rate estimate, then adds `[lead, tail]` padding. Never returns less
 * than one frame.
 */
export function deriveShotDurationFromNarration(
  narration: NarrationTimingInput | string,
  paddingFrames: NarrationPadding = 0,
  fps = 30,
): number {
  assertFps(fps);
  const [lead, tail] = normalizePadding(paddingFrames);
  const input: NarrationTimingInput =
    typeof narration === "string" ? { text: narration, locale: "zh" } : narration;
  const locale = input.locale ?? "zh";
  const track = buildWordTimingTrack({
    text: input.text,
    locale,
    fps,
    ...(input.totalDurationMs !== undefined ? { totalDurationMs: input.totalDurationMs } : {}),
    ...(input.wordTimings !== undefined ? { nativeTimings: input.wordTimings } : {}),
  });
  const lastWordFrame =
    track.words.length > 0 ? (track.words[track.words.length - 1] as WordTiming).endFrame : 0;
  const narrationFrames = Math.max(lastWordFrame, Math.ceil((track.totalDurationMs / 1000) * fps));
  return Math.max(1, narrationFrames + lead + tail);
}

function cueWord(track: WordTimingTrack, payload: string, cue: string): WordTiming {
  if (/^\d+$/u.test(payload)) {
    const index = Number(payload);
    const word = track.words[index];
    if (word === undefined) {
      throw new WordTimingError(
        "WORD_CUE_NOT_FOUND",
        `word cue ${JSON.stringify(cue)} index ${index} is out of range (0..${track.words.length - 1})`,
      );
    }
    return word;
  }

  if (payload.startsWith("-")) {
    throw new WordTimingError(
      "INVALID_WORD_CUE",
      `word cue ${JSON.stringify(cue)} has a negative index; use a 0-based index or a substring`,
    );
  }

  const direct = track.words.find((word) => word.text.includes(payload));
  if (direct !== undefined) return direct;

  const joined = track.words.map((word) => word.text).join("");
  const offset = joined.indexOf(payload);
  if (offset < 0) {
    throw new WordTimingError(
      "WORD_CUE_NOT_FOUND",
      `word cue ${JSON.stringify(cue)} matches no word in the track`,
    );
  }
  let cursor = 0;
  for (const word of track.words) {
    if (offset >= cursor && offset < cursor + word.text.length) return word;
    cursor += word.text.length;
  }
  throw new WordTimingError(
    "WORD_CUE_NOT_FOUND",
    `word cue ${JSON.stringify(cue)} matched the stream but no single word`,
  );
}

/**
 * Resolve an `@word:<index|substring>` cue to a timeline frame with a visual
 * lead (default 2 frames), clamped to `>= 0`.
 *
 * @throws WordTimingError with `INVALID_WORD_CUE` for malformed syntax or
 *   `WORD_CUE_NOT_FOUND` when the cue matches no word.
 */
export function resolveWordCueFrame(
  track: WordTimingTrack,
  cue: WordCue | string,
  leadFrames = 2,
): number {
  if (!Number.isInteger(leadFrames) || leadFrames < 0) {
    throw new WordTimingError("INVALID_WORD_CUE", "leadFrames must be an integer >= 0");
  }
  if (typeof cue !== "string" || !cue.startsWith(WORD_CUE_PREFIX)) {
    throw new WordTimingError(
      "INVALID_WORD_CUE",
      `word cue must start with ${JSON.stringify(WORD_CUE_PREFIX)}`,
    );
  }
  const payload = cue.slice(WORD_CUE_PREFIX.length).trim();
  if (payload.length === 0 || payload.includes(WORD_CUE_PREFIX)) {
    throw new WordTimingError(
      "INVALID_WORD_CUE",
      `word cue ${JSON.stringify(cue)} must be ${WORD_CUE_PREFIX}<index|substring>`,
    );
  }
  const word = cueWord(track, payload, cue);
  return Math.max(0, word.startFrame - leadFrames);
}
