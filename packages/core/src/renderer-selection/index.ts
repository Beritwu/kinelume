// N05-03 Deterministic Renderer Selection — public `@motion/core/renderer-selection` entry.
//
// Consumers:
//   - N05-05 (atomic export orchestration) reads the final selection for the
//     provenance receipt.
//   - N05-07 (rendering/export test harness) drives end-to-end selection+render.
//   - N08 (Gateway) may trigger selection indirectly; renderer names never cross
//     the model boundary (ARCHITECTURE.md §7-3).
//
// The rule table is a pure function; there is no model call, no probability
// score and no runtime intelligent router here (node §8, ARCHITECTURE.md §8).

export {
  ASSET_FORMS,
  COMPOSITION_SELECTION_DIAGNOSTIC_CODES,
  COMPOSITION_TARGET_KINDS,
  CORE_HOST_ID,
  CORE_RENDERER_IDS,
  LEGACY_RENDERER_IDS,
  RENDERER_SELECTION_DIAGNOSTIC_CODES,
  isCoreRendererId,
  isLegacyRendererId,
} from "./contract.js";
export type {
  AssetForm,
  CapabilityRendererOverride,
  CompositionDerivedInputs,
  CompositionPlan,
  CompositionRequirement,
  CompositionSelection,
  CompositionSelectionDiagnostic,
  CompositionSelectionDiagnosticCode,
  CompositionSelectionOptions,
  CompositionSelectionProvenance,
  CompositionTarget,
  CompositionTargetKind,
  CompositionTargetOverride,
  CoreRendererId,
  HistoricalRendererId,
  RendererDerivedInputs,
  RendererPlan,
  RendererProbe,
  RendererProbeResult,
  RendererRequirement,
  RendererSelection,
  RendererSelectionDiagnostic,
  RendererSelectionDiagnosticCode,
  RendererSelectionOptions,
  RendererSelectionProvenance,
} from "./contract.js";

export { fallbackChainFor, resolveRendererPlan } from "./rules.js";
export { createStillRenderProbe, selectRenderer } from "./select.js";
export {
  computeCompositionCacheKey,
  resolveCompositionPlan,
  selectCompositionTarget,
} from "./composition.js";
export {
  recordCompositionSelectionProvenance,
  recordRendererSelectionProvenance,
  toCompositionSelectionEdgeInput,
  toRendererSelectionEdgeInput,
} from "./provenance.js";
export type { RendererSelectionProvenanceEndpoints } from "./provenance.js";
