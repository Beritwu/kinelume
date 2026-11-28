// @motion/verifier/registry — public entry for the Check Registry (N06-01).
//
// The AI-14 check-registry schema, its runtime validator, and the fail-closed
// registry API. Writers N06-02..N06-05 register checks here; consumers
// N07/N08/N10 read them. Only raw `confidence` is exposed: `clean ≠ approval`.
export {
  CHECK_CONFIDENCES,
  CHECK_ENTRY_FIELDS,
  CHECK_EVIDENCE_REF_FIELDS,
  CHECK_GATES,
  CHECK_LAYER_TAGS,
  CHECK_MEASUREMENTS,
  CLEAN_CONFIDENCE_SEMANTICS,
} from "./contract.js";
export type {
  CheckConfidence,
  CheckEvidenceRef,
  CheckGate,
  CheckLayerTag,
  CheckMeasurement,
  CheckRegistrationResult,
  CheckRegistryEntry,
  CheckRegistryIssue,
  CheckRegistryQuery,
  CheckValidationResult,
} from "./contract.js";
export { CHECK_REGISTRY_ENTRY_SCHEMA } from "./schema.js";
export type { CheckRegistryEntrySchema } from "./schema.js";
export { CAS_REF_PATTERN, validateCheckRegistryEntry } from "./validation.js";
export { CheckRegistry, createCheckRegistry } from "./registry.js";
