// @motion/verifier/gates/caption-delivery �?FP25 caption delivery gate.
//
// The fail-closed `delivery.captions` check plus the advisory
// `delivery.captions.reading-time` check (ACR-FACTORY-FP25-001 §6 item 6). See
// ./contract.ts for the AI-14/AI-15 gate-strength discipline.
export {
  CAPTION_DELIVERY_CHECK_IDS,
  CAPTION_GATE_FORMATS,
  CAPTION_LAYER_TAG,
  CAPTION_READING_WORDS_PER_MINUTE,
} from "./contract.js";
export type {
  CaptionCheckOutcome,
  CaptionCueView,
  CaptionDeliveryCheckId,
  CaptionGateDiagnostic,
  CaptionGateFormat,
  CaptionGateInput,
  CaptionGateResult,
  CaptionGateRun,
  CaptionTrackView,
} from "./contract.js";
export {
  evaluateAndRegisterCaptionGate,
  evaluateCaptionDelivery,
  evaluateCaptionDeliveryCheck,
  evaluateCaptionReadingTimeCheck,
  frameToMilliseconds,
  registerCaptionGateRun,
} from "./checks.js";
