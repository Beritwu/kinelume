// @motion/core/review — FP17 independent review channel (Core-internal).
//
// Not a model-visible tool: the frozen 9-tool surface is unchanged. The channel
// consumes the `@motion/verifier` Review Bundle + VisualFinding contracts, the
// N07 Repair module and the FP14 evidence store, and routes a finding to an
// evidence-only advisory registry entry and a bounded RepairProposal.
export {
  REVIEW_PROMPT,
} from "./contract.js";
export type {
  AuthoringContextRef,
  ReviewChannel,
  ReviewChannelConfig,
  ReviewContext,
  ReviewImageMaterializeRequest,
  ReviewImageMaterializer,
  ReviewImagePayload,
  ReviewModelPort,
  ReviewModelRawOutput,
  ReviewModelRequest,
  SubmitVisualFindingOptions,
  SubmitVisualFindingResult,
} from "./contract.js";
export {
  assertIndependentReviewContext,
  createAuthoringContext,
  createReviewContext,
} from "./context.js";
export { ReviewChannelError } from "./errors.js";
export type { ReviewChannelErrorCode } from "./errors.js";
export { createReviewChannel } from "./channel.js";
export { createEvidenceImageMaterializer, detectReviewImageMime } from "./materializer.js";
