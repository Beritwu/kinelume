// N05-03 Deterministic Renderer Selection — the pure rule table (node §6.2).
//
// This is the "single deterministic rule table" frozen by
// docs/research/motion-mcp-arch-review/07-renderer-router-evaluation.md §5.1
// (main form) and ARCHITECTURE.md §2.2 AI-09. It is a STATELESS PURE FUNCTION
// of the structured requirement: same input, same output. There is deliberately
// no model call, no probability score, no confidence, and no learning component
// (node §8; ARCHITECTURE.md §8 "runtime intelligent router" is REJECTED).
//
// The output candidate value domain is hardcoded to the two implemented v1
// CORE renderers (node §6.6). No branch exists for any not-yet-built renderer.

import {
  CORE_RENDERER_IDS,
  isCoreRendererId,
  type AssetForm,
  type CapabilityRendererOverride,
  type CoreRendererId,
  type RendererPlan,
  type RendererRequirement,
  type RendererSelectionDiagnostic,
} from "./contract.js";

/**
 * The frozen Requirement -> Renderer rule rows.
 *
 * ACR-FACTORY-C-HOST-001 (FP09): Remotion is the single composition host, so
 * every recognised asset form resolves to it. Canvas is no longer a candidate.
 * `3d` still has no row so it yields an explicit no-match (never a silent
 * default); it is expressed as a capability pack / producer in the redefined
 * AI-09 selection (see ./composition.ts).
 */
const RULE_TABLE: readonly { readonly assetForm: AssetForm; readonly renderer: CoreRendererId }[] = [
  { assetForm: "procedural-2d", renderer: "remotion" },
  { assetForm: "vector", renderer: "remotion" },
  { assetForm: "component", renderer: "remotion" },
];

/**
 * The ordered preferred-first fallback chain for a renderer.
 *
 * With a single composition host the chain is always just the host itself;
 * there is no second renderer to fall back to (a Canvas fallback is REJECTED by
 * ACR-FACTORY-C-HOST-001 §6). Deterministic by construction.
 */
export function fallbackChainFor(preferred: CoreRendererId): readonly CoreRendererId[] {
  return [preferred, ...CORE_RENDERER_IDS.filter((id) => id !== preferred)];
}

function matchedPlan(
  preferred: CoreRendererId,
  overrideApplied: boolean,
): RendererPlan {
  return {
    matched: true,
    preferredRendererId: preferred,
    fallbackChain: fallbackChainFor(preferred),
    overrideApplied,
    diagnostics: [],
  };
}

function noMatchPlan(diagnostics: readonly RendererSelectionDiagnostic[]): RendererPlan {
  return {
    matched: false,
    preferredRendererId: null,
    fallbackChain: [],
    overrideApplied: false,
    diagnostics,
  };
}

/**
 * Resolve the preferred renderer and fallback chain from a structured
 * requirement, honouring an optional Capability override (node §6.2/§6.3).
 *
 * Priority (deterministic, no scoring):
 *   1. A valid Capability override wins over the rule table.
 *   2. `requiresReactComponent: true` selects the component backend.
 *   3. The `assetForm` rule row.
 *   4. Otherwise an explicit no-match diagnostic.
 *
 * An override whose value is outside the v1 CORE set is refused with an
 * explicit `RENDERER_SELECTION_INVALID_OVERRIDE` diagnostic (never silently
 * ignored, never coerced, and never a silent default).
 */
export function resolveRendererPlan(
  requirement: RendererRequirement,
  capabilityOverride?: CapabilityRendererOverride,
): RendererPlan {
  if (capabilityOverride !== undefined) {
    const declared = capabilityOverride.renderer;
    if (isCoreRendererId(declared)) {
      return matchedPlan(declared, true);
    }
    return noMatchPlan([
      {
        severity: "error",
        code: "RENDERER_SELECTION_INVALID_OVERRIDE",
        message:
          `The Capability renderer override ${JSON.stringify(declared)} is outside the ` +
          `v1 CORE set ${JSON.stringify(CORE_RENDERER_IDS)}; it cannot be selected.`,
      },
    ]);
  }

  if (requirement.requiresReactComponent === true) {
    return matchedPlan("remotion", false);
  }

  const rule = RULE_TABLE.find((entry) => entry.assetForm === requirement.assetForm);
  if (rule !== undefined) {
    return matchedPlan(rule.renderer, false);
  }

  return noMatchPlan([
    {
      severity: "error",
      code: "RENDERER_SELECTION_NO_MATCH",
      message:
        `No rule maps assetForm ${JSON.stringify(requirement.assetForm)} to a v1 CORE ` +
        `renderer ${JSON.stringify(CORE_RENDERER_IDS)}.`,
    },
  ]);
}
