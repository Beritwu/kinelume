// FP25-caption-track �?the CaptionTrack model and its runtime validator
// (ACR-FACTORY-FP25-001 section 6 items 1 and 3; node document section 6).
//
// The JSON Schema contract lives at ../../schema/caption-track.schema.json
// (AI-05 "JSON Schema + 运行时校验"). This module is the authoritative RUNTIME
// validator: it enforces the shape AND the semantic rules a JSON Schema cannot
// express as cleanly, and it is the gate a document must pass before any byte is
// stored and again at delivery.
//
// CaptionTrack is a boundary-contract document beside FP23's AudioDocument (an
// entity-set delta in the same sense as FP23's 8-to-9), NOT a `subtitleRefs`
// field inside the AudioDocument. Time is frame-domain integers, consistent with
// Shot and AI-06. v1 holds exactly ONE language per document (BCP 47 tag).
//
// Cue text is plain text data, never markup: control characters, tag-like
// sequences (`<` followed by a letter, `/`, `!` or `?`) and the cue terminator
// `-->` are rejected on input; the remaining characters (a bare `<`, `>` or `&`)
// are ESCAPED on every output (I-6). Word-level timing is optional; when absent
// it is simply absent and never fabricated (Chinese TTS supplies none in v1).
import { CaptionTrackError } from "./errors.js";

/** Frozen CaptionTrack schema version (mirrors project.schema.json). */
export const CAPTION_TRACK_SCHEMA_VERSION = "0.1";

/** A single word with its frame-domain time span (optional per cue). */
export interface CaptionWord {
  readonly text: string;
  readonly startFrame: number;
  readonly endFrame: number;
}

/** One subtitle cue: a half-open frame range plus its plain-text body. */
export interface CaptionCue {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly text: string;
  readonly words?: readonly CaptionWord[];
}

/** The revisioned, CAS-addressed caption document (exactly one language in v1). */
export interface CaptionTrack {
  readonly schemaVersion: typeof CAPTION_TRACK_SCHEMA_VERSION;
  readonly language: string;
  readonly cues: readonly CaptionCue[];
}

/** Options for {@link assertCaptionTrack}. */
export interface AssertCaptionTrackOptions {
  /**
   * The delivered duration in frames. When supplied, a cue whose `endFrame`
   * exceeds it is refused (`cue-beyond-duration`); at authoring time it is
   * omitted because the delivered duration is a delivery property (ACR §6.3).
   */
  readonly durationInFrames?: number;
}

// BCP 47: a primary language subtag (2-8 alpha) optionally followed by 1-8
// subtags of 1-8 alphanumerics. Enough for `en`, `zh-CN`, `pt-BR`, `zh-Hans-CN`.
const LANGUAGE_TAG = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/;

// Control characters (C0 except tab/newline/carriage-return, and C1) are never
// legal in cue text. A tag-like sequence (`<` followed by a letter, `/`, `!` or
// `?`) and the cue terminator `-->` are rejected outright: they are the markup
// injection the node's negative requires. A bare `<`/`>`/`&` is NOT rejected; it
// is escaped on output instead (ACR §6.3: "escape, not reject").
const TAG_LIKE = /<[A-Za-z/!?]/;
const CUE_TERMINATOR = /-->/;

/** True when `text` contains a control character illegal in cue text. */
function hasControlChar(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      code <= 8 ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      (code >= 127 && code <= 159)
    ) {
      return true;
    }
  }
  return false;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(
  code: CaptionTrackError["code"],
  message: string,
  path: string | null,
): never {
  throw new CaptionTrackError(code, message, path);
}

function assertString(value: unknown, path: string): asserts value is string {
  if (typeof value !== "string") {
    fail("invalid-document", `${path} must be a string, got ${JSON.stringify(value)}.`, path);
  }
}

function assertFrameInteger(value: unknown, path: string): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    fail(
      "invalid-cue",
      `${path} must be a safe integer (frame domain), got ${JSON.stringify(value)}.`,
      path,
    );
  }
  if (value < 0) {
    fail("negative-frame", `${path} must be >= 0, got ${value}.`, path);
  }
}

/**
 * Rejects markup injection in a cue/word text: control characters, a tag-like
 * sequence and the cue terminator. Pure and fail-closed.
 */
export function assertCaptionTextSafe(text: string, path: string): void {
  if (hasControlChar(text)) {
    fail(
      "markup-injection",
      `${path} contains a control character, which is never legal in cue text.`,
      path,
    );
  }
  if (TAG_LIKE.test(text)) {
    fail(
      "markup-injection",
      `${path} contains a tag-like sequence ("<" followed by a letter, "/", "!" or "?"); ` +
        "cue text is plain text, never markup.",
      path,
    );
  }
  if (CUE_TERMINATOR.test(text)) {
    fail(
      "markup-injection",
      `${path} contains the cue-terminator sequence "-->"; it would corrupt the sidecar`,
      path,
    );
  }
}

/**
 * Escapes the characters that could be interpreted as markup on any output
 * (`&`, `<`, `>`) as XML/HTML entities (I-6). Every caption text output �?the
 * sidecar and the burn-in node �?passes through this. A bare `<`/`>`/`&` is
 * escaped here, never rejected (ACR §6.3).
 */
export function escapeCaptionText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function assertCueText(value: unknown, path: string): asserts value is string {
  assertString(value, path);
  if (value.trim().length === 0) {
    fail("empty-cue-text", `${path} must be non-empty after trimming.`, path);
  }
  assertCaptionTextSafe(value, path);
}

function validateWord(
  value: unknown,
  path: string,
  cueStart: number,
  cueEnd: number,
): asserts value is CaptionWord {
  if (!isPlainObject(value)) {
    fail("invalid-word-timing", `${path} must be an object.`, path);
  }
  const allowed = new Set(["text", "startFrame", "endFrame"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail(
        "invalid-word-timing",
        `${path}.${key} is not a recognised word field.`,
        `${path}.${key}`,
      );
    }
  }
  assertCueText(value["text"], `${path}.text`);
  assertFrameInteger(value["startFrame"], `${path}.startFrame`);
  assertFrameInteger(value["endFrame"], `${path}.endFrame`);
  const start = value["startFrame"] as number;
  const end = value["endFrame"] as number;
  if (end <= start) {
    fail(
      "invalid-word-timing",
      `${path}.endFrame (${end}) must be greater than startFrame (${start}).`,
      `${path}.endFrame`,
    );
  }
  if (start < cueStart || end > cueEnd) {
    fail(
      "invalid-word-timing",
      `${path} [${start}, ${end}) lies outside its cue [${cueStart}, ${cueEnd}).`,
      path,
    );
  }
}

function validateCue(value: unknown, path: string): asserts value is CaptionCue {
  if (!isPlainObject(value)) {
    fail("invalid-cue", `${path} must be an object.`, path);
  }
  const allowed = new Set(["startFrame", "endFrame", "text", "words"]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      fail("invalid-cue", `${path}.${key} is not a recognised cue field.`, `${path}.${key}`);
    }
  }
  assertFrameInteger(value["startFrame"], `${path}.startFrame`);
  assertFrameInteger(value["endFrame"], `${path}.endFrame`);
  const start = value["startFrame"] as number;
  const end = value["endFrame"] as number;
  if (end < start) {
    fail(
      "cue-end-before-start",
      `${path}.endFrame (${end}) is before startFrame (${start}).`,
      `${path}.endFrame`,
    );
  }
  if (end === start) {
    fail(
      "invalid-cue",
      `${path}.endFrame must be greater than startFrame (a zero-length cue is not a cue).`,
      `${path}.endFrame`,
    );
  }
  assertCueText(value["text"], `${path}.text`);

  const words = value["words"];
  if (words !== undefined) {
    if (!Array.isArray(words) || words.length === 0) {
      fail(
        "invalid-word-timing",
        `${path}.words must be a non-empty array when present.`,
        `${path}.words`,
      );
    }
    let previousEnd = start;
    words.forEach((word, index) => {
      const wordPath = `${path}.words/${index}`;
      validateWord(word, wordPath, start, end);
      const w = word as CaptionWord;
      if (w.startFrame < previousEnd) {
        fail(
          "invalid-word-timing",
          `${wordPath}.startFrame (${w.startFrame}) is before the previous word ended ` +
            `(${previousEnd}); word timings must be monotonic and non-overlapping.`,
          `${wordPath}.startFrame`,
        );
      }
      previousEnd = w.endFrame;
    });
  }
}

function assertNoOverlap(cues: readonly CaptionCue[]): void {
  const ordered = [...cues].sort((a, b) =>
    a.startFrame === b.startFrame ? 0 : a.startFrame < b.startFrame ? -1 : 1,
  );
  for (let index = 1; index < ordered.length; index += 1) {
    const previous = ordered[index - 1] as CaptionCue;
    const current = ordered[index] as CaptionCue;
    if (current.startFrame < previous.endFrame) {
      fail(
        "overlapping-cues",
        `cue at frame ${current.startFrame} overlaps the previous cue ` +
          `[${previous.startFrame}, ${previous.endFrame}).`,
        "/cues",
      );
    }
  }
}

/**
 * Validates `value` as a CaptionTrack, throwing {@link CaptionTrackError} with a
 * structured code on the first violation. Fail-closed: a caller must run this
 * before making the document reachable anywhere and again at delivery.
 */
export function assertCaptionTrack(
  value: unknown,
  options: AssertCaptionTrackOptions = {},
): asserts value is CaptionTrack {
  if (!isPlainObject(value)) {
    fail("invalid-document", "a CaptionTrack must be a JSON object.", "/");
  }
  const allowedTop = new Set(["schemaVersion", "language", "cues"]);
  for (const key of Object.keys(value)) {
    if (!allowedTop.has(key)) {
      fail("invalid-document", `/${key} is not a recognised CaptionTrack field.`, `/${key}`);
    }
  }
  if (value["schemaVersion"] !== CAPTION_TRACK_SCHEMA_VERSION) {
    fail(
      "invalid-document",
      `/schemaVersion must be ${JSON.stringify(CAPTION_TRACK_SCHEMA_VERSION)}, got ` +
        `${JSON.stringify(value["schemaVersion"])}.`,
      "/schemaVersion",
    );
  }

  const language = value["language"];
  if (typeof language !== "string" || !LANGUAGE_TAG.test(language)) {
    fail(
      "invalid-language",
      `/language must be a BCP 47 tag (e.g. "en", "zh-CN"), got ${JSON.stringify(language)}.`,
      "/language",
    );
  }

  const cues = value["cues"];
  if (!Array.isArray(cues)) {
    fail("invalid-document", "/cues must be an array.", "/cues");
  }
  cues.forEach((cue, index) => validateCue(cue, `/cues/${index}`));
  assertNoOverlap(cues as readonly CaptionCue[]);

  if (options.durationInFrames !== undefined) {
    const duration = options.durationInFrames;
    if (!Number.isSafeInteger(duration) || duration < 0) {
      throw new TypeError(
        `durationInFrames must be a non-negative safe integer, got ${JSON.stringify(duration)}.`,
      );
    }
    for (let index = 0; index < cues.length; index += 1) {
      const cue = cues[index] as CaptionCue;
      if (cue.endFrame > duration) {
        fail(
          "cue-beyond-duration",
          `/cues/${index} ends at frame ${cue.endFrame}, beyond the delivered duration ` +
            `${duration}.`,
          `/cues/${index}.endFrame`,
        );
      }
    }
  }
}

/** Validates a track against the delivered duration only (delivery-time gate). */
export function assertCaptionTrackWithinDuration(
  track: CaptionTrack,
  durationInFrames: number,
): void {
  assertCaptionTrack(track, { durationInFrames });
}

/** Returns `true` when `value` is a valid CaptionTrack. */
export function isCaptionTrack(value: unknown): value is CaptionTrack {
  try {
    assertCaptionTrack(value);
    return true;
  } catch {
    return false;
  }
}

function normalizeWord(word: CaptionWord): Record<string, unknown> {
  return { text: word.text, startFrame: word.startFrame, endFrame: word.endFrame };
}

function normalizeCue(cue: CaptionCue): Record<string, unknown> {
  const normalized: Record<string, unknown> = {
    startFrame: cue.startFrame,
    endFrame: cue.endFrame,
    text: cue.text,
  };
  if (cue.words !== undefined) {
    normalized["words"] = cue.words.map(normalizeWord);
  }
  return normalized;
}

/**
 * Canonical JSON text of a CaptionTrack: keys emitted in the frozen declaration
 * order so the same logical document always hashes to the same content address.
 * `assertCaptionTrack` must have accepted `document` first.
 */
export function canonicalizeCaptionTrack(document: CaptionTrack): string {
  return JSON.stringify({
    schemaVersion: document.schemaVersion,
    language: document.language,
    cues: document.cues.map(normalizeCue),
  });
}
