// N06-03-motion-qa-measurement-layer — Motion layer orchestration.
//
// Shapes the M1-M7/M9/M10/M12 outcomes into N06-01 registry entries
// (`layer-tag=motion`, `measurement=program`, `gate=advisory`) and registers
// them through the fail-closed N06-01 registry API. Every entry is advisory by
// construction; there is no aggregate block decision to compute (AI-15).

import type { CheckRegistry, CheckRegistryEntry } from "../../registry/index.js";
import {
  MOTION_LAYER_TAG,
  MOTION_MEASUREMENT_GATE,
  type MotionMeasurementCheckId,
  type MotionMeasurementInput,
  type MotionMeasurementResult,
  type MotionMeasurementRun,
} from "./contract.js";
import { type MotionOutcome } from "./checks.js";
import {
  checkM1,
  checkM10,
  checkM12,
  checkM2,
  checkM3,
  checkM4,
  checkM5,
  checkM6,
  checkM7,
  checkM9,
} from "./checks.js";

function toEntry(
  checkId: MotionMeasurementCheckId,
  outcomeValue: MotionOutcome,
  casRef: string,
): CheckRegistryEntry {
  return Object.freeze({
    id: checkId,
    "layer-tag": MOTION_LAYER_TAG,
    measurement: "program",
    gate: MOTION_MEASUREMENT_GATE,
    confidence: outcomeValue.confidence,
    "evidence-ref": Object.freeze({
      casRef,
      note: `${checkId} ${outcomeValue.diagnostic.code}: ${outcomeValue.diagnostic.message}`,
    }),
  });
}

function toResult(
  checkId: MotionMeasurementCheckId,
  outcomeValue: MotionOutcome,
  casRef: string,
): MotionMeasurementResult {
  const entry = toEntry(checkId, outcomeValue, casRef);
  const base = {
    checkId,
    entry,
    confidence: outcomeValue.confidence,
    frameRefs: outcomeValue.frameRefs,
    numericEvidence: outcomeValue.numericEvidence,
    diagnostic: outcomeValue.diagnostic,
  };
  return outcomeValue.overlapHints === undefined
    ? base
    : { ...base, overlapHints: outcomeValue.overlapHints };
}

/**
 * Evaluate the Motion measurement layer (M1-M7/M9/M10/M12). Pure/deterministic.
 *
 * Every returned entry is `gate=advisory`; a `suspect`/`check` result is
 * recorded evidence, never a release blocker (node §11.1).
 */
export function evaluateMotionMeasurement(input: MotionMeasurementInput): MotionMeasurementRun {
  const casRef = input.renderedArtifactRef.casRef;
  const facts = input.facts;
  const outcomes: readonly {
    readonly checkId: MotionMeasurementCheckId;
    readonly outcome: MotionOutcome;
  }[] = [
    { checkId: "M1", outcome: checkM1(facts.motionSeries) },
    { checkId: "M2", outcome: checkM2(facts.motionSeries) },
    { checkId: "M3", outcome: checkM3(facts.motionSeries) },
    { checkId: "M4", outcome: checkM4(facts.motionSeries) },
    { checkId: "M5", outcome: checkM5(facts.motionSeries, facts.handoffs) },
    { checkId: "M6", outcome: checkM6(facts.motionSeries, facts.handoffs) },
    { checkId: "M7", outcome: checkM7(facts.motionSeries) },
    { checkId: "M9", outcome: checkM9(facts) },
    { checkId: "M10", outcome: checkM10(facts) },
    { checkId: "M12", outcome: checkM12(facts) },
  ];

  const results = outcomes.map(({ checkId, outcome }) => toResult(checkId, outcome, casRef));

  return {
    results: Object.freeze(results),
    entries: Object.freeze(results.map((result) => result.entry)),
  };
}

/** Register a Motion measurement run's entries through the N06-01 registry API. */
export function registerMotionMeasurement(
  registry: CheckRegistry,
  run: MotionMeasurementRun,
): ReturnType<CheckRegistry["register"]> {
  return registry.register(run.entries);
}

/** Evaluate and register the Motion measurement layer in one call. */
export function evaluateAndRegisterMotionMeasurement(
  input: MotionMeasurementInput,
  registry: CheckRegistry,
): {
  readonly run: MotionMeasurementRun;
  readonly registration: ReturnType<CheckRegistry["register"]>;
} {
  const run = evaluateMotionMeasurement(input);
  return { run, registration: registerMotionMeasurement(registry, run) };
}
