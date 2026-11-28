// @motion/measurement-producers — FP12 measurement producers.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md and
// node doc docs/construction/VM-FACTORY-001/FP12-measurement-producers.md.
//
// AI-15 separation: this package MEASURES facts (through kinocut only, I-13). It
// imports the verifier to RUN its frozen decision layer over those facts, but the
// decision thresholds live in @motion/verifier and are never set here (AI-20).
export {
  MeasurementProducerError,
  MEASUREMENT_PRODUCER_ERROR_CODES,
  asProducerError,
} from "./errors.js";
export type { MeasurementProducerErrorCode } from "./errors.js";

export {
  FRAME_ANALYSIS_DEFAULTS,
  analyzeMeasuredFrames,
  detectBlackSpans,
  detectDuplicateSpans,
  detectFlashEvents,
  flashRatePerSecond,
  lumaSpread,
  meanFrameLuminance,
  spansToTimeSegments,
} from "./frame-analysis.js";
export type { FrameAnalysisResult, MeasuredFrame } from "./frame-analysis.js";

export {
  DEFAULT_MAX_MEASURED_FRAMES,
  DEFAULT_PRODUCER_TIMEOUT_MS,
  produceArtifactFacts,
} from "./producers.js";
export type { ProduceArtifactFactsOptions } from "./producers.js";

// FP24-audio-mix-mux-measure: the human-set audio measurement rule constants
// (AI-20). The decision thresholds that can block a delivery still live in
// @motion/verifier; these are the measurement-side projections only.
export {
  AUDIO_CLIPPING_CEILING_DBFS,
  AUDIO_LOUDNESS_TARGET_LUFS,
  AUDIO_LOUDNESS_TOLERANCE_LU,
  AUDIO_RULE_CONSTANTS,
  AUDIO_TRUE_PEAK_MAX_DBTP,
} from "./audio-rules.js";

export {
  DELIVERY_LAYER_TAG,
  MOTION_LAYER_TAG,
  PERCEPTUAL_LAYER_TAG,
  REGISTRY_CHECK_IDS,
  assertRegistryCoverageComplete,
  buildCheckCoverage,
} from "./coverage.js";

export { evaluateArtifact } from "./evaluate.js";
export type { EvaluateArtifactRequest } from "./evaluate.js";

export {
  VISUAL_QA_DEFAULTS,
  VISUAL_QA_GRID_HEIGHT,
  VISUAL_QA_GRID_WIDTH,
  analyzeMotionQa,
  analyzeMotionQaGrids,
  auditRestFrameLayoutBoxes,
  buildVisualQaRepairHints,
  downsampleGrayscale96x54,
  meanGrayDiff,
  measurePosterFrameDensity,
} from "./visual-qa.js";
export type {
  DeadMotionSpanFact,
  LayoutAuditCode,
  LayoutAuditFinding,
  LayoutRect,
  MotionQaFacts,
  PosterDensityFacts,
  RestFrameLayoutBox,
  SingleFramePopFact,
  VisualQaRepairCode,
  VisualQaRepairHint,
  VisualQaRgbaFrame,
} from "./visual-qa.js";

export type {
  ArtifactIdentity,
  AudioMeasurementFacts,
  CheckCoverageEntry,
  CheckCoverageStatus,
  ContainerMeasurementFacts,
  FlashEventFact,
  FrameMeasurementFacts,
  FrameRate,
  FrameSpan,
  MeasurementEvaluation,
  MeasurementFactSet,
  MeasurementRequest,
  ReadingTimeInputs,
  TimeSegment,
} from "./contract.js";
export { CHECK_COVERAGE_STATUSES } from "./contract.js";
