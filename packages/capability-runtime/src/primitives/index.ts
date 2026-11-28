// @motion/capability-runtime/primitives — public entry for the Primitive
// Registry (N03-02-primitive-registry).
//
// Downstream consumers: N03-03 (Pattern calls Primitive), N03-04 (resolution &
// validation), N05 (renderer execution consumes the interface contract), and
// N08 (MCP tool surface references family ids indirectly).

export type {
  PrimitiveParameter,
  PrimitiveParameterType,
  PrimitiveUnit,
  PrimitiveDefinition,
  PrimitiveRegistrationIssue,
  RegistrationResult,
  PrimitiveCallIssue,
  PrimitiveCallValidationResult,
} from "./contract.js";
export { PRIMITIVE_PARAMETER_TYPES, PRIMITIVE_UNITS } from "./contract.js";
export {
  buildPrimitiveManifest,
  getPrimitive,
  listPrimitiveIds,
  registerPrimitives,
  resetPrimitiveRegistry,
} from "./registry.js";
export { FRAME_UNIT_MINIMUM, validatePrimitiveCall } from "./validation.js";
export {
  BUILTIN_PRIMITIVES,
  registerBuiltinPrimitives,
} from "./builtin-primitives.js";
export {
  ASSERTION_ANCHOR_KINDS,
  CAPABILITY_ASSERTION_TEMPLATES,
  anchorSatisfied,
  assertionAnchorFor,
  assertionTemplateFor,
} from "./measurable-semantics.js";
export type {
  AssertionAnchorKind,
  AssertionComparator,
  CapabilityAssertionTemplate,
  FamilyAssertionAnchor,
} from "./measurable-semantics.js";
export {
  SECONDS_TO_FRAMES_EPSILON,
  resolveFrameRange,
  secondsToFrames,
  validateFrameRangeAgainstShot,
} from "./time-domain.js";
export type {
  FrameRangeInput,
  FrameRangeResult,
  ResolvedFrameRange,
} from "./time-domain.js";
