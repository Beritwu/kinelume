// FP12-measurement-producers — producer contracts.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md §6
// item 1 (typed facts + evidence-ref for the checks measurable from container +
// frame data) and node doc FP12-measurement-producers.md §6/§9.
//
// A producer MEASURES and emits raw, typed facts; it never judges. The verifier
// decision layer (AI-15) consumes the facts and classifies them with the
// human-set thresholds frozen in @motion/verifier. Nothing here sets a verifier
// gate threshold (AI-20) and nothing here reads the artifact itself outside the
// kinocut transport / in-process decode of kinocut output (I-13).
import type {
  CheckEvidenceRef,
  CheckRegistryEntry,
  DeliveryExpectedSpec,
  DeliveryGateRun,
  FrameRate,
  HostLayoutBoxMetadata,
  IntentGatingResult,
  MotionMeasurementRun,
  MotionSafetyGateRun,
  PerceptualMeasurementRun,
  ReadingTimeReport,
  TimeSegment,
} from "@motion/verifier";

import type { MotionQaFacts, VisualQaRepairHint } from "./visual-qa.js";

/** The identity of the measured artifact (content-addressed; AI-11/AI-18). */
export interface ArtifactIdentity {
  /** `sha256:<64 hex>` content handle of the measured artifact. */
  readonly casRef: string;
  readonly path: string;
  readonly sizeBytes: number;
}

/** A half-open-free (inclusive) frame span. */
export interface FrameSpan {
  readonly startFrame: number;
  readonly endFrame: number;
}

/** One detected luminance flash event (a measured fact, not a verdict). */
export interface FlashEventFact {
  /** Frame the change landed on. */
  readonly frame: number;
  /** Signed relative-luminance change across the event, in [-1, 1]. */
  readonly lumaDelta: number;
  readonly fromLuma: number;
  readonly toLuma: number;
}

/**
 * Container facts mapped straight from the FP05 exact kinocut probe.
 *
 * These are the same objective media facts FP05 measures; FP12 records them as
 * the producer for the delivery checks so the coverage record can trace every
 * delivery check to a producer.
 */
export interface ContainerMeasurementFacts {
  readonly width: number;
  readonly height: number;
  readonly frameRate: FrameRate | null;
  readonly frameCount: number;
  readonly durationSeconds: number;
  readonly videoCodec: string;
  readonly audioTrackCount: number;
  readonly sizeBytes: number;
  readonly contentHash: string;
}

/**
 * Frame-level facts, decoded from kinocut-extracted frames in-process.
 *
 * `lumaSeries` and `frameHashes` are the raw per-frame measurements; the spans
 * and the flash rate are deterministic projections of them under the fixed,
 * auditable constants in `frame-analysis.ts` (never model-set thresholds).
 */
export interface FrameMeasurementFacts {
  readonly frameRate: FrameRate;
  readonly frameCount: number;
  /** Per-frame mean relative luminance in [0, 1]. */
  readonly lumaSeries: readonly number[];
  /** Per-frame sha256 of the decoded frame picture (duplicate detection). */
  readonly frameHashes: readonly string[];
  /** Contiguous runs of black frames (<= the black-luma constant). */
  readonly blackSpans: readonly FrameSpan[];
  /** Contiguous runs of >= 2 adjacent byte-identical frames. */
  readonly duplicateSpans: readonly FrameSpan[];
  /** Luminance flash events (|delta| >= the flash constant). */
  readonly flashEvents: readonly FlashEventFact[];
  /** Flash count divided by duration, events per second (0 for zero duration). */
  readonly flashRatePerSecond: number;
  /** `max(lumaSeries) - min(lumaSeries)`. */
  readonly lumaSpread: number;
  /** Deterministic 96x54 Visual QA motion & poster facts (Stage 1). */
  readonly visualQa?: MotionQaFacts;
  /** Structured repair hints derived from Visual QA findings. */
  readonly repairHints?: readonly VisualQaRepairHint[];
}

/** Text-reading-time inputs the host exports (on-screen text + frame range). */
export interface ReadingTimeInputs {
  readonly boxes: readonly HostLayoutBoxMetadata[];
  /** Deterministic reading-time report derived from the boxes (fixed text). */
  readonly report: ReadingTimeReport;
}

/**
 * Audio facts, measured through kinocut (FP24-audio-mix-mux-measure, ACT-FACTORY
 * ACR-FACTORY-FP24-001 §6 item 3).
 *
 * Every value is a raw kinocut measurement (integrated loudness, true peak,
 * peak level, silence, per-stream durations) or a deterministic projection of
 * one under a fixed rule constant ({@link AudioMeasurementFacts.clipping} uses
 * `AUDIO_CLIPPING_CEILING_DBFS`). Nullable members are "not measured" and
 * degrade the dependent check to `n/a`, never to a fabricated value.
 */
export interface AudioMeasurementFacts {
  /** Number of audio streams the artifact carries (0 = no audio). */
  readonly audioTrackCount: number;
  /** Integrated loudness in LUFS, or null when not measured. */
  readonly loudnessLufs: number | null;
  /** True peak in dBTP, or null when not measured. */
  readonly truePeakDbtp: number | null;
  /** Maximum measured peak level in dBFS, or null. */
  readonly maxPeakLevelDb: number | null;
  /** `true` when `maxPeakLevelDb` reaches the rule clipping ceiling. */
  readonly clipping: boolean;
  /** The rule ceiling applied to derive {@link clipping}. */
  readonly clippingCeilingDbfs: number;
  /** Measured silence ranges. */
  readonly silenceRanges: readonly TimeSegment[];
  /** Video-stream duration in seconds (`frame_count / fps`), or null. */
  readonly videoDurationSeconds: number | null;
  /** Audio-track duration in seconds, or null. */
  readonly audioDurationSeconds: number | null;
  /** Signed A/V stream-duration offset in milliseconds, or null. */
  readonly avSyncMs: number | null;
  /**
   * How the loudness was obtained, recorded honestly: `measured` when a real
   * integrated value was read, `none` when no audio stream was present.
   */
  readonly loudnessMode: "measured" | "none";
}

/** Everything one producer run emitted for an artifact. */
export interface MeasurementFactSet {
  readonly artifact: ArtifactIdentity;
  readonly evidenceRef: CheckEvidenceRef;
  readonly container: ContainerMeasurementFacts;
  /** `null` when frame-level measurement was impossible (structured reason). */
  readonly frames: FrameMeasurementFacts | null;
  /**
   * FP51-FIX-01 part B: the structured reason frame measurement was unavailable
   * (`<CODE>: <message>`), or `null`/omitted when frames were measured. The
   * container and audio facts remain valid when this is set.
   */
  readonly frameUnavailableReason?: string | null;
  /** `null` when no layout boxes were supplied (reading-time not applicable). */
  readonly readingTime: ReadingTimeInputs | null;
  /** Audio facts (FP24). Always present; `audioTrackCount=0` means no audio. */
  readonly audio: AudioMeasurementFacts;
}

/** Coverage status of one registry check in an evaluation record. */
export const CHECK_COVERAGE_STATUSES = ["produced", "n/a", "unavailable"] as const;

/** One member of {@link CHECK_COVERAGE_STATUSES}. */
export type CheckCoverageStatus = (typeof CHECK_COVERAGE_STATUSES)[number];

/**
 * One row of the evaluation record: how a registry check traces to a producer
 * (node §6 item 3 / §10: "every check in the registry traces to a producer or an
 * explicit n/a rationale").
 */
export interface CheckCoverageEntry {
  readonly checkId: string;
  readonly layerTag: string;
  readonly gate: string;
  readonly status: CheckCoverageStatus;
  /** The producer that supplies this check's facts; present iff `status=produced`. */
  readonly producer?: string;
  /** Evidence handle the produced fact carries; present iff `status=produced`. */
  readonly evidenceRef?: CheckEvidenceRef;
  /** Explicit rationale for `n/a`/`unavailable`; present iff not `produced`. */
  readonly reason?: string;
}

/** The full evaluation record one measured artifact produces. */
export interface MeasurementEvaluation {
  readonly artifact: ArtifactIdentity;
  readonly facts: MeasurementFactSet | null;
  readonly coverage: readonly CheckCoverageEntry[];
  readonly registryEntries: readonly CheckRegistryEntry[];
  readonly delivery: DeliveryGateRun | null;
  readonly motionSafety: MotionSafetyGateRun | null;
  readonly motion: MotionMeasurementRun | null;
  readonly perceptual: PerceptualMeasurementRun | null;
  /** Intent whitelist decisions (with `intentional` per-check acceptances). */
  readonly gating: IntentGatingResult | null;
  /** A structured reason when container/frame measurement was unavailable. */
  readonly unavailableReason: string | null;
}

/** Request for {@link MeasurementRequest} producers. */
export interface MeasurementRequest {
  /** Absolute path of the rendered artifact to measure. */
  readonly artifactPath: string;
  /** Allowed path roots (I-3). */
  readonly allowedRoots: readonly string[];
  /** The artifact frame rate, for index->time conversion (from the Shot spec). */
  readonly frameRate: FrameRate;
  /** The unambiguous delivery spec D1-D13 judge against (caller-supplied). */
  readonly expectedSpec: DeliveryExpectedSpec;
  /**
   * Host-authored on-screen text layout boxes (node §6 item 1). Omitted means
   * the reading-time input fact is `n/a`.
   */
  readonly readingTimeBoxes?: readonly HostLayoutBoxMetadata[];
  /** Bounded work directory frames are decoded into. */
  readonly workDirectory: string;
  /** Hard ceiling on decoded frame count; above it frames are `unavailable`. */
  readonly maxFrames?: number;
}

/** Optional ratios/thresholds that are MEASUREMENT parameters, not gate limits. */
export interface FrameAnalysisConstants {
  /** Mean relative luminance at/below which a frame counts as black. */
  readonly blackLumaMax: number;
  /** Minimum |luma delta| between adjacent frames to register a flash event. */
  readonly flashLumaDeltaMin: number;
  /** Minimum contiguous run length for a black/duplicate span. */
  readonly minSpanFrames: number;
}

export type { FrameRate, TimeSegment };
