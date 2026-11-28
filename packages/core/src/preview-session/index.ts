// N05-06 Preview Session Contract — public `@motion/core/preview-session` entry.
//
// Consumers:
//   - N08-03-ups-state-model consumes the session contract (the UPS "S"/Session layer).
//   - N06-verification implements the concrete `ReferenceEligibilityJudge` algorithm that the
//     session contract only declares the signature of.
//
// This module re-exports ONLY its own symbols; the frozen N05-01 adapter names
// (`PreviewMode`, `AdapterOutput`, ...) stay owned by `@motion/core/renderer-adapter` so there
// is exactly one declaration of each.
export {
  PREVIEW_ARTIFACT_ENTERS_FINAL_CHAIN,
  PREVIEW_SESSION_PRODUCES_PROJECT_REVISION,
  PREVIEW_SESSION_STATES,
  PreviewSessionError,
  RENDER_PATHS,
  activatePreviewSession,
  behaviorForRenderPath,
  consumePreviewArtifact,
  discardPreviewSession,
  endPreviewSession,
  evaluateReferenceEligibility,
  isPreviewModeValue,
  isPreviewSessionArtifact,
  isPreviewSessionConsumable,
  recordPreviewRender,
  seekPreviewSession,
  startPreviewSession,
  updatePreviewSessionParams,
} from "./contract.js";
export type {
  PreviewSession,
  PreviewSessionArtifact,
  PreviewSessionErrorCode,
  PreviewSessionState,
  ReferenceEligibilityJudge,
  RenderPath,
  RenderPathBehavior,
  StartPreviewSessionInput,
  isReferenceEligible,
} from "./contract.js";

// FP16-preview-delivery-separation: the PRODUCTION wiring of the preview session contract
// (node §6.1–§6.5, ACR-FACTORY-FP16-001 §6). The frozen contract above is unchanged; this
// module adds the non-deliverable class, the typed publish gate, the in-process session
// driver and the injected preview render port/outcome the facade routes `mode=preview` to.
export * from "./production.js";
