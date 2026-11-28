// N06-02-deterministic-delivery-qa-gate — Motion-safety gate orchestration.
//
// Shapes M8/M11 outcomes into N06-01 registry entries (`layer-tag=motion`,
// `measurement=program`, `gate=fail-closed`) and computes the aggregate block
// decision. Both checks are fail-closed, so a failed one always blocks.

import type { CheckRegistry, CheckRegistryEntry } from "../../registry/index.js";
import type {
  CheckOutcome,
  MotionSafetyCheckId,
  MotionSafetyFacts,
  MotionSafetyGateResult,
  MotionSafetyGateRun,
} from "./contract.js";
import { checkM11 } from "./m11-photosensitivity.js";
import { checkM8 } from "./m8-av-sync.js";
import type { FrameRate } from "../delivery-container/contract.js";

/** The AI-14 `layer-tag` both motion-safety checks carry. */
const MOTION_LAYER_TAG = "motion" as const;

function toEntry(
  checkId: MotionSafetyCheckId,
  outcomeValue: CheckOutcome,
  casRef: string,
): CheckRegistryEntry {
  return Object.freeze({
    id: checkId,
    "layer-tag": MOTION_LAYER_TAG,
    measurement: "program",
    gate: outcomeValue.gate,
    confidence: outcomeValue.confidence,
    "evidence-ref": Object.freeze({
      casRef,
      note: `${checkId} ${outcomeValue.diagnostic.code}: ${outcomeValue.diagnostic.message}`,
    }),
  });
}

/** Evaluate the Motion-safety gate (M8/M11) from measured facts. Pure. */
export function evaluateMotionSafety(input: {
  readonly renderedArtifactRef: { readonly casRef: string };
  readonly frameRate: FrameRate;
  readonly facts: MotionSafetyFacts;
}): MotionSafetyGateRun {
  const casRef = input.renderedArtifactRef.casRef;
  const outcomes: readonly {
    readonly checkId: MotionSafetyCheckId;
    readonly outcome: CheckOutcome;
  }[] = [
    { checkId: "M8", outcome: checkM8(input.facts, input.frameRate) },
    { checkId: "M11", outcome: checkM11(input.facts.photosensitivity) },
  ];

  const results: MotionSafetyGateResult[] = outcomes.map(({ checkId, outcome }) => {
    const entry = toEntry(checkId, outcome, casRef);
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

/** Register a Motion-safety run's entries through the N06-01 registry API. */
export function registerMotionSafetyGateRun(
  registry: CheckRegistry,
  run: MotionSafetyGateRun,
): ReturnType<CheckRegistry["register"]> {
  return registry.register(run.entries);
}

/** Evaluate and register Motion-safety in one call. */
export function evaluateAndRegisterMotionSafety(
  input: Parameters<typeof evaluateMotionSafety>[0],
  registry: CheckRegistry,
): {
  readonly run: MotionSafetyGateRun;
  readonly registration: ReturnType<CheckRegistry["register"]>;
} {
  const run = evaluateMotionSafety(input);
  return { run, registration: registerMotionSafetyGateRun(registry, run) };
}
