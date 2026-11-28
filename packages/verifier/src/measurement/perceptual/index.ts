// @motion/verifier/measurement/perceptual — N06-03 Perceptual QA advisory measurement.
//
// The advisory native-metric/regression subset P1/P2/P3/P5/P10: pure program
// classification over injected hashes/metrics, always `gate=advisory`
// (ARCHITECTURE.md §2.4 AI-15, §7-7; 13-verifier-evaluation.md §6.3-2). P4 and
// P6-P9 are explicitly out of v1 scope.
export {
  PERCEPTUAL_DEFAULT_THRESHOLDS,
  PERCEPTUAL_LAYER_TAG,
  PERCEPTUAL_MEASUREMENT_CHECK_IDS,
  PERCEPTUAL_MEASUREMENT_GATE,
} from "./contract.js";
export type {
  AudioCueSample,
  PerceptualMeasurementCheckId,
  PerceptualMeasurementFacts,
  PerceptualMeasurementInput,
  PerceptualMeasurementResult,
  PerceptualMeasurementRun,
  PerceptualThresholds,
  PsnrSample,
  SsimVmafSample,
} from "./contract.js";
export { checkP1, checkP10, checkP2, checkP3, checkP5 } from "./checks.js";
export type { PerceptualOutcome } from "./checks.js";
export {
  evaluateAndRegisterPerceptualMeasurement,
  evaluatePerceptualMeasurement,
  registerPerceptualMeasurement,
} from "./run.js";
