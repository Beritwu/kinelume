// N06-03-motion-qa-measurement-layer — Perceptual QA advisory measurement contracts.
//
// Sources of truth:
//   - docs/construction/ARCHITECTURE.md §2.4 AI-14/AI-15, §7-7 (Verifier accepts
//     only `reference_eligible=true` inputs; P1-P3 reference comparison holds in
//     v1 CORE — a frozen ruling that MUST NOT be re-opened).
//   - docs/research/motion-mcp-arch-review/13-verifier-evaluation.md §3.3
//     (Perceptual false-positive risk), §5.3 (grading) and §6.3-2 (the v1 frozen
//     advisory subset: P1/P2/P3/P5/P10).
//   - docs/research/motion-mcp-round2/05-verifier-design-study.md §4 (native
//     metric table, quoted below).
//   - Node doc docs/construction/N06-verification/N06-03-motion-qa-measurement-layer.md
//     §6/§9/§10/§11.
//
// Scope discipline (node §8; AI-15): EVERY check here is `layer-tag=perceptual`,
// `measurement=program`, `gate=advisory`. P4 and P6-P9 are explicitly out of v1
// scope and are absent. P1/P2/P3 MUST refuse to compare a non-`reference_eligible`
// input and return `confidence=n/a` rather than silently skipping (node §8/§11.3).
//
// Measurement seam: raw frame bytes / metric values are measured by the caller
// and injected; this module classifies only. It performs no hashing, no pixel or
// audio decoding, no I/O.

import type {
  CheckConfidence,
  CheckEvidenceRef,
  CheckGate,
  CheckRegistryEntry,
} from "../../registry/index.js";
import type { GateDiagnostic } from "../../gates/delivery-container/contract.js";

/** The Perceptual check ids owned by this node (node §6). P4/P6-P9 are out of v1. */
export const PERCEPTUAL_MEASUREMENT_CHECK_IDS = ["P1", "P2", "P3", "P5", "P10"] as const;

/** One member of {@link PERCEPTUAL_MEASUREMENT_CHECK_IDS}. */
export type PerceptualMeasurementCheckId = (typeof PERCEPTUAL_MEASUREMENT_CHECK_IDS)[number];

/** The one AI-14 `layer-tag` every check here carries. */
export const PERCEPTUAL_LAYER_TAG = "perceptual" as const;

/**
 * The only gate strength this layer may emit (AI-15; node §8/§9). Frozen as a
 * literal and asserted in a regression test: no Perceptual measurement result may
 * carry `fail-closed`.
 */
export const PERCEPTUAL_MEASUREMENT_GATE: CheckGate = "advisory";

/**
 * Default thresholds (R2-05 §4). Only P5's value is frozen upstream
 * (`STILL_GATE_MAX_LUMA_SPREAD = 0.18`); the P2/P3 thresholds are configurable
 * and these are advisory defaults, not acceptance criteria (node §6).
 */
export const PERCEPTUAL_DEFAULT_THRESHOLDS = Object.freeze({
  psnrDb: 30,
  ssim: 0.95,
  vmaf: 80,
  /** kinocut `STILL_GATE_MAX_LUMA_SPREAD` (R2-05 §4 P5). */
  lumaSpread: 0.18,
  /** Absolute SFX presence floor in dBFS (R2-05 §4 P10; talkcraft solo ≥ -45 dBFS). */
  audioPresenceDb: -45,
} as const);

/** One P2 per-frame PSNR sample (dB). */
export interface PsnrSample {
  readonly frame: number;
  readonly psnrDb: number;
}

/** One P3 per-frame SSIM (0-1) and/or VMAF (0-100) sample. */
export interface SsimVmafSample {
  readonly frame: number;
  readonly ssim?: number;
  readonly vmaf?: number;
}

/** One P10 audio cue sample. */
export interface AudioCueSample {
  readonly frame: number;
  /** Measured cue peak in dBFS. */
  readonly peakDb: number;
  /** True when the cue is masked by another element; a measured flag. */
  readonly masked: boolean;
}

/**
 * Facts the caller measured for the Perceptual layer. Nullable members are
 * "not measured / not supplied" and degrade the dependent check to `n/a`.
 */
export interface PerceptualMeasurementFacts {
  /**
   * AI-06 / ARCHITECTURE.md §7-7 `reference_eligible` flag of the compared
   * input. P1/P2/P3 compare only when this is `true`; otherwise they refuse.
   */
  readonly referenceEligible: boolean;
  /** Per-frame reference hashes (P1); `null` = not supplied. */
  readonly referenceHashes: readonly string[] | null;
  /** Per-frame candidate hashes (P1); `null` = not supplied. */
  readonly candidateHashes: readonly string[] | null;
  /** Measured P2 samples; `null` = not measured. */
  readonly psnrSamples: readonly PsnrSample[] | null;
  /** Measured P3 samples; `null` = not measured. */
  readonly ssimVmafSamples: readonly SsimVmafSample[] | null;
  /** Measured P5 luma spread; `null` = not measured. */
  readonly lumaSpread: number | null;
  /** Measured P10 audio cues; `null` = not measured. */
  readonly audioCues: readonly AudioCueSample[] | null;
}

/** Optional threshold overrides; omitted members fall back to the defaults. */
export interface PerceptualThresholds {
  readonly psnrDb?: number;
  readonly ssim?: number;
  readonly vmaf?: number;
  readonly lumaSpread?: number;
  readonly audioPresenceDb?: number;
}

/** Input to the Perceptual measurement layer (node §9). */
export interface PerceptualMeasurementInput {
  /** N02 AI-11 CAS handle every entry points at as evidence. */
  readonly renderedArtifactRef: CheckEvidenceRef;
  readonly facts: PerceptualMeasurementFacts;
  readonly thresholds?: PerceptualThresholds;
}

/**
 * One Perceptual measurement result (node §9).
 *
 * `referenceEligible` is present (and meaningful) only for P1/P2/P3; the others
 * omit it. `entry.gate` is always `advisory`; `clean` is NOT approval (AI-14).
 */
export interface PerceptualMeasurementResult {
  readonly checkId: PerceptualMeasurementCheckId;
  readonly entry: CheckRegistryEntry;
  readonly confidence: CheckConfidence;
  readonly frameRefs: readonly number[];
  readonly numericEvidence: Readonly<Record<string, number>>;
  /** Only produced by P1/P2/P3; the AI-06 §7-7 eligibility of the input. */
  readonly referenceEligible?: boolean;
  readonly diagnostic: GateDiagnostic;
}

/** The whole Perceptual measurement run. No aggregate block decision: all advisory. */
export interface PerceptualMeasurementRun {
  readonly results: readonly PerceptualMeasurementResult[];
  readonly entries: readonly CheckRegistryEntry[];
}
