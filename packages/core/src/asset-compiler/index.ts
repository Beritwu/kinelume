// @motion/core/asset-compiler — M4-01 structured SVG/CSS asset compiler.
//
// Converts authored animated SVG/CSS into the closed-schema pure-data
// `vcg.vector.scene` socket and reports every unsupported feature as a
// structured `CompilerCapabilityGap` (never a silent `sin` substitute).
export { ASSET_LIFECYCLE_STAGES, CONVERSION_FIDELITY_CHECK_IDS } from "./contract.js";
export type {
  AssetLifecycleStage,
  CompileSvgOptions,
  CompileSvgResult,
  CompilerCapabilityGap,
  ConversionFidelityCheck,
  ConversionFidelityCheckId,
  ConversionFidelityReport,
} from "./contract.js";
export {
  buildConversionFidelityReport,
  emptyCompilerStats,
  sceneDurationFrames,
} from "./fidelity.js";
export type { CompilerStats } from "./fidelity.js";
export { compileSvgAsset } from "./svg-compiler.js";
export { auditCodeComponentSource } from "./code-component-gate.js";
export type {
  CodeComponentAuditResult,
  CodeComponentRule,
  CodeComponentViolation,
  SandboxedCodeComponentContext,
  SandboxedCodeComponentRng,
} from "./code-component-gate.js";
