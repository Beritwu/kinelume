// N07-05-repair-test-harness — reusable "known Verifier failure" fixtures.
//
// Sources of truth:
//   - docs/construction/N07-repair/N07-05-repair-test-harness.md §6.2/§9/§10.
//   - N06-01-verifier-check-registry-schema (AI-14 check-registry entry fields).
//   - N07-02-repair-proposal-generation `VerifierCheckResult` (the N07 signal
//     shape consumed by N07-02..N07-04).
//
// §12 deviation (recorded in the Construction Record): the N06-06 sample set
// (`packages/verifier/test/n06-verifier-harness/samples.ts`) declares the
// EXPECTED Verifier classifications as `{ checkId, gate, confidence }` — it is a
// verifier-level assertion set, not an N07 `VerifierCheckResult`. The latter
// additionally requires the located `repair_target` that N07-02 §12 records as a
// deliberate deviation from the bare AI-14 entry. These fixtures therefore
// restate the N06-01 AI-14 fields and pair them with a located repair target so
// they can drive the real N07-01..N07-04 implementations end to end, without
// modifying N06.
//
// The fixtures are exported as plain constants (not inlined in a test file) so
// N10-03 can import and reuse them (node §9).

import type { VerifierCheckResult } from "../proposal-generation.js";

/** The single project every repair fixture targets (R5: shot-local). */
export const REPAIR_HARNESS_PROJECT_ID = "n07-05-project";

/** The single shot every repair fixture targets. */
export const REPAIR_HARNESS_SHOT_ID = "shot-1";

/** Opaque content-addressed renderer document ref (`sha256:<64 hex>`). */
export const REPAIR_HARNESS_DOC_REF = `sha256:${"b".repeat(64)}`;

function cas(fill: string): string {
  return `sha256:${fill.repeat(64)}`;
}

/** Evidence handle of {@link knownDeterministicFailureFixture} (exposed for asserts). */
export const KNOWN_DETERMINISTIC_FAILURE_CAS = cas("e");

/**
 * A Deterministic (Delivery/Container QA) fail-closed hit (N06-01 `D1`).
 * This drives the narrow automatic fast lane (N07-02 grading row 1; N07-03 §6.2).
 */
export const knownDeterministicFailureFixture: VerifierCheckResult = {
  id: "D1",
  "layer-tag": "delivery-container",
  measurement: "program",
  gate: "fail-closed",
  confidence: "suspect",
  "evidence-ref": { casRef: KNOWN_DETERMINISTIC_FAILURE_CAS, note: "resolution mismatch" },
  repair_target: {
    shot_id: REPAIR_HARNESS_SHOT_ID,
    param_path: "time.durationInFrames",
    observed_value: 90,
    corrected_value: 80,
    param_family: "time",
  },
};

/**
 * A Motion QA suspect (N06-03 `M1`). Metric-defined, judgement-subjective, so it
 * must stay a default proposal that requires explicit acceptance (N07-02 §6.3).
 */
export const knownMotionSuspectFixture: VerifierCheckResult = {
  id: "M1",
  "layer-tag": "motion",
  measurement: "program",
  gate: "advisory",
  confidence: "suspect",
  "evidence-ref": { casRef: cas("f"), note: "single-frame pop" },
  repair_target: {
    shot_id: REPAIR_HARNESS_SHOT_ID,
    param_path: "order",
    observed_value: 0,
    corrected_value: 1,
    param_family: "order",
  },
};

/**
 * A Perceptual QA suspect (N06-03 `P1`), sibling of the Motion suspect: also a
 * default proposal, never fast-lane eligible.
 */
export const knownPerceptualSuspectFixture: VerifierCheckResult = {
  id: "P1",
  "layer-tag": "perceptual",
  measurement: "vlm",
  gate: "advisory",
  confidence: "suspect",
  "evidence-ref": { casRef: cas("d"), note: "PSNR drop" },
  repair_target: {
    shot_id: REPAIR_HARNESS_SHOT_ID,
    param_path: "renderer.deterministic.seed",
    observed_value: 42,
    corrected_value: 43,
    param_family: "renderer",
  },
};

/**
 * A "never converges" Verifier re-check sequence for the loop-bound test (node
 * §6.4). Every entry still reports a hit (never `null`/`clean`) and targets a
 * DISTINCT `(shot_id, param_path)`, so the no-progress diff-overlap rule cannot
 * fire early; severity strictly decreases (`suspect` -> `check`), so the metric
 * rule cannot fire early either. Only the hard `max_iterations` bound can stop
 * the loop, which is exactly what end-to-end test 2 asserts.
 */
export const nonConvergingVerifierSequenceFixture: readonly VerifierCheckResult[] = [
  {
    id: "D2",
    "layer-tag": "delivery-container",
    measurement: "program",
    gate: "fail-closed",
    confidence: "check",
    "evidence-ref": { casRef: cas("1"), note: "second deterministic hit" },
    repair_target: {
      shot_id: REPAIR_HARNESS_SHOT_ID,
      param_path: "order",
      observed_value: 0,
      corrected_value: 1,
      param_family: "order",
    },
  },
  {
    id: "D3",
    "layer-tag": "delivery-container",
    measurement: "program",
    gate: "fail-closed",
    confidence: "check",
    "evidence-ref": { casRef: cas("2"), note: "third deterministic hit" },
    repair_target: {
      shot_id: REPAIR_HARNESS_SHOT_ID,
      param_path: "time.startFrame",
      observed_value: 0,
      corrected_value: 5,
      param_family: "time",
    },
  },
];
