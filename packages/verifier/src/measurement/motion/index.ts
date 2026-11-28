// @motion/verifier/measurement/motion — N06-03 Motion QA advisory measurement.
//
// The advisory measurement/prescreen layer for M1-M7/M9/M10/M12: pure program
// classification over injected motion evidence, always `gate=advisory`
// (ARCHITECTURE.md §2.4 AI-15; 13-verifier-evaluation.md §6.3-2). M8/M11 remain
// fail-closed in N06-02 and are not implemented here.
export {
  MOTION_LAYER_TAG,
  MOTION_MEASUREMENT_CHECK_IDS,
  MOTION_MEASUREMENT_GATE,
  MOTION_THRESHOLDS,
} from "./contract.js";
export type {
  MotionMeasurementCheckId,
  MotionMeasurementFacts,
  MotionMeasurementInput,
  MotionMeasurementResult,
  MotionMeasurementRun,
  WordAnchor,
} from "./contract.js";
export {
  checkM1,
  checkM10,
  checkM12,
  checkM2,
  checkM3,
  checkM4,
  checkM5,
  checkM6,
  checkM7,
  checkM9,
} from "./checks.js";
export type { MotionOutcome } from "./checks.js";
export {
  evaluateAndRegisterMotionMeasurement,
  evaluateMotionMeasurement,
  registerMotionMeasurement,
} from "./run.js";
