// @motion/capability-runtime/patterns — public entry for the Pattern Registry +
// Composition (N03-03-pattern-registry-composition).
//
// This submodule is intentionally NOT re-exported from the package root
// aggregate: its `RegistrationResult`/`ValidationResult` aliases would collide
// with the identically named Primitive registry types at the root. Consumers
// import it explicitly via the `@motion/capability-runtime/patterns` subpath
// (mirroring how the engine escape hatch is subpath-only).
//
// Downstream consumers: N03-04 (resolution flow calls `validatePattern`),
// N03-05 (Recipe may reference a registered Pattern as a thin-wrap base), and
// N05/N08.

export type {
  PatternTiming,
  PatternStep,
  PatternDefinition,
  PatternRegistrationIssue,
  PatternRegistrationResult,
  PatternValidationIssue,
  PatternValidationResult,
  RegistrationResult,
  ValidationResult,
} from "./contract.js";
export {
  buildPatternManifest,
  getPattern,
  listPatternIds,
  registerPatterns,
  resetPatternRegistry,
  validatePattern,
} from "./registry.js";
export { validatePatternComposition } from "./validation.js";
export {
  BUILTIN_PATTERNS,
  registerBuiltinPatterns,
} from "./builtin-patterns.js";
