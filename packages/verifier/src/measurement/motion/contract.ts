// N06-03-motion-qa-measurement-layer — Motion QA advisory measurement contracts.
//
// Sources of truth:
//   - docs/construction/ARCHITECTURE.md §2.4 AI-14 (check-registry entry) and
//     AI-15 (gate-strength discipline: only unambiguous spec violations and the
//     photosensitivity safety red line are fail-closed; every other layer is
//     advisory + intent whitelist).
//   - docs/research/motion-mcp-arch-review/13-verifier-evaluation.md §3.2
//     (Motion QA false-positive risk), §5.2 (grading) and §6.3-2 (the v1 frozen
//     advisory measurement subset: M1–M7, M9, M10, M12).
//   - docs/research/motion-mcp-round2/05-verifier-design-study.md §3 (the
//     motioner threshold table, quoted verbatim below).
//   - Node doc docs/construction/N06-verification/N06-03-motion-qa-measurement-layer.md
//     §6/§9/§10/§11.
//
// Scope discipline (node §8; AI-15): EVERY check in this module is
// `layer-tag=motion`, `measurement=program`, `gate=advisory`. There is no
// fail-closed path here by construction. M8/M11 stay fail-closed in N06-02 and
// are NOT re-implemented. M6 with no hand-offs plan is not guessed: it reports
// `confidence=n/a`.
//
// Measurement seam: as with the N06-02 gates, raw signals are measured by the
// caller's read-only probe and injected as plain numbers. This module is pure
// classification over that evidence; it contains no filesystem/process/network
// access and no media-tool invocation (I-13).

import type {
  CheckConfidence,
  CheckEvidenceRef,
  CheckGate,
  CheckRegistryEntry,
} from "../../registry/index.js";
import type {
  FrameRate,
  GateDiagnostic,
  TimeSegment,
} from "../../gates/delivery-container/contract.js";

/** The Motion check ids owned by this node (node §6). M8/M11 are N06-02. */
export const MOTION_MEASUREMENT_CHECK_IDS = [
  "M1",
  "M2",
  "M3",
  "M4",
  "M5",
  "M6",
  "M7",
  "M9",
  "M10",
  "M12",
] as const;

/** One member of {@link MOTION_MEASUREMENT_CHECK_IDS}. */
export type MotionMeasurementCheckId = (typeof MOTION_MEASUREMENT_CHECK_IDS)[number];

/**
 * The one AI-14 `layer-tag` every check here carries. Kept a literal so a
 * reviewer can confirm no Semantic/Perceptual entry is emitted from this module.
 */
export const MOTION_LAYER_TAG = "motion" as const;

/**
 * The only gate strength this layer may emit (AI-15; node §8/§9). It is frozen
 * as a literal and re-asserted in a regression test: no measurement result may
 * ever carry `fail-closed`.
 */
export const MOTION_MEASUREMENT_GATE: CheckGate = "advisory";

/**
 * Frozen thresholds (R2-05 §3 motioner defaults, quoted in node §6). Exported so
 * tests and downstream consumers (N06-04 intent whitelist, N07 Repair) can cite
 * the exact numbers rather than rediscovering them.
 */
export const MOTION_THRESHOLDS = Object.freeze({
  /** M1 POP: `motion > popAbs` and `> popRatio × max(localMedian, popMedianFloor)`. */
  popAbs: 5.0,
  popRatio: 3.2,
  popMedianFloor: 0.35,
  /** M1 local median half-window (radius 4, immediate neighbour excluded). */
  popMedianRadius: 4,
  /** M2 STUTTER: `motion < freezeEps` while adjacent frames are `> moving`. */
  freezeEps: 0.12,
  moving: 0.8,
  /** M3 HITCH: `> hitchFloor` yet `< hitchRatio × surroundingMin`, which is `> hitchAroundMin`. */
  hitchFloor: 0.12,
  hitchRatio: 0.35,
  hitchAroundMin: 1.6,
  /** M4 JERK: neighbourhood max `< jerkNeighborMax`, cell `> jerkCell`, next `> jerkNextRatio × cell`. */
  jerkNeighborMax: 0.25,
  jerkCell: 2.5,
  jerkNextRatio: 0.5,
  /** M5 TELEPORT: cell `> teleportCell` and `> teleportRatio × max(neighbours)`. */
  teleportCell: 2.5,
  teleportRatio: 4,
  /** M6 HANDOFF-JUMP: motion `> handoffMotion` with neighbour max `< handoffNeighborMax`. */
  handoffMotion: 2.5,
  handoffNeighborMax: 0.25,
  /** M7 roughness `> roughnessCheck` is recorded as `check`, never a defect. */
  roughnessCheck: 2.5,
  /** M9 static segment threshold (anti-PPT); advisory in N06-02/N06-03. */
  staticMinSeconds: 0.8,
  /** M10 temporal jitter: detrended `|residual| > jitterResidual` on `>= jitterMinFrames` frames. */
  jitterResidual: 0.5,
  jitterMinFrames: 6,
  /** M10 source-noise ratio at/above which the jitter flag is downgraded. */
  jitterNoiseDowngrade: 0.8,
  /** M12 word landing: `|anchor - wordStart| <= wordTolerance`, relaxed to wordToleranceRelaxed. */
  wordTolerance: 0.1,
  wordToleranceRelaxed: 0.2,
  /** M12 anchor must sit at least this far before the shot-out point. */
  wordShotOutMargin: 0.5,
} as const);

/** One M12 word-level anchor (node §6; R2-05 §3 M12). */
export interface WordAnchor {
  /** Video frame the anchor was placed on. */
  readonly frame: number;
  /** Anchor time in seconds. */
  readonly anchorSeconds: number;
  /** Word-level speech start the anchor should land on, in seconds. */
  readonly wordStartSeconds: number;
  /** Shot-out (edit point) time in seconds; the anchor must precede it. */
  readonly shotOutSeconds: number;
}

/**
 * Facts the caller's read-only probe measured for the Motion layer.
 *
 * Every nullable member is "not measured / not supplied"; the dependent check
 * degrades to `confidence=n/a` rather than inventing a value. `handoffs` is the
 * special case the node calls out: `null` means NO plan input at all (M6 cannot
 * be judged), while `[]` is a supplied plan with no hand-off points (M6 is
 * measured and clean).
 */
export interface MotionMeasurementFacts {
  /** Per-frame motion magnitude (motioner units), indexed by frame number. */
  readonly motionSeries: readonly number[] | null;
  /** Frame rate, used to convert frame indices to durations (M9). */
  readonly frameRate: FrameRate;
  /** Hand-off frame indices from the transition plan; `null` = no plan (M6 → n/a). */
  readonly handoffs: readonly number[] | null;
  /** Static segments already detected upstream (M9); `null` = not measured. */
  readonly staticSegments: readonly TimeSegment[] | null;
  /** Source-noise ratio in [0,1] used to downgrade M10; `null` = not supplied. */
  readonly sourceNoiseRatio: number | null;
  /** M12 word-level anchors; `null` = not supplied. */
  readonly wordAnchors: readonly WordAnchor[] | null;
}

/** Input to the Motion measurement layer (node §9). */
export interface MotionMeasurementInput {
  /** N02 AI-11 CAS handle every entry points at as evidence. */
  readonly renderedArtifactRef: CheckEvidenceRef;
  readonly facts: MotionMeasurementFacts;
}

/**
 * One Motion measurement result (node §9).
 *
 * `entry.gate` is always `advisory`; `confidence` mirrors `entry.confidence` for
 * convenience. `frameRefs` are the triggering frames and `numericEvidence` the
 * raw measured values/thresholds, so N06-04/N06-05/N07 can cite exact evidence.
 * `clean` here is NOT approval to ship (AI-14).
 */
export interface MotionMeasurementResult {
  readonly checkId: MotionMeasurementCheckId;
  readonly entry: CheckRegistryEntry;
  readonly confidence: CheckConfidence;
  readonly frameRefs: readonly number[];
  readonly numericEvidence: Readonly<Record<string, number>>;
  /**
   * Raw labels of checks that can co-trigger on the same frame (node §6
   * correlation hint: M1/P6/M11 overlap). This is a hint only; no cross-check
   * deduplication algorithm is implemented here.
   */
  readonly overlapHints?: readonly string[];
  readonly diagnostic: GateDiagnostic;
}

/** The whole Motion measurement run. No aggregate block decision: all advisory. */
export interface MotionMeasurementRun {
  readonly results: readonly MotionMeasurementResult[];
  readonly entries: readonly CheckRegistryEntry[];
}
