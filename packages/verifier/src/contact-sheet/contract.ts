// N06-05-contact-sheet-generator — Contact Sheet generator contracts.
//
// Sources of truth:
//   - docs/research/motion-mcp-arch-review/13-verifier-evaluation.md §3.3 (P11
//     contact sheet: "生成无误判；判读才主观" → generation side READY, judging
//     side BUILD), §4 discipline 1 (a VLM only ever sees an N×M contact sheet +
//     ordinal labels + suspect-frame marks, never the whole clip), §5.3 (P11
//     "生成侧（VLM/人判读的前置）") and §6.3-3 (v1 frozen scope: "拼图生成器
//     (READY): P11 生成侧 contact sheet").
//   - ARCHITECTURE.md §2.4 AI-14 (`clean ≠ approval`; the produced evidence is a
//     structured `evidence-ref` attachment, never a release approval).
//   - ARCHITECTURE.md §3 I-6 (untrusted-content hardening: dynamic fields must be
//     XML/HTML escaped; output must carry no executable script / un-escaped
//     dynamic strings so the N08/N09 display layer gets a clean source).
//   - Node doc docs/construction/N06-verification/N06-05-contact-sheet-generator.md
//     §6/§8/§9/§10/§11.
//
// Scope discipline (node §8): this module ONLY generates an image + structured
// metadata. It contains no adjudication logic (no programmatic threshold verdict,
// no VLM/Human call), no Semantic QA, and no cross-renderer frame-composition
// verification. Suspect frames are consumed FROM the N06-03 measurement layer's
// `frameRefs`; uniform sampling is permitted as filler ONLY (node §6/§8).
//
// Untrusted-content boundary (I-6): every dynamic string that lands in the
// output metadata (frame-source description, `checkId`, file name, ...) is run
// through {@link escapeUntrustedText} before it is exposed.

import type { CheckEvidenceRef } from "../registry/index.js";

/**
 * An N02 AI-11 CAS-lite content handle (`sha256:<64 lowercase hex>`).
 *
 * A plain alias: the node §9 interface names this `CASRef`, but no new type is
 * invented — it is the exact handle format frozen by N02-04 and reused by
 * N06-01's `evidence-ref.casRef` (no new addressing scheme).
 */
export type CasRef = string;

/** The frozen CAS-lite handle pattern, mirrored from N06-01 validation. */
export const CONTACT_SHEET_CAS_REF_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** Integer N×M grid for the contact sheet (node §9 `gridDimensions`). */
export interface ContactSheetGridDimensions {
  readonly rows: number;
  readonly cols: number;
}

/**
 * One suspect frame consumed from the N06-03 measurement layer (node §6).
 *
 * The node §9 field is named `suspectFrameRefs`; the ELEMENT is widened from a
 * bare `number` to this structured ref because node §6/§11.1 require the output
 * label to name the originating `checkId` ("必须在输出数据结构中标注该帧来自哪个
 * checkId"), which a bare frame number cannot express. The frame number remains
 * the identifying field, so the "consume N06-03 `frameRefs`, never sample
 * independently" discipline is unchanged.
 */
export interface SuspectFrameRef {
  /** Frame number, taken verbatim from an N06-03 result's `frameRefs`. */
  readonly frameNumber: number;
  /** The measurement check (`M1`, `P2`, ...) that flagged this frame. */
  readonly checkId: string;
  /** The triggering confidence from N06-03 (`check` or `suspect`). */
  readonly confidence: "check" | "suspect";
  /** Raw N06-03 `numericEvidence` values, carried through unchanged. */
  readonly numericEvidence?: Readonly<Record<string, number>>;
  /** Optional untrusted frame-source description; escaped before output (I-6). */
  readonly source?: string;
}

/** Input to the contact-sheet generator (node §9 `ContactSheetRequest`). */
export interface ContactSheetRequest {
  /** N05 rendered artifact this sheet is generated from. */
  readonly renderedArtifactRef: CasRef;
  /** Suspect frames from N06-03; uniform sampling is filler only (node §8). */
  readonly suspectFrameRefs: readonly SuspectFrameRef[];
  /** N×M grid; `rows × cols` is the sheet capacity. */
  readonly gridDimensions: ContactSheetGridDimensions;
}

/**
 * One decoded RGBA8 frame thumbnail supplied by the caller's read-only probe.
 *
 * This is the measurement seam: the verifier package is dependency-free and MUST
 * NOT decode video itself (I-13 forbids a second FFmpeg path; frame extraction is
 * the N05 kinocut export path). The caller injects already-decoded pixels; this
 * module only composes them and never invokes a media tool.
 */
export interface ContactSheetFrame {
  readonly frameNumber: number;
  readonly width: number;
  readonly height: number;
  /** Row-major RGBA8 pixels; length MUST be `width * height * 4`. */
  readonly rgba: Uint8Array;
}

/** Read-only frame provider injected by the caller (see {@link ContactSheetFrame}). */
export interface ContactSheetFrameSource {
  /** Total frames available; drives uniform filler sampling and range checks. */
  readonly frameCount: number;
  /** Return the decoded frame, or `null` when unavailable (cell stays blank). */
  getFrame(frameNumber: number): ContactSheetFrame | null;
}

/** One structured thumbnail label (node §9 `frameLabels`). */
export interface ContactSheetFrameLabel {
  /** Grid cell index (row-major) this label describes. */
  readonly index: number;
  /** Frame number shown in the cell. */
  readonly frameNumber: number;
  /** Originating N06-03 `checkId`(s), joined by `,`; escaped (I-6). */
  readonly checkId?: string;
  /** Escaped untrusted frame-source description, when supplied (I-6). */
  readonly source?: string;
  /** `true` for a suspect/flagged frame, `false` for a uniform filler frame. */
  readonly flagged: boolean;
}

/** The generated grid image (node §6: the output artifact IS an image file). */
export interface ContactSheetImage {
  readonly width: number;
  readonly height: number;
  /** Encoded PNG bytes; content-addressed by {@link ContactSheetResult.imageRef}. */
  readonly bytes: Uint8Array;
}

/** Output of the contact-sheet generator (node §9 `ContactSheetResult`). */
export interface ContactSheetResult {
  /** CAS-lite handle of the generated sheet image. */
  readonly imageRef: CasRef;
  /**
   * The generated image bytes. An explicit extension over node §9 (which lists
   * only the two refs + labels): node §6 requires the output to be a real image
   * file, so the bytes are returned for the caller to persist under `imageRef`.
   * Large binaries are NOT committed to git (PROOF_PROTOCOL.md §5).
   */
  readonly image: ContactSheetImage;
  /** One label per rendered cell, in row-major grid order (escaped, I-6). */
  readonly frameLabels: readonly ContactSheetFrameLabel[];
  /** N06-01 `evidence-ref` handle so the registry can cite this artifact. */
  readonly evidenceRef: CheckEvidenceRef;
}

/** RGBA8 colour tuple. */
export type RgbaColor = readonly [number, number, number, number];

/** Thumbnail/scale/layout options; every member has a deterministic default. */
export interface ContactSheetOptions {
  readonly thumbnailWidth: number;
  readonly thumbnailHeight: number;
  readonly borderPixels: number;
  readonly background: RgbaColor;
  readonly frameBorder: RgbaColor;
  readonly flaggedBorder: RgbaColor;
}

/** Deterministic layout defaults (frozen; no randomness, no clock, no I/O). */
export const CONTACT_SHEET_DEFAULTS: ContactSheetOptions = Object.freeze({
  thumbnailWidth: 48,
  thumbnailHeight: 27,
  borderPixels: 2,
  background: [24, 24, 24, 255] as RgbaColor,
  frameBorder: [96, 96, 96, 255] as RgbaColor,
  flaggedBorder: [220, 40, 40, 255] as RgbaColor,
});

/** One planned grid cell (internal step before rasterization). */
export interface ContactSheetCell {
  readonly index: number;
  /** `null` = empty cell (no frame available for the slot). */
  readonly frameNumber: number | null;
  readonly checkId?: string;
  readonly source?: string;
  readonly flagged: boolean;
}

/**
 * Minimal structural view of an N06-03 measurement result consumed by
 * {@link collectSuspectFrameRefs}. Deliberately structural so both the Motion and
 * Perceptual result types are accepted without importing either concrete type and
 * without creating a cycle.
 */
export interface MeasurementResultLike {
  readonly checkId: string;
  readonly confidence: "clean" | "check" | "suspect" | "n/a";
  readonly frameRefs: readonly number[];
  readonly numericEvidence: Readonly<Record<string, number>>;
}
