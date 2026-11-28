// @motion/verifier/gates/motion-safety — N06-02 Motion-safety gate (M8/M11).
//
// The two Motion checks AI-15 keeps fail-closed: M11 photosensitivity (safety
// red line, no exemption) and M8 A/V sync (deterministic tolerance, weak-
// correlation downgrade). M1-M7/M9/M10/M12 are N06-03's advisory layer.
export { MOTION_SAFETY_CHECK_IDS } from "./contract.js";
export type {
  AvSyncFacts,
  FlashEvent,
  MotionSafetyCheckId,
  MotionSafetyFacts,
  MotionSafetyGateResult,
  MotionSafetyGateRun,
  MotionSafetyInput,
  PhotosensitivityFacts,
} from "./contract.js";
export { checkM11 } from "./m11-photosensitivity.js";
export { checkM8, m8ToleranceMs } from "./m8-av-sync.js";
export {
  evaluateAndRegisterMotionSafety,
  evaluateMotionSafety,
  registerMotionSafetyGateRun,
} from "./gate.js";
