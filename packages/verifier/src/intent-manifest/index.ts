// @motion/verifier/intent-manifest — N06-04 Director intent whitelist gating.
//
// Consumes the N06-02/N06-03 advisory measurement results and annotates each with
// `whitelistHit`/`effectiveGate`, leaving the raw `CheckRegistryEntry` untouched
// (ARCHITECTURE.md §2.4 AI-15: advisory + intent whitelist; 13-verifier-evaluation
// §3.2 mitigation 1: a whitelisted flag does not fail, it is only accounted for).
// The fail-closed subset D1-D11/M8/M11 can never be exempted.
export {
  EFFECTIVE_GATES,
  EXEMPTIBLE_BY_CATEGORY,
  FAIL_CLOSED_CHECK_IDS,
  GATING_ERROR_CODES,
  KNOWN_ADVISORY_CHECK_IDS,
  STYLISTIC_TAG_EXEMPTIONS,
} from "./contract.js";
export type {
  AdvisoryGateCandidate,
  EffectiveGate,
  GatingDecision,
  GatingError,
  GatingErrorCode,
  IntentAcceptedCheck,
  IntentGatingInput,
  IntentGatingResult,
  IntentHandoff,
  IntentHold,
  IntentManifest,
  IntentManifestValidationResult,
  IntentTransition,
} from "./contract.js";
export { emptyIntentManifest, validateIntentManifest } from "./validate.js";
export { evaluateIntentGating } from "./match.js";
