// FP25-caption-track �?the caption delivery gate contracts
// (ACR-FACTORY-FP25-001 §6 item 6; node document §6/§9).
//
// Sources of truth:
//   - docs/construction/ARCHITECTURE.md §2.4 AI-14 (check-registry entry) and
//     AI-15 (gate-strength discipline: only unambiguous spec violations default
//     to fail-closed; judgement calls are advisory).
//   - Node doc docs/construction/VM-FACTORY-001/FP25-caption-track.md §6/§10.
//
// The gate is PURE program logic: it compares a declared CaptionTrack with its
// delivered sidecar text and the delivered duration; it never spawns FFmpeg /
// kinocut and never writes a file (I-13). Measurement of the caption facts is
// the caller's; the gate only classifies.
//
// Two registry entries are produced (ACR §6.6):
//   * `delivery.captions` �?layer-tag `delivery-container`, measurement `program`,
//     gate `fail-closed`, evidence-ref the sidecar CAS ref. It fails closed only
//     on unambiguous specification violations: declared captions with no cue, an
//     invalid cue (end <= start, negative frame, empty text, overlap), a cue
//     beyond the delivered duration, an unparsable sidecar, or sidecar cue times
//     that differ from the track after the fixed rounding rule (tolerance 0).
//   * `delivery.captions.reading-time` �?layer-tag `delivery-container`,
//     measurement `program`, gate `advisory` (AI-15: reading time involves
//     judgement). It reuses the FP13 reading-time derivation; its words-per-
//     minute threshold is fixed by RULE (AI-20), never model-generated.
import type { CheckEvidenceRef, CheckGate, CheckRegistryEntry } from "../../registry/index.js";

/** The two caption check ids FP25 registers (ACR-FACTORY-FP25-001 §6 item 6). */
export const CAPTION_DELIVERY_CHECK_IDS = [
  "delivery.captions",
  "delivery.captions.reading-time",
] as const;
export type CaptionDeliveryCheckId = (typeof CAPTION_DELIVERY_CHECK_IDS)[number];

/** The `layer-tag` every caption check carries (AI-14; `13` §9-4). */
export const CAPTION_LAYER_TAG = "delivery-container" as const;

/** The sidecar formats the gate understands. */
export const CAPTION_GATE_FORMATS = ["srt", "webvtt"] as const;
export type CaptionGateFormat = (typeof CAPTION_GATE_FORMATS)[number];

/**
 * The fixed reading-speed threshold (words per minute) for the advisory
 * reading-time check. Fixed by RULE (AI-20); mirrors the FP13 default so the two
 * are one number, not two.
 */
export const CAPTION_READING_WORDS_PER_MINUTE = 200;

/** One declared caption cue (the gate's own read-only view). */
export interface CaptionCueView {
  readonly startFrame: number;
  readonly endFrame: number;
  readonly text: string;
}

/** The declared CaptionTrack view the gate judges. */
export interface CaptionTrackView {
  readonly language: string;
  readonly cues: readonly CaptionCueView[];
}

/** Input to the caption delivery gate (ACR §6.6). */
export interface CaptionGateInput {
  /** The CaptionTrack CAS ref (evidence handle). */
  readonly captionTrackRef: CheckEvidenceRef;
  /** The published sidecar CAS ref (evidence handle the fail-closed entry points at). */
  readonly sidecarRef: CheckEvidenceRef;
  readonly format: CaptionGateFormat;
  /** The delivery fps the sidecar timestamps were derived from. */
  readonly fps: number;
  /** The delivered duration in frames. */
  readonly durationInFrames: number;
  readonly track: CaptionTrackView;
  /** The delivered sidecar text. */
  readonly sidecarText: string;
}

/** A human-readable diagnostic returned alongside a caption check outcome. */
export interface CaptionGateDiagnostic {
  readonly code: string;
  readonly message: string;
}

/** The raw outcome of one caption check before it is shaped into a registry entry. */
export interface CaptionCheckOutcome {
  readonly verdict: "pass" | "fail" | "not-applicable";
  readonly confidence: "clean" | "check" | "suspect" | "n/a";
  readonly gate: CheckGate;
  readonly diagnostic: CaptionGateDiagnostic;
}

/** One caption check result (mirrors the delivery gate result shape). */
export interface CaptionGateResult {
  readonly checkId: CaptionDeliveryCheckId;
  readonly entry: CheckRegistryEntry;
  readonly verdict: CaptionCheckOutcome["verdict"];
  readonly confidence: CaptionCheckOutcome["confidence"];
  readonly diagnostic: CaptionGateDiagnostic;
}

/** The whole caption gate run. `blockedBy` lists only fail-closed failures. */
export interface CaptionGateRun {
  readonly results: readonly CaptionGateResult[];
  readonly entries: readonly CheckRegistryEntry[];
  readonly verdict: "pass" | "fail";
  readonly blockedBy: readonly CaptionDeliveryCheckId[];
}
