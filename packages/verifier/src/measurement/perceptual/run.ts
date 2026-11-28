// N06-03-motion-qa-measurement-layer — Perceptual layer orchestration.
//
// Shapes the P1/P2/P3/P5/P10 outcomes into N06-01 registry entries
// (`layer-tag=perceptual`, `measurement=program`, `gate=advisory`) and registers
// them through the fail-closed N06-01 registry API. All entries are advisory by
// construction; no aggregate block decision is computed (AI-15).

import type { CheckRegistry, CheckRegistryEntry } from "../../registry/index.js";
import {
  PERCEPTUAL_LAYER_TAG,
  PERCEPTUAL_MEASUREMENT_GATE,
  type PerceptualMeasurementCheckId,
  type PerceptualMeasurementInput,
  type PerceptualMeasurementResult,
  type PerceptualMeasurementRun,
} from "./contract.js";
import { checkP1, checkP10, checkP2, checkP3, checkP5, type PerceptualOutcome } from "./checks.js";

function toEntry(
  checkId: PerceptualMeasurementCheckId,
  outcomeValue: PerceptualOutcome,
  casRef: string,
): CheckRegistryEntry {
  return Object.freeze({
    id: checkId,
    "layer-tag": PERCEPTUAL_LAYER_TAG,
    measurement: "program",
    gate: PERCEPTUAL_MEASUREMENT_GATE,
    confidence: outcomeValue.confidence,
    "evidence-ref": Object.freeze({
      casRef,
      note: `${checkId} ${outcomeValue.diagnostic.code}: ${outcomeValue.diagnostic.message}`,
    }),
  });
}

function toResult(
  checkId: PerceptualMeasurementCheckId,
  outcomeValue: PerceptualOutcome,
  casRef: string,
): PerceptualMeasurementResult {
  const entry = toEntry(checkId, outcomeValue, casRef);
  const core = {
    checkId,
    entry,
    confidence: outcomeValue.confidence,
    frameRefs: outcomeValue.frameRefs,
    numericEvidence: outcomeValue.numericEvidence,
    diagnostic: outcomeValue.diagnostic,
  };
  return outcomeValue.referenceEligible === undefined
    ? core
    : { ...core, referenceEligible: outcomeValue.referenceEligible };
}

/**
 * Evaluate the Perceptual measurement layer (P1/P2/P3/P5/P10). Pure/deterministic.
 *
 * P1/P2/P3 refuse a non-`reference_eligible` input with `confidence=n/a`
 * (ARCHITECTURE.md §7-7). Every returned entry is `gate=advisory`.
 */
export function evaluatePerceptualMeasurement(
  input: PerceptualMeasurementInput,
): PerceptualMeasurementRun {
  const casRef = input.renderedArtifactRef.casRef;
  const facts = input.facts;
  const thresholds = input.thresholds;
  const outcomes: readonly {
    readonly checkId: PerceptualMeasurementCheckId;
    readonly outcome: PerceptualOutcome;
  }[] = [
    { checkId: "P1", outcome: checkP1(facts) },
    { checkId: "P2", outcome: checkP2(facts, thresholds) },
    { checkId: "P3", outcome: checkP3(facts, thresholds) },
    { checkId: "P5", outcome: checkP5(facts, thresholds) },
    { checkId: "P10", outcome: checkP10(facts, thresholds) },
  ];

  const results = outcomes.map(({ checkId, outcome }) => toResult(checkId, outcome, casRef));

  return {
    results: Object.freeze(results),
    entries: Object.freeze(results.map((result) => result.entry)),
  };
}

/** Register a Perceptual measurement run's entries through the N06-01 registry API. */
export function registerPerceptualMeasurement(
  registry: CheckRegistry,
  run: PerceptualMeasurementRun,
): ReturnType<CheckRegistry["register"]> {
  return registry.register(run.entries);
}

/** Evaluate and register the Perceptual measurement layer in one call. */
export function evaluateAndRegisterPerceptualMeasurement(
  input: PerceptualMeasurementInput,
  registry: CheckRegistry,
): {
  readonly run: PerceptualMeasurementRun;
  readonly registration: ReturnType<CheckRegistry["register"]>;
} {
  const run = evaluatePerceptualMeasurement(input);
  return { run, registration: registerPerceptualMeasurement(registry, run) };
}
