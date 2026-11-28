// N05-03 Deterministic Renderer Selection — selection, fallback and CAS key.
//
// Implements the preferred+fallback layer (node §6.4) and writes the *actually
// selected* renderer into the N02-04 derived cache key (node §6.5,
// ARCHITECTURE.md §7-4). It is a pure, deterministic orchestration: given the
// same requirement, the same adapters and the same probe outcomes, it produces
// the same result and the same derived cache key.
//
// `@motion/core` must not import a concrete renderer package
// (ARCHITECTURE.md §9), so the available adapters are injected by the caller and
// referenced only through the N05-01 `RendererAdapter` interface.

import { computeDerivedCacheKey } from "@motion/project-store";

import type { AdapterRenderParams, RendererAdapter } from "../renderer-adapter/index.js";
import {
  assertRendererAdapterConformance,
  checkRendererAdapterConformance,
} from "../renderer-adapter/index.js";
import {
  type CoreRendererId,
  type RendererPlan,
  type RendererProbe,
  type RendererProbeResult,
  type RendererRequirement,
  type RendererSelection,
  type RendererSelectionDiagnostic,
  type RendererSelectionOptions,
  type RendererSelectionProvenance,
} from "./contract.js";
import { resolveRendererPlan } from "./rules.js";

function indexAdapters(adapters: readonly RendererAdapter[]): Map<string, RendererAdapter> {
  const byId = new Map<string, RendererAdapter>();
  for (const adapter of adapters) {
    byId.set(adapter.rendererId, adapter);
  }
  return byId;
}

/**
 * Selection-layer trust gate (N05-01-FIX-01-R3; fixes F-NEW-02).
 *
 * `@motion/core` must not import a concrete renderer package, so adapters are
 * injected by the caller. At a JS/plugin boundary that injection is untyped:
 * a structurally-valid adapter that never crossed `resolveRendererAdapter`
 * carries no output-kind enforcement, so a wrong-variant output could leak.
 *
 * Selection is therefore fail-closed: a candidate is usable only when
 * {@link checkRendererAdapterConformance} reports `ok` (truthful capabilities
 * AND output-kind enforcement). Anything else is refused with an
 * `RENDERER_SELECTION_ADAPTER_UNAVAILABLE` diagnostic and can never be selected
 * or rendered. Reusing that code intentionally avoids extending the frozen
 * `RENDERER_SELECTION_DIAGNOSTIC_CODES` contract while still recording the
 * refusal explicitly in the selection diagnostics.
 *
 * Returns `null` when the adapter passes; otherwise the refusal diagnostic.
 */
function adapterTrustFailure(adapter: RendererAdapter): RendererSelectionDiagnostic | null {
  const result = checkRendererAdapterConformance(adapter);
  if (result.ok) {
    return null;
  }
  const reason =
    result.mismatches.length > 0
      ? result.mismatches.map((m) => m.message).join("; ")
      : "it was not produced by resolveRendererAdapter and carries no output-kind enforcement";
  return {
    severity: "error",
    code: "RENDERER_SELECTION_ADAPTER_UNAVAILABLE",
    message:
      `Renderer adapter ${JSON.stringify(adapter.rendererId)} failed the conformance ` +
      `trust gate: ${reason}. Obtain it through resolveRendererAdapter.`,
  };
}

function noMatchSelection(plan: RendererPlan): RendererSelection {
  return {
    matched: false,
    rendererId: null,
    rendererVersion: null,
    adapter: null,
    output: null,
    fallbackChain: plan.fallbackChain,
    fallbackOccurred: false,
    capabilityOverrideApplied: plan.overrideApplied,
    selectionProvenance: null,
    derivedCacheKey: null,
    diagnostics: plan.diagnostics,
  };
}

function buildSelection(args: {
  readonly plan: RendererPlan;
  readonly preferred: CoreRendererId;
  readonly selected: CoreRendererId;
  readonly adapter: RendererAdapter;
  readonly output: RendererSelection["output"];
  readonly fallbackOccurred: boolean;
  readonly fallbackReason: string | null;
  readonly diagnostics: readonly RendererSelectionDiagnostic[];
  readonly options: RendererSelectionOptions;
}): RendererSelection {
  const { plan, selected, adapter, output, fallbackOccurred, fallbackReason, options } = args;

  // Hard, non-bypassable invariant (N05-01-FIX-01-R3; F-NEW-02): a matched
  // selection may only ever expose an adapter that passed the conformance trust
  // gate. `selectRenderer` refuses candidates up front, so this assertion is the
  // last line of defence for any future caller of this builder.
  assertRendererAdapterConformance(adapter);

  // ARCHITECTURE.md §7-4: the derived cache key uses the renderer that ACTUALLY
  // executed (the adapter's own id/version), never the preferred candidate.
  const derivedCacheKey =
    options.derivedInputs !== undefined
      ? computeDerivedCacheKey({
          renderedInputs: options.derivedInputs.renderedInputs,
          rendererId: adapter.rendererId,
          rendererVersion: adapter.rendererVersion,
          toolchainVersion: options.derivedInputs.toolchainVersion,
          params: options.derivedInputs.params,
          seed: options.derivedInputs.seed,
        })
      : null;

  const selectionProvenance: RendererSelectionProvenance = {
    preferredRendererId: args.preferred,
    selectedRendererId: selected,
    selectedRendererVersion: adapter.rendererVersion,
    fallbackOccurred,
    fallbackReason,
    capabilityOverrideApplied: plan.overrideApplied,
    fallbackChain: plan.fallbackChain,
    toolchainVersion: options.derivedInputs?.toolchainVersion ?? null,
  };

  return {
    matched: true,
    rendererId: selected,
    rendererVersion: adapter.rendererVersion,
    adapter,
    output,
    fallbackChain: plan.fallbackChain,
    fallbackOccurred,
    capabilityOverrideApplied: plan.overrideApplied,
    selectionProvenance,
    derivedCacheKey,
    diagnostics: args.diagnostics,
  };
}

/**
 * The default probe (node §6.4): render one still frame through the candidate
 * adapter and treat any N04-04 `error` diagnostic as a failure.
 *
 * The adapter's native render error is thus the fallback signal, exactly as the
 * node requires. A thrown render call is also a failure.
 */
export function createStillRenderProbe(
  frame: number,
  params: AdapterRenderParams,
): RendererProbe {
  return async (adapter: RendererAdapter): Promise<RendererProbeResult> => {
    try {
      const output = await adapter.renderStill(frame, params);
      const errorDiagnostics = output.diagnostics.filter((d) => d.severity === "error");
      const firstError = errorDiagnostics[0];
      return {
        ok: errorDiagnostics.length === 0,
        output,
        diagnostics: output.diagnostics,
        reason: firstError === undefined ? null : `render_error:${firstError.code}`,
      };
    } catch (error) {
      return {
        ok: false,
        output: null,
        diagnostics: [],
        reason: `render_threw:${error instanceof Error ? error.message : String(error)}`,
      };
    }
  };
}

/**
 * Deterministically select a v1 CORE renderer for a structured requirement.
 *
 * Without a `probe`, this is pure selection: it resolves the preferred renderer
 * and returns its adapter. With a `probe`, it executes the preferred+fallback
 * chain, returning the first candidate whose probe succeeds and recording the
 * actual renderer and the fallback reason.
 *
 * The returned `derivedCacheKey` (when `derivedInputs` is supplied) is computed
 * over the ACTUAL renderer, so a fallback downgrade cannot collide in the cache
 * (ARCHITECTURE.md §7-4).
 *
 * Selection is fail-closed against an untrusted adapter (F-NEW-02): every
 * candidate must pass the N05-01 conformance trust gate
 * ({@link checkRendererAdapterConformance} / {@link assertRendererAdapterConformance},
 * i.e. be a kind-enforced adapter produced by `resolveRendererAdapter`). An
 * adapter that does not is refused and never selected or rendered; when it is the
 * preferred candidate, the failure is recorded as the fallback reason.
 */
export async function selectRenderer(
  requirement: RendererRequirement,
  options: RendererSelectionOptions,
): Promise<RendererSelection> {
  const plan = resolveRendererPlan(requirement, options.capabilityOverride);
  if (!plan.matched || plan.preferredRendererId === null) {
    return noMatchSelection(plan);
  }
  const preferred = plan.preferredRendererId;
  const adaptersById = indexAdapters(options.adapters);

  if (options.probe === undefined) {
    const adapter = adaptersById.get(preferred) ?? null;
    if (adapter === null) {
      return {
        ...noMatchSelection(plan),
        diagnostics: [
          ...plan.diagnostics,
          {
            severity: "error",
            code: "RENDERER_SELECTION_ADAPTER_UNAVAILABLE",
            message: `No injected adapter implements renderer ${JSON.stringify(preferred)}.`,
          },
        ],
      };
    }
    const trustFailure = adapterTrustFailure(adapter);
    if (trustFailure !== null) {
      return {
        ...noMatchSelection(plan),
        diagnostics: [...plan.diagnostics, trustFailure],
      };
    }
    return buildSelection({
      plan,
      preferred,
      selected: preferred,
      adapter,
      output: null,
      fallbackOccurred: false,
      fallbackReason: null,
      diagnostics: plan.diagnostics,
      options,
    });
  }

  const probe = options.probe;
  const diagnostics: RendererSelectionDiagnostic[] = [...plan.diagnostics];
  let fallbackTriggerReason: string | null = null;

  for (const candidate of plan.fallbackChain) {
    const isPreferred = candidate === preferred;
    const adapter = adaptersById.get(candidate) ?? null;
    if (adapter === null) {
      if (isPreferred) {
        fallbackTriggerReason = `adapter_unavailable:${candidate}`;
      }
      diagnostics.push({
        severity: "warning",
        code: "RENDERER_SELECTION_ADAPTER_UNAVAILABLE",
        message: `No injected adapter implements candidate renderer ${JSON.stringify(candidate)}.`,
      });
      continue;
    }

    const trustFailure = adapterTrustFailure(adapter);
    if (trustFailure !== null) {
      if (isPreferred) {
        fallbackTriggerReason = `adapter_not_conformant:${candidate}`;
      }
      diagnostics.push(trustFailure);
      continue;
    }

    let probeResult: RendererProbeResult;
    try {
      probeResult = await probe(adapter);
    } catch (error) {
      probeResult = {
        ok: false,
        output: null,
        diagnostics: [],
        reason: `probe_threw:${error instanceof Error ? error.message : String(error)}`,
      };
    }

    if (probeResult.ok) {
      return buildSelection({
        plan,
        preferred,
        selected: candidate,
        adapter,
        output: probeResult.output,
        fallbackOccurred: !isPreferred,
        fallbackReason: isPreferred ? null : fallbackTriggerReason,
        diagnostics,
        options,
      });
    }

    if (isPreferred) {
      fallbackTriggerReason = probeResult.reason ?? `render_failed:${candidate}`;
    }
    diagnostics.push({
      severity: "warning",
      code: "RENDERER_SELECTION_CANDIDATE_FAILED",
      message:
        `Candidate renderer ${JSON.stringify(candidate)} failed: ` +
        `${probeResult.reason ?? "unknown reason"}.`,
    });
  }

  return {
    ...noMatchSelection(plan),
    diagnostics: [
      ...diagnostics,
      {
        severity: "error",
        code: "RENDERER_SELECTION_ALL_CANDIDATES_FAILED",
        message: `Every candidate in the fallback chain ${JSON.stringify(plan.fallbackChain)} failed.`,
      },
    ],
  };
}
