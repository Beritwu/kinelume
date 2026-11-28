// N06-02-deterministic-delivery-qa-gate — Motion-safety (M8/M11) contracts.
//
// Only the two motion checks that AI-15 keeps fail-closed live here:
//   - M11 photosensitivity: a safety red line, fail-closed with NO exemption.
//   - M8 A/V sync: fail-closed via the deterministic tolerance
//     `max(12ms, 500/fps)` with weak-correlation downgrade to `confidence=n/a`
//     (never FAIL).
// The remaining Motion measurements (M1-M7, M9, M10, M12) are the N06-03
// advisory layer and MUST NOT be implemented here (node §8; N06-03 §8).
//
// As with the delivery gate, this module is pure program logic and does not
// touch FFmpeg/FFprobe (I-13); facts arrive through the caller's probe.

import type { CheckConfidence, CheckEvidenceRef } from "../../registry/index.js";
import type {
  FrameRate,
  GateDiagnostic,
  GateErrorClass,
  GateVerdict,
} from "../delivery-container/contract.js";

// Re-export the shared gate primitives so M8/M11 modules import from one place.
export type { CheckOutcome, FrameRate } from "../delivery-container/contract.js";

/** The Motion check ids owned by this node (node §6). */
export const MOTION_SAFETY_CHECK_IDS = ["M8", "M11"] as const;

/** One member of {@link MOTION_SAFETY_CHECK_IDS}. */
export type MotionSafetyCheckId = (typeof MOTION_SAFETY_CHECK_IDS)[number];

/** One measured flash event (evidence for M11; detection is upstream). */
export interface FlashEvent {
  readonly timestampSeconds: number;
  /** Relative luminance change across the event, in [0, 1]. */
  readonly luminanceDelta: number;
  /** Fraction of the frame area affected, in [0, 1]. */
  readonly affectedAreaRatio: number;
}

/**
 * Photosensitivity facts for M11.
 *
 * `redlineExceeded` is the authoritative verdict from the FFmpeg
 * `photosensitivity` detector reached through the caller's read-only probe;
 * `events` are the supporting raw evidence. This node deliberately does not
 * invent its own flash threshold, so it enforces the upstream red-line verdict
 * unconditionally and records the evidence.
 */
export interface PhotosensitivityFacts {
  readonly redlineExceeded: boolean;
  readonly events: readonly FlashEvent[];
}

/** A/V sync facts for M8. */
export interface AvSyncFacts {
  /** Measured audio-video offset in milliseconds (signed). */
  readonly offsetMs: number;
  /**
   * Correlation strength. `weak` means the signals did not correlate reliably,
   * so the offset must be downgraded to `confidence=n/a` rather than judged
   * (13 §3.2 M8: weak correlation is not passed off as a pass).
   */
  readonly confidence: "strong" | "weak";
}

/** Motion-safety facts. Null members degrade their check to `not-applicable`. */
export interface MotionSafetyFacts {
  readonly photosensitivity: PhotosensitivityFacts | null;
  readonly avSync: AvSyncFacts | null;
}

/** Input to the Motion-safety gate. */
export interface MotionSafetyInput {
  /** N02 AI-11 CAS handle the entries point at as evidence. */
  readonly renderedArtifactRef: CheckEvidenceRef;
  /** The expected frame rate; M8's tolerance is derived from it. */
  readonly frameRate: FrameRate;
  readonly facts: MotionSafetyFacts;
}

/** One M8/M11 result, mirroring `DeliveryGateResult`. */
export interface MotionSafetyGateResult {
  readonly checkId: MotionSafetyCheckId;
  readonly entry: import("../../registry/index.js").CheckRegistryEntry;
  readonly verdict: GateVerdict;
  readonly confidence: CheckConfidence;
  readonly errorClass?: GateErrorClass;
  readonly diagnostic: GateDiagnostic;
}

/** Aggregate Motion-safety run. */
export interface MotionSafetyGateRun {
  readonly results: readonly MotionSafetyGateResult[];
  readonly entries: readonly import("../../registry/index.js").CheckRegistryEntry[];
  readonly verdict: "pass" | "fail";
  readonly blockedBy: readonly MotionSafetyCheckId[];
}
