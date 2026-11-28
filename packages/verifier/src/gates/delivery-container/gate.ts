// N06-02-deterministic-delivery-qa-gate — gate orchestration + registry write.
//
// Shapes the D1-D13 outcomes into N06-01 `CheckRegistryEntry` records and
// computes the aggregate block decision. Only fail-closed checks contribute to
// `blockedBy`/`verdict`; advisory checks (D12/D13 and D10/D11 without a profile)
// are recorded but never block (AI-15).
//
// Registration delegates to the N06-01 fail-closed `CheckRegistry.register`, so
// a partially-written check table cannot exist: if any entry is invalid the
// whole batch is rejected.

import type { CheckGate, CheckRegistry, CheckRegistryEntry } from "../../registry/index.js";
import type {
  CheckOutcome,
  DeliveryCheckId,
  DeliveryGateInput,
  DeliveryGateResult,
  DeliveryGateRun,
} from "./contract.js";
import { evaluateDeliveryChecks } from "./checks.js";

/** The AI-14 `layer-tag` all delivery checks carry (AI-14; `13` §9-4). */
const DELIVERY_LAYER_TAG = "delivery-container" as const;

function toEntry(
  checkId: DeliveryCheckId,
  gate: CheckGate,
  outcomeValue: CheckOutcome,
  casRef: string,
): CheckRegistryEntry {
  return Object.freeze({
    id: checkId,
    "layer-tag": DELIVERY_LAYER_TAG,
    measurement: "program",
    gate,
    confidence: outcomeValue.confidence,
    "evidence-ref": Object.freeze({
      casRef,
      note: `${checkId} ${outcomeValue.diagnostic.code}: ${outcomeValue.diagnostic.message}`,
    }),
  });
}

/**
 * Evaluate the deterministic Delivery/Container QA gate against measured facts.
 *
 * Pure: no registry is touched here; call {@link registerDeliveryGateRun} (or
 * {@link evaluateAndRegisterDeliveryGate}) to write the entries.
 */
export function evaluateDeliveryContainer(input: DeliveryGateInput): DeliveryGateRun {
  const casRef = input.renderedArtifactRef.casRef;
  const outcomes = evaluateDeliveryChecks(
    input.facts,
    input.expectedSpec,
    input.targetPlatformProfile,
  );

  const results: DeliveryGateResult[] = outcomes.map(({ checkId, outcome }) => {
    const entry = toEntry(checkId, outcome.gate, outcome, casRef);
    return outcome.errorClass === undefined
      ? {
          checkId,
          entry,
          verdict: outcome.verdict,
          confidence: outcome.confidence,
          diagnostic: outcome.diagnostic,
        }
      : {
          checkId,
          entry,
          verdict: outcome.verdict,
          confidence: outcome.confidence,
          errorClass: outcome.errorClass,
          diagnostic: outcome.diagnostic,
        };
  });

  const blockedBy = results
    .filter((result) => result.entry.gate === "fail-closed" && result.verdict === "fail")
    .map((result) => result.checkId);

  return {
    results: Object.freeze(results),
    entries: Object.freeze(results.map((result) => result.entry)),
    verdict: blockedBy.length > 0 ? "fail" : "pass",
    blockedBy: Object.freeze(blockedBy),
  };
}

/** Register a run's entries through the N06-01 fail-closed registry API. */
export function registerDeliveryGateRun(
  registry: CheckRegistry,
  run: DeliveryGateRun,
): ReturnType<CheckRegistry["register"]> {
  return registry.register(run.entries);
}

/** Evaluate and register in one call, returning both the run and the write result. */
export function evaluateAndRegisterDeliveryGate(
  input: DeliveryGateInput,
  registry: CheckRegistry,
): { readonly run: DeliveryGateRun; readonly registration: ReturnType<CheckRegistry["register"]> } {
  const run = evaluateDeliveryContainer(input);
  return { run, registration: registerDeliveryGateRun(registry, run) };
}
