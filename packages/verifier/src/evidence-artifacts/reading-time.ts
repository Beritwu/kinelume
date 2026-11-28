// FP13-inspection-evidence-artifacts — reading-time derivation (node §6 item 2).
//
// Reading time is derived from host-provided layout boxes (the on-screen text +
// its half-open frame range); it is a pure, deterministic function of text and
// timing, so the same fixed text always yields the same estimate (node §10:
// "reading-time estimate is stable on fixed text"). No pixel inspection, no
// media decode, no clock.
//
// The estimate compares the time the text is actually on screen with the time a
// reader needs at a fixed reading speed; a shortfall is reported as
// `adequate: false` (data only — never an approval).
import type {
  HostLayoutBoxMetadata,
  ReadingTimeLayoutBox,
  ReadingTimeOptions,
  ReadingTimeReport,
  ReadingTimeSegment,
} from "./contract.js";
import { READING_TIME_DEFAULTS } from "./contract.js";

/** Count whitespace-separated words in `text` (empty/blank text → 0). */
export function countWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\s+/).length;
}

/**
 * Export reading-time layout boxes from the host's frame-render metadata.
 *
 * Pure projection: the host already carries the on-screen text, its half-open
 * frame range and its pixel rectangle; this is the typed export into the
 * reading-time contract (ACR §6 item 5 "layout-box export comes from the host's
 * existing frame-render metadata"), adding no model-visible surface. Geometry
 * must be finite, non-negative integers; a malformed box is refused (structured
 * `RangeError`), never silently dropped.
 */
export function exportReadingTimeLayoutBoxes(
  boxes: readonly HostLayoutBoxMetadata[],
): ReadingTimeLayoutBox[] {
  return boxes.map((box, index) => {
    for (const field of ["startFrame", "endFrame", "x", "y", "width", "height"] as const) {
      const value = box[field];
      if (!Number.isInteger(value) || value < 0 || !Number.isFinite(value)) {
        throw new RangeError(
          `layout box ${index} field ${field} must be a non-negative integer, got ${String(value)}`,
        );
      }
    }
    return { text: box.text, startFrame: box.startFrame, endFrame: box.endFrame };
  });
}

function assertPositive(value: number, label: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive number, got ${value}`);
  }
}

/**
 * Derive a deterministic reading-time report from host layout boxes.
 *
 * @throws RangeError when `fps`/`wordsPerMinute` are not positive or a box has
 *   an invalid frame range (fail-closed, never a silent coercion).
 */
export function deriveReadingTime(
  boxes: readonly ReadingTimeLayoutBox[],
  options: ReadingTimeOptions,
): ReadingTimeReport {
  assertPositive(options.fps, "reading-time fps");
  const wordsPerMinute = options.wordsPerMinute ?? READING_TIME_DEFAULTS.wordsPerMinute;
  assertPositive(wordsPerMinute, "reading-time wordsPerMinute");

  const segments: ReadingTimeSegment[] = [];
  let totalWords = 0;
  let totalRequiredSeconds = 0;

  for (let index = 0; index < boxes.length; index++) {
    const box = boxes[index];
    if (box === undefined) continue;
    if (
      !Number.isInteger(box.startFrame) ||
      !Number.isInteger(box.endFrame) ||
      box.startFrame < 0 ||
      box.endFrame <= box.startFrame
    ) {
      throw new RangeError(
        `reading-time box ${index} must have a half-open positive frame range, got [${box.startFrame}, ${box.endFrame})`,
      );
    }
    const words = countWords(box.text);
    const availableSeconds = (box.endFrame - box.startFrame) / options.fps;
    const requiredSeconds = (words * 60) / wordsPerMinute;
    const adequate = availableSeconds >= requiredSeconds;
    totalWords += words;
    totalRequiredSeconds += requiredSeconds;
    segments.push({
      startFrame: box.startFrame,
      endFrame: box.endFrame,
      words,
      availableSeconds,
      requiredSeconds,
      adequate,
    });
  }

  return Object.freeze({
    fps: options.fps,
    wordsPerMinute,
    totalWords,
    totalRequiredSeconds,
    segments: Object.freeze(segments),
  });
}
