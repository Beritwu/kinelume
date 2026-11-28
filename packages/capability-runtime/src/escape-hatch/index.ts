// @motion/capability-runtime/escape-hatch — public entry for the Engine Escape
// Hatch Contract (N03-06-engine-escape-hatch-contract).
//
// Downstream consumers:
//   - N04/N05 renderer adapters implement against the registered, typed engine
//     verbs (this module does not execute anything itself).
//   - N08-05 escape-hatch visibility enforcement and N09-01 (I-1 audit) consume
//     `listEscapeHatches()` as the verifiable "default-invisible" evidence.
export type {
  EscapeHatchDefinition,
  EscapeHatchOperation,
  EscapeHatchRejection,
  EscapeHatchValidationIssue,
  EscapeHatchValidationResult,
  EscapeHatchVisibility,
  DeferredRendererId,
  RegistrationResult,
  V1RendererId,
} from "./contract.js";
export {
  BUILTIN_ESCAPE_HATCHES,
  DEFERRED_RENDERER_IDS,
  ESCAPE_HATCH_DOCUMENT_REF_PATTERN,
  ESCAPE_HATCH_OPERATIONS_BY_RENDERER,
  ESCAPE_HATCH_VISIBILITY,
  V1_RENDERER_IDS,
} from "./contract.js";
export { validateEscapeHatchDefinition } from "./validation.js";
export { listEscapeHatches, registerEscapeHatches } from "./registry.js";
