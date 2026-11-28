// @motion/verifier/gates/delivery-container — N06-02 Delivery/Container QA gate.
//
// The fail-closed spec gate (D1-D13). See ./contract.ts for the scope discipline:
// only unambiguous spec violations fail-closed; D12/D13 are advisory.
export { DELIVERY_CHECK_IDS, GATE_ERROR_CLASSES, GATE_VERDICTS } from "./contract.js";
export type {
  AudioTrackSpec,
  CheckOutcome,
  DeliveryArtifactFacts,
  DeliveryCheckId,
  DeliveryExpectedSpec,
  DeliveryGateInput,
  DeliveryGateResult,
  DeliveryGateRun,
  FileIntegrityFacts,
  FrameRate,
  GateDiagnostic,
  GateErrorClass,
  GateVerdict,
  LoudnessTarget,
  TargetPlatformProfile,
  TimeSegment,
  TruePeakTarget,
  VideoStreamSpec,
} from "./contract.js";
export { evaluateDeliveryChecks } from "./checks.js";
export {
  evaluateAndRegisterDeliveryGate,
  evaluateDeliveryContainer,
  registerDeliveryGateRun,
} from "./gate.js";
