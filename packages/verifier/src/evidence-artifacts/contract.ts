// FP13-inspection-evidence-artifacts — pure inspection-evidence generator
// contracts (ACR-FACTORY-FP13-001 §6 items 2/3/5; node §6/§9/§10).
//
// Authority:
//   - docs/construction/architecture-changes/ACR-FACTORY-FP13-001.md §6:
//     still/contact sheet/strip/crop/tracked crop/bbox/reading-time artifacts,
//     each identified by path/size/hash + an AI-06 `reference_eligible` flag.
//   - ARCHITECTURE.md §2.4 AI-18 (frame bytes never cross JSON/MCP; only
//     path/hash references) and §7-7 (reference_eligible discipline).
//   - Node doc docs/construction/VM-FACTORY-001/FP13-inspection-evidence-artifacts.md.
//
// Scope discipline: this module is PURE image composition over already-decoded
// RGBA frames. It opens no file, spawns no process and decodes no media (I-13:
// the sole FFmpeg/kinocut call point is @motion/export-ffmpeg). The frame bytes
// are handed in by the caller; the output is an RGBA buffer the caller persists
// and content-addresses. Placement rationale: this is the verifier/evidence
// package (AI-14), so the review-artifact composition lives beside the existing
// N06-05 contact-sheet generator it feeds.
//
// The verifier package is a zero-dependency pure-TS package (N06-02/N06-03
// discipline), so everything here uses only pure TS primitives.

import type { RgbaColor } from "../contact-sheet/contract.js";

/** A decoded, row-major RGBA8 image (`width * height * 4` bytes). */
export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

/**
 * An integer pixel rectangle, origin at the top-left.
 *
 * This is the "host-reported box" the crop and bbox artifacts are derived from
 * (node §10: "crop bounds match the host-reported box"); the host supplies it as
 * typed metadata, so no model-visible surface is added (§6 item 5).
 */
export interface PixelBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Orientation of a multi-frame strip. */
export type StripDirection = "horizontal" | "vertical";

/** Options for {@link composeStrip} / {@link composeTrackedCrop}. */
export interface StripOptions {
  readonly direction?: StripDirection;
  /** Pixels of background between adjacent tiles (default 0). */
  readonly gapPixels?: number;
  /** Background colour for the gaps (default opaque black). */
  readonly background?: RgbaColor;
}

/** Options for {@link overlayBbox}. */
export interface BboxOverlayOptions {
  /** Outline colour (default opaque red). */
  readonly color?: RgbaColor;
  /** Outline thickness in pixels (default 2). */
  readonly thicknessPixels?: number;
}

/**
 * One on-screen text segment supplied by the host's frame-render metadata.
 *
 * `startFrame`/`endFrame` are a half-open frame range; `text` is the on-screen
 * string. Reading time is derived from this, never from pixel inspection
 * (node §6 item 2 "reading-time data (host layout boxes)").
 */
export interface ReadingTimeLayoutBox {
  readonly text: string;
  readonly startFrame: number;
  readonly endFrame: number;
}

/**
 * A host-authored layout box for one on-screen text segment (ACR §6 item 5).
 *
 * The host already knows, from its frame-render metadata, where text sits on
 * screen (`x`/`y`/`width`/`height`) and for which frames it is visible. This is
 * authored host metadata, NEVER model input, so {@link exportReadingTimeLayoutBoxes}
 * adds no model-visible surface (ACR §6 item 5).
 */
export interface HostLayoutBoxMetadata {
  readonly text: string;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Options for {@link deriveReadingTime}. */
export interface ReadingTimeOptions {
  /** Frames per second of the composition (must be > 0). */
  readonly fps: number;
  /** Reading speed in words per minute (default 200). */
  readonly wordsPerMinute?: number;
}

/** Per-segment reading-time estimate. */
export interface ReadingTimeSegment {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly words: number;
  /** Seconds the text is on screen: `(endFrame - startFrame) / fps`. */
  readonly availableSeconds: number;
  /** Seconds the text needs at {@link ReadingTimeReport.wordsPerMinute}. */
  readonly requiredSeconds: number;
  /** `true` when the on-screen time meets the required reading time. */
  readonly adequate: boolean;
}

/** Deterministic reading-time report (node §10: stable on fixed text). */
export interface ReadingTimeReport {
  readonly fps: number;
  readonly wordsPerMinute: number;
  readonly totalWords: number;
  readonly totalRequiredSeconds: number;
  readonly segments: readonly ReadingTimeSegment[];
}

/** Deterministic defaults; no randomness, no clock. */
export const READING_TIME_DEFAULTS = Object.freeze({ wordsPerMinute: 200 });

/** Deterministic strip defaults. */
export const STRIP_DEFAULTS = Object.freeze({
  direction: "horizontal" as StripDirection,
  gapPixels: 0,
});

/** Deterministic bbox defaults. */
export const BBOX_DEFAULTS = Object.freeze({
  color: [220, 40, 40, 255] as RgbaColor,
  thicknessPixels: 2,
});
