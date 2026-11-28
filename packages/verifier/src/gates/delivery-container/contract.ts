// N06-02-deterministic-delivery-qa-gate — Delivery/Container QA gate contracts.
//
// Sources of truth:
//   - docs/construction/ARCHITECTURE.md §2.4 AI-14 (check-registry entry) and
//     AI-15 (gate-strength discipline: only unambiguous spec violations and the
//     photosensitivity safety red-line default to fail-closed).
//   - docs/research/motion-mcp-arch-review/13-verifier-evaluation.md §3.1, §5.1
//     and §6.3-1: D1-D9 are MUST/fail-closed spec checks; D10/D11 are
//     fail-closed only with a target platform profile, otherwise advisory;
//     D12/D13 are USEFUL and default advisory.
//   - Node doc docs/construction/N06-verification/N06-02-deterministic-delivery-qa-gate.md
//     §6/§9/§10/§11.
//
// Boundary note (I-13): this gate is pure program logic. It never spawns
// FFmpeg/FFprobe and never builds an FFmpeg command; the measured container
// facts arrive through the injected `DeliveryArtifactFacts` value produced by
// the caller's read-only probe (the N05-04 kinocut `info` path). Measurement of
// the raw signals is therefore not duplicated here.
//
// Scope note (node §8 / AI-15): only D1-D9, D10/D11 (with profile) and
// M8/M11 (motion-safety) may be fail-closed. D12/D13 are contractually advisory
// here and MUST NOT be raised to fail-closed in this node; M1-M7/M9/M10/M12 and
// the Perceptual/Semantic layers belong to N06-03/N06-04 and are absent.

import type {
  CheckConfidence,
  CheckEvidenceRef,
  CheckGate,
  CheckRegistryEntry,
} from "../../registry/index.js";

/** The Delivery/Container check ids owned by this node (node §6). */
export const DELIVERY_CHECK_IDS = [
  "D1",
  "D2",
  "D3",
  "D4",
  "D5",
  "D6",
  "D7",
  "D8",
  "D9",
  "D10",
  "D11",
  "D12",
  "D13",
] as const;

/** One member of {@link DELIVERY_CHECK_IDS}. */
export type DeliveryCheckId = (typeof DELIVERY_CHECK_IDS)[number];

/**
 * Gate verdict of one check.
 *
 * `not-applicable` is the only non-blocking non-pass: the check could not be
 * evaluated (missing measurement or missing optional input). It is deliberately
 * distinct from `pass` so a consumer can tell "checked and clean" from "not
 * checked". A `fail` from a `fail-closed` check is what blocks the pipeline;
 * `advisory` checks never return `fail` (node §6 / AI-15).
 */
export const GATE_VERDICTS = ["pass", "fail", "not-applicable"] as const;

/** One member of {@link GATE_VERDICTS}. */
export type GateVerdict = (typeof GATE_VERDICTS)[number];

/**
 * Error classification attached to a failed check (node §9), consumed by N07
 * Repair to distinguish input problems from render problems from safety red
 * lines. `spec-contradiction` is an input-side defect; `render-deviation` is a
 * produced-artifact defect; `safety-redline` is the photosensitivity hard gate.
 */
export const GATE_ERROR_CLASSES = [
  "spec-contradiction",
  "render-deviation",
  "safety-redline",
] as const;

/** One member of {@link GATE_ERROR_CLASSES}. */
export type GateErrorClass = (typeof GATE_ERROR_CLASSES)[number];

/**
 * An exact frame rate as a rational, never a lossy float.
 *
 * `numerator / denominator` frames per second. Rationals keep D2 exact and let
 * D6/D7/M8 derive one frame duration without rounding drift.
 */
export interface FrameRate {
  readonly numerator: number;
  readonly denominator: number;
}

/** Video stream facts required by D2/D4. */
export interface VideoStreamSpec {
  readonly codec: string;
  readonly profile?: string;
  readonly pixFmt?: string;
}

/** Audio track facts counted by D5/D7. */
export interface AudioTrackSpec {
  readonly codec: string;
  readonly sampleRate?: number;
  readonly channels?: number;
}

/**
 * The expected delivery spec — the unambiguous, upstream-given target.
 *
 * Node §8 forbids inventing a new profile format: this is the B′ IR shape the
 * caller already holds, not a Verifier-local spec store. D1-D6/D9 and D12/D13
 * judge the artifact against exactly these fields.
 */
export interface DeliveryExpectedSpec {
  /** D1 target frame width in pixels. */
  readonly width: number;
  /** D1 target frame height in pixels. */
  readonly height: number;
  /** D2 target frame rate. */
  readonly frameRate: FrameRate;
  /** D3 target exact frame count. */
  readonly frameCount: number;
  /** D4 target video codec/profile/pixel format. */
  readonly video: VideoStreamSpec;
  /** D5 audio track requirement. */
  readonly audio: {
    readonly required: boolean;
    readonly expectedTrackCount?: number;
  };
  /** D6 target duration in seconds. */
  readonly durationSeconds: number;
  /**
   * D9 provenance-recorded content hash (N02 AI-11 handle) to check the artifact
   * hash against. Absent ⇒ D9 is `not-applicable` (node §6 D9 note: this only
   * proves same-build consistency, never cross-build/cross-machine equality).
   */
  readonly expectedContentHash?: string;
}

/** D10 loudness target, present only when a target platform profile is supplied. */
export interface LoudnessTarget {
  readonly targetLufs: number;
  readonly toleranceLu: number;
}

/** D11 true-peak target, present only when a target platform profile is supplied. */
export interface TruePeakTarget {
  readonly maxDbtp: number;
}

/**
 * Target platform profile (node §9).
 *
 * Supplying it is what promotes D10/D11 from advisory to fail-closed (node §6).
 * A profile that omits a sub-target leaves that one check advisory.
 */
export interface TargetPlatformProfile {
  readonly id: string;
  readonly loudness?: LoudnessTarget;
  readonly truePeak?: TruePeakTarget;
}

/** A closed time interval, used by the advisory D12 silence/black detection. */
export interface TimeSegment {
  readonly startSeconds: number;
  readonly endSeconds: number;
}

/** File-level integrity facts for D8. */
export interface FileIntegrityFacts {
  readonly readable: boolean;
  readonly sizeBytes: number;
  /** Size the producer declared, when available; a mismatch is an integrity failure. */
  readonly declaredSizeBytes?: number;
  /** N02 AI-11 content hash of the bytes actually probed. */
  readonly contentHash: string;
}

/**
 * Measured container/stream facts produced by the caller's read-only probe.
 *
 * This is the measurement seam kept out of I-13: the gate compares and
 * classifies, it does not invoke a media tool. Nullable members are "not
 * measured / not present" and degrade the dependent check to `not-applicable`
 * rather than inventing a value.
 */
export interface DeliveryArtifactFacts {
  readonly width: number;
  readonly height: number;
  readonly frameRate: FrameRate | null;
  readonly frameCount: number;
  readonly video: VideoStreamSpec;
  readonly audioTracks: readonly AudioTrackSpec[];
  readonly durationSeconds: number;
  readonly videoDurationSeconds: number | null;
  readonly audioDurationSeconds: number | null;
  readonly integrity: FileIntegrityFacts;
  readonly loudnessLufs: number | null;
  readonly truePeakDbtp: number | null;
  /**
   * Measured silence/black segment spans. `null` means no producer measured the
   * signal (FP51); an array — including the empty array — means it was measured.
   */
  readonly silenceSegments: readonly TimeSegment[] | null;
  readonly blackSegments: readonly TimeSegment[] | null;
  /** Measured masking/delivery warnings. `null` means no detector measured it. */
  readonly maskingWarnings: readonly string[] | null;
}

/** Input to the deterministic Delivery/Container QA gate (node §9). */
export interface DeliveryGateInput {
  /** N02 AI-11 CAS handle the entries point at as evidence. */
  readonly renderedArtifactRef: CheckEvidenceRef;
  /** The unambiguous, upstream-given spec D1-D13 judge against. */
  readonly expectedSpec: DeliveryExpectedSpec;
  /** Optional target platform profile; its presence gates D10/D11 fail-closed. */
  readonly targetPlatformProfile?: TargetPlatformProfile;
  /** Measured facts of the artifact, produced by the injected read-only probe. */
  readonly facts: DeliveryArtifactFacts;
}

/** A human-readable diagnostic returned alongside a check outcome. */
export interface GateDiagnostic {
  readonly code: string;
  readonly message: string;
}

/** The raw outcome of one check before it is shaped into a registry entry. */
export interface CheckOutcome {
  readonly verdict: GateVerdict;
  readonly confidence: CheckConfidence;
  readonly gate: CheckGate;
  readonly errorClass?: GateErrorClass;
  readonly diagnostic: GateDiagnostic;
}

/**
 * One check result (node §9 `DeliveryGateResult`).
 *
 * `entry` is the exact N06-01 `CheckRegistryEntry` written to the registry; the
 * block/pass decision lives in `verdict`, never in the entry, so `clean ≠
 * approval` (AI-14) is preserved — the entry exposes raw `confidence` only.
 */
export interface DeliveryGateResult {
  readonly checkId: DeliveryCheckId;
  readonly entry: CheckRegistryEntry;
  readonly verdict: GateVerdict;
  readonly confidence: CheckConfidence;
  readonly errorClass?: GateErrorClass;
  readonly diagnostic: GateDiagnostic;
}

/**
 * The whole delivery gate run: per-check results plus an aggregate block
 * decision. `blockedBy` lists only `fail-closed` checks that failed — advisory
 * checks are recorded but can never appear there (AI-15).
 */
export interface DeliveryGateRun {
  readonly results: readonly DeliveryGateResult[];
  readonly entries: readonly CheckRegistryEntry[];
  /** `fail` iff at least one fail-closed check returned `fail`. */
  readonly verdict: "pass" | "fail";
  readonly blockedBy: readonly DeliveryCheckId[];
}
