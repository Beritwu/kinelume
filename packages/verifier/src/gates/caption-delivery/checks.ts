// FP25-caption-track �?the caption delivery gate logic (ACR-FACTORY-FP25-001
// §6 item 6; node document §6/§10).
//
// Pure and deterministic: no filesystem, no process, no network, no clock. It
// compares a declared CaptionTrack with its delivered sidecar text. The sidecar
// frame-to-millisecond rounding rule (round half up) is mirrored here from the
// project-store serializer; the drift test asserts the two agree on fixed inputs.
import { deriveReadingTime, type ReadingTimeLayoutBox } from "../../evidence-artifacts/index.js";
import type {
  CheckGate,
  CheckRegistry,
  CheckRegistryEntry,
  CheckEvidenceRef,
} from "../../registry/index.js";
import {
  CAPTION_LAYER_TAG,
  CAPTION_READING_WORDS_PER_MINUTE,
  type CaptionCheckOutcome,
  type CaptionGateFormat,
  type CaptionGateInput,
  type CaptionGateResult,
  type CaptionGateRun,
} from "./contract.js";

/** Frame �?milliseconds with the fixed round-HALF-UP rule (ACR §6.4). */
export function frameToMilliseconds(frame: number, fps: number): number {
  return Math.floor((frame * 1000) / fps + 0.5);
}

const TIMESTAMP = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[.,](\d{1,3})$/;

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

interface SidecarCueTimes {
  readonly startMs: number;
  readonly endMs: number;
}

/**
 * Parses the sidecar into cue times. Returns `null` when the text is not a
 * well-formed sidecar of `format` (so the caller can fail closed). This mirrors
 * the project-store `parseCaptionSidecar` grammar for the timing lines.
 */
function parseSidecarCueTimes(text: string, format: CaptionGateFormat): SidecarCueTimes[] | null {
  const blocks = text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.replace(/^\n+|\n+$/g, ""))
    .filter((block) => block.length > 0);

  const cues: SidecarCueTimes[] = [];
  let sawHeader = format !== "webvtt";
  for (const block of blocks) {
    const lines = block.split("\n");
    let index = 0;
    if (format === "webvtt" && !sawHeader) {
      if (!(lines[0] ?? "").startsWith("WEBVTT")) {
        return null;
      }
      sawHeader = true;
      index = lines.slice(1).findIndex((line) => line.trim().length > 0);
      if (index < 0) {
        continue;
      }
      index += 1;
    }
    if (format === "srt" && /^\d+$/.test((lines[index] ?? "").trim())) {
      index += 1;
    }
    const timing = lines[index];
    if (timing === undefined) {
      continue;
    }
    const parts = timing.split("-->");
    if (parts.length !== 2) {
      return null;
    }
    const startMs = parseTimestamp(parts[0] ?? "");
    const endMs = parseTimestamp((parts[1] ?? "").trim().split(/\s+/)[0] ?? "");
    if (startMs === null || endMs === null) {
      return null;
    }
    cues.push({ startMs, endMs });
  }
  return sawHeader ? cues : null;
}

function entry(
  id: CaptionGateResult["checkId"],
  gate: CheckGate,
  outcome: CaptionCheckOutcome,
  casRef: CheckEvidenceRef,
): CheckRegistryEntry {
  return Object.freeze({
    id,
    "layer-tag": CAPTION_LAYER_TAG,
    measurement: "program",
    gate,
    confidence: outcome.confidence,
    "evidence-ref": Object.freeze({
      casRef: casRef.casRef,
      note: `${id} ${outcome.diagnostic.code}: ${outcome.diagnostic.message}`,
    }),
  });
}

function failClosed(code: string, message: string): CaptionCheckOutcome {
  return { verdict: "fail", confidence: "suspect", gate: "fail-closed", diagnostic: { code, message } };
}

function passClean(code: string, message: string): CaptionCheckOutcome {
  return { verdict: "pass", confidence: "clean", gate: "fail-closed", diagnostic: { code, message } };
}

/** Validates the declared track; returns a failure code, or `null` when valid. */
function invalidCueReason(input: CaptionGateInput): string | null {
  if (input.track.cues.length === 0) {
    return "declared captions carry no cue";
  }
  const ordered = [...input.track.cues].sort((a, b) => a.startFrame - b.startFrame);
  let previousEnd = -1;
  for (const cue of ordered) {
    if (!Number.isSafeInteger(cue.startFrame) || cue.startFrame < 0) {
      return `a cue has a negative/illegal startFrame (${cue.startFrame})`;
    }
    if (!Number.isSafeInteger(cue.endFrame) || cue.endFrame <= cue.startFrame) {
      return `a cue does not end after it starts ([${cue.startFrame}, ${cue.endFrame}))`;
    }
    if (cue.endFrame > input.durationInFrames) {
      return `a cue ends at frame ${cue.endFrame}, beyond the delivered duration ${input.durationInFrames}`;
    }
    if (cue.text.trim().length === 0) {
      return "a cue has empty text";
    }
    if (cue.startFrame < previousEnd) {
      return `a cue at frame ${cue.startFrame} overlaps the previous cue`;
    }
    previousEnd = cue.endFrame;
  }
  return null;
}

/** The fail-closed `delivery.captions` check (ACR §6.6). */
export function evaluateCaptionDeliveryCheck(input: CaptionGateInput): CaptionCheckOutcome {
  const invalid = invalidCueReason(input);
  if (invalid !== null) {
    return failClosed("CAPTIONS_INVALID", invalid);
  }
  const parsed = parseSidecarCueTimes(input.sidecarText, input.format);
  if (parsed === null) {
    return failClosed(
      "CAPTIONS_SIDECAR_UNPARSABLE",
      `the delivered ${input.format} sidecar could not be parsed`,
    );
  }
  if (parsed.length !== input.track.cues.length) {
    return failClosed(
      "CAPTIONS_SIDECAR_MISMATCH",
      `the sidecar carries ${parsed.length} cue(s) but the track declares ${input.track.cues.length}`,
    );
  }
  // Compare in track order (the serializer emits cues in document order); the
  // rounding rule is the same on both sides, so the tolerance is exactly 0.
  for (let index = 0; index < input.track.cues.length; index += 1) {
    const cue = input.track.cues[index];
    const parsedCue = parsed[index];
    if (cue === undefined || parsedCue === undefined) {
      continue;
    }
    const expectedStart = frameToMilliseconds(cue.startFrame, input.fps);
    const expectedEnd = frameToMilliseconds(cue.endFrame, input.fps);
    if (parsedCue.startMs !== expectedStart || parsedCue.endMs !== expectedEnd) {
      return failClosed(
        "CAPTIONS_SIDECAR_TIME_MISMATCH",
        `sidecar cue ${index + 1} [${parsedCue.startMs}, ${parsedCue.endMs}] ms differs from the ` +
          `track [${expectedStart}, ${expectedEnd}] ms`,
      );
    }
  }
  return passClean("CAPTIONS_OK", `${input.track.cues.length} caption cue(s) match the delivered sidecar`);
}

/** The advisory `delivery.captions.reading-time` check (AI-15; ACR §6.6). */
export function evaluateCaptionReadingTimeCheck(input: CaptionGateInput): CaptionCheckOutcome {
  const gate: CheckGate = "advisory";
  if (input.track.cues.length === 0) {
    return {
      verdict: "not-applicable",
      confidence: "n/a",
      gate,
      diagnostic: { code: "CAPTIONS_READING_TIME_NA", message: "no cue to estimate reading time for" },
    };
  }
  const boxes: ReadingTimeLayoutBox[] = input.track.cues.map((cue) => ({
    text: cue.text,
    startFrame: cue.startFrame,
    endFrame: cue.endFrame,
  }));
  const report = deriveReadingTime(boxes, {
    fps: input.fps,
    wordsPerMinute: CAPTION_READING_WORDS_PER_MINUTE,
  });
  const inadequate = report.segments.filter((segment) => !segment.adequate).length;
  if (inadequate > 0) {
    return {
      verdict: "pass",
      confidence: "check",
      gate,
      diagnostic: {
        code: "CAPTIONS_READING_TIME_TIGHT",
        message:
          `${inadequate} of ${report.segments.length} cue(s) are shorter than the reading time at ` +
          `${CAPTION_READING_WORDS_PER_MINUTE} wpm; advisory only (AI-15, not fail-closed)`,
      },
    };
  }
  return {
    verdict: "pass",
    confidence: "clean",
    gate,
    diagnostic: {
      code: "CAPTIONS_READING_TIME_OK",
      message: `every cue meets the reading time at ${CAPTION_READING_WORDS_PER_MINUTE} wpm`,
    },
  };
}

/**
 * Evaluate the caption delivery gate: the fail-closed `delivery.captions` entry
 * plus the advisory `delivery.captions.reading-time` entry. Pure.
 */
export function evaluateCaptionDelivery(input: CaptionGateInput): CaptionGateRun {
  const captionsOutcome = evaluateCaptionDeliveryCheck(input);
  const readingOutcome = evaluateCaptionReadingTimeCheck(input);

  const results: CaptionGateResult[] = [
    {
      checkId: "delivery.captions",
      entry: entry("delivery.captions", "fail-closed", captionsOutcome, input.sidecarRef),
      verdict: captionsOutcome.verdict,
      confidence: captionsOutcome.confidence,
      diagnostic: captionsOutcome.diagnostic,
    },
    {
      checkId: "delivery.captions.reading-time",
      entry: entry("delivery.captions.reading-time", "advisory", readingOutcome, input.captionTrackRef),
      verdict: readingOutcome.verdict,
      confidence: readingOutcome.confidence,
      diagnostic: readingOutcome.diagnostic,
    },
  ];

  const blockedBy = results
    .filter((result) => result.entry.gate === "fail-closed" && result.verdict === "fail")
    .map((result) => result.checkId);

  return {
    results: Object.freeze(results),
    entries: Object.freeze(results.map((result) => result.entry)),
    verdict: blockedBy.length > 0 ? "fail" : "pass",
    blockedBy: Object.freeze(blockedBy),
  };
}

/** Registers a caption gate run's entries through the fail-closed registry API. */
export function registerCaptionGateRun(
  registry: CheckRegistry,
  run: CaptionGateRun,
): ReturnType<CheckRegistry["register"]> {
  return registry.register(run.entries);
}

/** Evaluate and register in one call, returning both the run and the write result. */
export function evaluateAndRegisterCaptionGate(
  input: CaptionGateInput,
  registry: CheckRegistry,
): { readonly run: CaptionGateRun; readonly registration: ReturnType<CheckRegistry["register"]> } {
  const run = evaluateCaptionDelivery(input);
  return { run, registration: registerCaptionGateRun(registry, run) };
}
