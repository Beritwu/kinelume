// FP26-sequence-assembly-transitions — public `@motion/core/sequence` surface.
//
// Consumers:
//   - the Core Agent Facade exposes `exportProject` (a programmatic, non
//     model-visible entry point) that drives this module;
//   - the FP26 real-stack test and the FP06 regression drive it on the real
//     Remotion host + kinocut.
//
// No new model-visible tool is added (ACR-FACTORY-FP26-001 §6 item 7 / owner
// decision (d)).
export { TRANSITION_OUT_KINDS, validateTransitionOut } from "./boundary.js";
export type { TransitionOut, TransitionOutKind, TransitionOutValidation } from "./boundary.js";
export {
  SEQUENCE_ERROR_CODES,
  classifyBoundary,
  normalizeSequence,
  orderShots,
} from "./normalize.js";
export type {
  BoundaryClassification,
  NormalizeSequenceError,
  NormalizeSequenceOk,
  NormalizeSequenceOptions,
  NormalizeSequenceResult,
  NormalizedSequence,
  SequenceErrorCode,
  SequenceSpan,
} from "./normalize.js";
export {
  blendRgbaFrames,
  composeTransitionFrame,
  crossShotTransitionComponent,
  transitionOverlapWeight,
} from "./transition-component.js";
export type { CrossShotTransitionPlan, CrossShotTransitionProps } from "./transition-component.js";
export { SequenceImageError, decodePng, encodePng } from "./png.js";
export type { RgbaImage } from "./png.js";
export { EXPORT_PROJECT_DIAGNOSTIC_CODES, exportProject } from "./assemble.js";
export type {
  ExportProjectDiagnosticCode,
  ExportProjectFailure,
  ExportProjectOptions,
  ExportProjectOutcome,
  ExportProjectSuccess,
  ProjectReceipt,
  ProjectReceiptShotEntry,
} from "./assemble.js";
