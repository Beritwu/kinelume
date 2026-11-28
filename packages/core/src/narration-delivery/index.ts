// @motion/core/narration-delivery — FP49 narration delivery public surface
// (ACR-FACTORY-FP49-001 §6 items 1–4).
//
// The closed `narration.speak` carrier, its write-time validator, the pure
// `deriveNarrationDelivery` and the host-only delivery port. Library/host code
// only: no MCP tool, no schema field, no migration (I-1/I-2/AI-04).
export {
  MAX_NARRATION_SEGMENTS_PER_SHOT,
  MAX_NARRATION_TEXT_CHARS_FOR_BURN_IN,
  NARRATION_BURN_IN_FONT_SIZE,
  NARRATION_CAPABILITY_ID,
  NARRATION_CAPABILITY_VERSION,
  NARRATION_DELIVERY_CAPABILITY_IDS,
  NARRATION_DELIVERY_ERROR_CODES,
  NarrationDeliveryError,
} from "./contract.js";
export type {
  DeriveNarrationDeliveryInput,
  DerivedNarrationDelivery,
  NarrationDeliveryContext,
  NarrationDeliveryErrorCode,
  NarrationDeliveryPort,
  NarrationScope,
  NarrationSegment,
  NarrationShotRef,
  NarrationSpeakParams,
  NarrationSynthesizedClip,
  ResolvedNarrationSegment,
} from "./contract.js";
export { deriveNarrationDelivery } from "./derive.js";
export {
  isNarrationCapabilityId,
  narrationSegmentsOf,
  validateNarrationCapabilityPatch,
  validateNarrationInvocation,
} from "./validate.js";
