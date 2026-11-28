// @motion/verifier/review — FP17 independent review-channel contracts.
//
// Pure Review Bundle + VisualFinding contracts and their validators (node §6
// items 1-2). No I/O, no model call: the routing to a registry advisory entry,
// the RepairProposal and the model call live in the Core review channel
// (`@motion/core` `review`), which consumes these frozen shapes.
export {
  CHECK_SOURCES,
  EVIDENCE_ONLY_MEASUREMENTS,
  REVIEW_BUNDLE_FIELDS,
  REVIEW_CAS_REF_PATTERN,
  REVIEW_RULE_VERSION,
  VISUAL_FINDING_ADVICE_FIELDS,
  VISUAL_FINDING_FIELDS,
  isEvidenceOnlyMeasurement,
} from "./contract.js";
export type {
  CheckSource,
  ReviewBaselineRevision,
  ReviewBundle,
  ReviewBundleValidationResult,
  ReviewContractIssue,
  VisualFinding,
  VisualFindingAdvice,
  VisualFindingValidationResult,
} from "./contract.js";
export { validateReviewBundle, validateVisualFinding } from "./validation.js";
