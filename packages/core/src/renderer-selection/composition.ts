// FP09-single-remotion-host — the redefined AI-09 deterministic selection
// (ACR-FACTORY-C-HOST-001 §6 item 2; node document §6 semantics 2).
//
// Before FP09, AI-09 selected a *renderer* among the closed CORE set. With one
// composition host there is nothing to choose there: what is actually chosen is
// a COMPONENT, a PRODUCER (e.g. Manim / an external model) or a CAPABILITY PACK
// registered inside the host. This module redefines the selection as a pure,
// deterministic function of a structured requirement, records the result via the
// same provenance edge shape, and derives the AI-11 cache key with the host
// version plus the component/producer/pack version in place of the renderer
// id/version (the key shape is unchanged).
import { computeDerivedCacheKey } from "@motion/project-store";

import {
  COMPOSITION_TARGET_KINDS,
  CORE_HOST_ID,
  type CompositionDerivedInputs,
  type CompositionPlan,
  type CompositionRequirement,
  type CompositionSelection,
  type CompositionSelectionDiagnostic,
  type CompositionSelectionOptions,
  type CompositionSelectionProvenance,
  type CompositionTarget,
  type CompositionTargetKind,
  type CompositionTargetOverride,
} from "./contract.js";

/** The flat-token pattern a target id/version must match. */
const FLAT_TOKEN = /^[a-z0-9][a-z0-9._:-]{0,199}$/i;

function isCompositionTargetKind(value: unknown): value is CompositionTargetKind {
  return typeof value === "string" && (COMPOSITION_TARGET_KINDS as readonly string[]).includes(value);
}

function isValidTarget(target: CompositionTarget): boolean {
  return (
    isCompositionTargetKind(target.kind) &&
    FLAT_TOKEN.test(target.id) &&
    FLAT_TOKEN.test(target.version)
  );
}

function target(kind: CompositionTargetKind, id: string, version = "1"): CompositionTarget {
  return { kind, id, version };
}

function matchedPlan(target_: CompositionTarget, overrideApplied: boolean): CompositionPlan {
  return { matched: true, target: target_, overrideApplied, diagnostics: [] };
}

function noMatchPlan(diagnostics: readonly CompositionSelectionDiagnostic[]): CompositionPlan {
  return { matched: false, target: null, overrideApplied: false, diagnostics };
}

/**
 * Resolve the deterministic composition target from a structured requirement,
 * honouring an optional Capability/Recipe override.
 *
 * Priority (deterministic, no scoring):
 *   1. A valid override wins over the rule table; an invalid one is refused.
 *   2. An explicit `producer` hint selects that producer.
 *   3. An explicit `capabilityPack` hint selects that pack.
 *   4. `requiresReactComponent` or the `component` asset form selects the
 *      React component.
 *   5. The `vector` / `procedural-2d` asset forms select the Canvas component.
 *   6. Otherwise an explicit no-match diagnostic (never a silent default).
 */
export function resolveCompositionPlan(
  requirement: CompositionRequirement,
  override?: CompositionTargetOverride,
): CompositionPlan {
  if (override !== undefined) {
    if (isValidTarget(override.target)) {
      return matchedPlan(override.target, true);
    }
    return noMatchPlan([
      {
        severity: "error",
        code: "COMPOSITION_SELECTION_INVALID_OVERRIDE",
        message:
          `The composition target override ${JSON.stringify(override.target)} is not a valid ` +
          `target (kind must be one of ${JSON.stringify(COMPOSITION_TARGET_KINDS)}; id/version ` +
          "must be flat tokens).",
      },
    ]);
  }

  if (typeof requirement.producer === "string" && FLAT_TOKEN.test(requirement.producer)) {
    return matchedPlan(target("producer", requirement.producer), false);
  }
  if (typeof requirement.capabilityPack === "string" && FLAT_TOKEN.test(requirement.capabilityPack)) {
    return matchedPlan(target("capability-pack", requirement.capabilityPack), false);
  }
  if (requirement.requiresReactComponent === true || requirement.assetForm === "component") {
    return matchedPlan(target("component", "react-component"), false);
  }
  if (requirement.assetForm === "vector" || requirement.assetForm === "procedural-2d") {
    return matchedPlan(target("component", "canvas-component"), false);
  }

  return noMatchPlan([
    {
      severity: "error",
      code: "COMPOSITION_SELECTION_NO_MATCH",
      message:
        `No rule maps requirement ${JSON.stringify(requirement)} to a composition target; ` +
        `the recognised forms are "component", "vector" and "procedural-2d" ` +
        "(producers/packs are selected by their explicit hint).",
    },
  ]);
}

/**
 * Build the AI-11 derived cache key for a component/producer/pack render.
 *
 * Shape is unchanged (rendered inputs + id/version + toolchain + params + seed);
 * the two identity slots now carry the HOST version and the TARGET version
 * (ACR-FACTORY-C-HOST-001 §6 item 2): the `rendererId` slot becomes
 * `host:<id>@<version>` and the `rendererVersion` slot becomes
 * `<kind>:<id>@<version>`, so a host upgrade or a target change re-keys the render.
 */
export function computeCompositionCacheKey(input: {
  readonly hostId: string;
  readonly hostVersion: string;
  readonly target: CompositionTarget;
  readonly derivedInputs: CompositionDerivedInputs;
}): string {
  const { derivedInputs } = input;
  return computeDerivedCacheKey({
    renderedInputs: derivedInputs.renderedInputs,
    rendererId: `host:${input.hostId}@${input.hostVersion}`,
    rendererVersion: `${input.target.kind}:${input.target.id}@${input.target.version}`,
    toolchainVersion: derivedInputs.toolchainVersion,
    params: derivedInputs.params,
    seed: derivedInputs.seed,
  });
}

/**
 * Deterministically select the composition target for a structured requirement.
 *
 * Pure and deterministic: same requirement + override + host identity, same
 * result and same derived cache key.
 */
export function selectCompositionTarget(
  requirement: CompositionRequirement,
  options: CompositionSelectionOptions = {},
): CompositionSelection {
  const hostId = options.hostId ?? CORE_HOST_ID;
  const hostVersion = options.hostVersion ?? "unknown";
  const plan = resolveCompositionPlan(requirement, options.override);
  if (!plan.matched || plan.target === null) {
    return {
      matched: false,
      target: null,
      hostId,
      hostVersion,
      selectionProvenance: null,
      derivedCacheKey: null,
      diagnostics: plan.diagnostics,
    };
  }
  const selected = plan.target;
  const selectionProvenance: CompositionSelectionProvenance = {
    hostId,
    hostVersion,
    targetKind: selected.kind,
    targetId: selected.id,
    targetVersion: selected.version,
    capabilityOverrideApplied: plan.overrideApplied,
  };
  const derivedCacheKey =
    options.derivedInputs !== undefined
      ? computeCompositionCacheKey({
          hostId,
          hostVersion,
          target: selected,
          derivedInputs: options.derivedInputs,
        })
      : null;
  return {
    matched: true,
    target: selected,
    hostId,
    hostVersion,
    selectionProvenance,
    derivedCacheKey,
    diagnostics: plan.diagnostics,
  };
}
