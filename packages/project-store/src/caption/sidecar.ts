// FP25-caption-track �?SRT / WebVTT sidecar serializer and parser
// (ACR-FACTORY-FP25-001 section 6 item 4; node document section 6).
//
// A PURE TypeScript serializer: no FFmpeg, no kinocut, no second runtime. From a
// validated CaptionTrack and the delivery fps it produces the SRT and WebVTT text
// with ONE documented frame-to-millisecond rounding rule (round half up), so
// identical input yields identical bytes. The sidecar is written through the
// shared CAS byte writer (see ./store.ts) and published atomically with the
// delivery (AI-13).
//
// Cue text is escaped on output (I-6) with {@link escapeCaptionText}; the parser
// returns the raw stored text (the sidecar text is already escaped).
import { CaptionTrackError } from "./errors.js";
import { escapeCaptionText, type CaptionTrack } from "./model.js";

/** The two sidecar formats FP25 delivers. */
export const CAPTION_SIDECAR_FORMATS = ["srt", "webvtt"] as const;
export type CaptionSidecarFormat = (typeof CAPTION_SIDECAR_FORMATS)[number];

/** Options for {@link serializeCaptionSidecar}. */
export interface SerializeCaptionSidecarOptions {
  /** The delivery fps (frames per second). Must be a positive finite number. */
  readonly fps: number;
  readonly format: CaptionSidecarFormat;
}

/** One parsed sidecar cue (times in whole milliseconds). */
export interface ParsedSidecarCue {
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

/** The result of {@link parseCaptionSidecar}. */
export interface ParsedSidecar {
  readonly format: CaptionSidecarFormat;
  readonly cues: readonly ParsedSidecarCue[];
}

function assertPositiveFps(fps: number): void {
  if (typeof fps !== "number" || !Number.isFinite(fps) || fps <= 0) {
    throw new CaptionTrackError(
      "invalid-document",
      `fps must be a positive finite number, got ${JSON.stringify(fps)}.`,
    );
  }
}

/**
 * Frame index �?milliseconds with the single documented rounding rule: round
 * HALF UP (ACR §6.4). Deterministic for a given fps; `frame >= 0`.
 */
export function frameToMilliseconds(frame: number, fps: number): number {
  assertPositiveFps(fps);
  return Math.floor((frame * 1000) / fps + 0.5);
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

/** Formats milliseconds as `HH:MM:SS,mmm` (SRT) or `HH:MM:SS.mmm` (WebVTT). */
export function formatSidecarTimestamp(ms: number, format: CaptionSidecarFormat): string {
  const totalSeconds = Math.floor(ms / 1000);
  const milliseconds = ms % 1000;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const separator = format === "srt" ? "," : ".";
  return (
    `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}` +
    `${separator}${pad(milliseconds, 3)}`
  );
}

/**
 * Serializes a validated CaptionTrack to SRT or WebVTT text. The caller must have
 * accepted `track` with {@link import("./model.js").assertCaptionTrack} first.
 *
 * Every cue's text is escaped with {@link escapeCaptionText} (I-6); multi-line
 * cue text is preserved. The output is a pure function of (track, fps, format).
 */
export function serializeCaptionSidecar(
  track: CaptionTrack,
  options: SerializeCaptionSidecarOptions,
): string {
  const { fps, format } = options;
  assertPositiveFps(fps);
  const lines: string[] = [];
  if (format === "webvtt") {
    lines.push("WEBVTT", "");
  }
  track.cues.forEach((cue, index) => {
    const start = formatSidecarTimestamp(frameToMilliseconds(cue.startFrame, fps), format);
    const end = formatSidecarTimestamp(frameToMilliseconds(cue.endFrame, fps), format);
    if (format === "srt") {
      lines.push(String(index + 1));
    }
    lines.push(`${start} --> ${end}`);
    lines.push(escapeCaptionText(cue.text));
    lines.push("");
  });
  return lines.join("\n");
}

const TIMESTAMP = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{1,3})$/;

/** Parses `HH:MM:SS,mmm` / `MM:SS.mmm` / `HH:MM:SS.mmm` to whole milliseconds. */
function parseTimestamp(value: string): number | null {
  const match = TIMESTAMP.exec(value.trim());
  if (match === null) {
    return null;
  }
  const hours = match[1] === undefined ? 0 : Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const millis = Number((match[4] ?? "0").padEnd(3, "0"));
  if (minutes >= 60 || seconds >= 60) {
    return null;
  }
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
}

/**
 * Parses SRT or WebVTT text into cues. Follows the standard grammar: SRT cue
 * blocks are an optional index line, a `start --> end` line and text; WebVTT
 * starts with the `WEBVTT` header and may carry cue settings after the arrow
 * (ignored). Throws {@link CaptionTrackError} (`invalid-document`) when the text
 * is not a well-formed sidecar of that format.
 */
export function parseCaptionSidecar(
  text: string,
  format: CaptionSidecarFormat,
): ParsedSidecar {
  const normalized = text.replace(/\r\n?/g, "\n");
  const blocks = normalized.split(/\n{2,}/).map((block) => block.replace(/^\n+|\n+$/g, ""));
  const cues: ParsedSidecarCue[] = [];
  let sawHeader = format !== "webvtt";

  for (const block of blocks) {
    if (block.length === 0) {
      continue;
    }
    if (format === "webvtt" && !sawHeader) {
      // The first non-empty block must be the WEBVTT header (optionally with
      // trailing metadata). A block without it is not a WebVTT file.
      const head = block.split("\n")[0] ?? "";
      if (!head.startsWith("WEBVTT")) {
        throw new CaptionTrackError(
          "invalid-document",
          "WebVTT sidecar does not start with a WEBVTT header.",
        );
      }
      sawHeader = true;
      // A header block may also carry the first cue after the header line.
      const rest = block.split("\n").slice(1).filter((line) => line.trim().length > 0);
      if (rest.length === 0) {
        continue;
      }
      pushCue(rest, format, cues);
      continue;
    }
    pushCue(block.split("\n"), format, cues);
  }

  if (!sawHeader) {
    throw new CaptionTrackError("invalid-document", "WebVTT sidecar has no WEBVTT header.");
  }
  return { format, cues };
}

function pushCue(
  lines: readonly string[],
  format: CaptionSidecarFormat,
  cues: ParsedSidecarCue[],
): void {
  let index = 0;
  // SRT carries an optional integer index line before the timing line; an SRT
  // digit-only first line is always the cue number, never text.
  if (format === "srt" && /^\d+$/.test((lines[0] ?? "").trim())) {
    index = 1;
  }
  const timingLine = lines[index];
  if (timingLine === undefined) {
    return;
  }
  const arrow = timingLine.split("-->");
  if (arrow.length !== 2) {
    throw new CaptionTrackError(
      "invalid-document",
      `sidecar cue timing line is malformed: ${JSON.stringify(timingLine)}.`,
    );
  }
  const startMs = parseTimestamp(arrow[0] ?? "");
  // WebVTT may append cue settings after the end timestamp; keep the first token.
  const endToken = (arrow[1] ?? "").trim().split(/\s+/)[0] ?? "";
  const endMs = parseTimestamp(endToken);
  if (startMs === null || endMs === null) {
    throw new CaptionTrackError(
      "invalid-document",
      `sidecar cue has an unparsable timestamp: ${JSON.stringify(timingLine)}.`,
    );
  }
  const text = lines.slice(index + 1).join("\n");
  cues.push({ startMs, endMs, text });
}
