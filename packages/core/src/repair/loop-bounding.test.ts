// N07-04-repair-loop-bounding — tests (node §10/§11).
//
// Covers the pure `shouldContinueLoop` decisions (max-iterations, diff overlap,
// metric-not-improved, normal) and the end-to-end `runBoundedRepairLoop`: hard
// `max_iterations` enforcement (no `executeRepair` past the bound), early stop on
// no progress without consuming an execution, convergence, invalid-policy refusal
// and the terminal report (`last_proposal`).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getLatestRevision,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  assertValidIterationPolicy,
  createProjectCommandApi,
  isRepairVerifierPassed,
  predictedDiffsOverlap,
  shouldContinueLoop,
  verifierMetricOf,
  RepairLoopBoundingError,
  runBoundedRepairLoop,
  type PredictedDiffEntry,
  type ProjectCommandApi,
  type RepairLoopPorts,
  type RepairLoopState,
  type RepairProposal,
  type RepairReverifyContext,
  type VerifierCheckResult,
} from "../index.js";

const PROJECT_ID = "proj-1";
const SHOT_ID = "shot-1";
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };
const DOC_REF = `sha256:${"b".repeat(64)}`;
const EVIDENCE = `sha256:${"e".repeat(64)}`;

let tempDir: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n07-04-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

/** A deterministic fast-lane-eligible Verifier signal (so execution needs no accept). */
function verifierResult(overrides: Partial<VerifierCheckResult> = {}): VerifierCheckResult {
  return {
    id: "D1",
    "layer-tag": "delivery-container",
    measurement: "program",
    gate: "fail-closed",
    confidence: "check",
    "evidence-ref": { casRef: EVIDENCE },
    repair_target: {
      shot_id: SHOT_ID,
      param_path: "time.durationInFrames",
      observed_value: 90,
      corrected_value: 80,
    },
    ...overrides,
  };
}

/** Creates a project with one shot and commits it. */
async function seedBase(): Promise<string> {
  await api.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 42 });
  await api.createShot({
    projectId: PROJECT_ID,
    id: SHOT_ID,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: DOC_REF } },
    acceptance: [{ specId: "deterministic" }],
  });
  const committed = await api.commitRevision({ projectId: PROJECT_ID });
  return committed.revisionId;
}

interface Harness {
  readonly ports: RepairLoopPorts;
  readonly commitCalls: () => number;
  readonly reverifyCalls: () => number;
  readonly contexts: () => readonly RepairReverifyContext[];
}

/**
 * Builds loop ports whose Verifier re-check walks a canned sequence (a `null`
 * means the re-check passed) and which count `executeRepair`'s publish step.
 */
function harness(sequence: ReadonlyArray<VerifierCheckResult | null>): Harness {
  let commitCalls = 0;
  let index = 0;
  const contexts: RepairReverifyContext[] = [];
  const commands: ProjectCommandApi = {
    ...api,
    commitRevisionIfHead: (input) => {
      commitCalls += 1;
      return api.commitRevisionIfHead(input);
    },
  };
  const reverify = (context: RepairReverifyContext): VerifierCheckResult | null => {
    contexts.push(context);
    const next = sequence[index];
    index += 1;
    return next ?? null;
  };
  return {
    ports: { connection, commands, reverify },
    commitCalls: () => commitCalls,
    reverifyCalls: () => index,
    contexts: () => contexts,
  };
}

function diff(overrides: Partial<PredictedDiffEntry> = {}): PredictedDiffEntry {
  return {
    shot_id: SHOT_ID,
    param_path: "time.durationInFrames",
    old_value: 90,
    new_value: 80,
    ...overrides,
  };
}

function state(overrides: Partial<RepairLoopState> = {}): RepairLoopState {
  return {
    iteration_count: 0,
    max_iterations: 2,
    previous_diffs: [],
    previous_verifier_metrics: [],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// shouldContinueLoop (node §10 / §11).
// ---------------------------------------------------------------------------

describe("N07-04 §10 shouldContinueLoop", () => {
  it("stops with max-iterations-reached when the bound is hit", () => {
    const decision = shouldContinueLoop(
      state({
        iteration_count: 2,
        max_iterations: 2,
        previous_diffs: [[diff()], [diff({ param_path: "order" })]],
      }),
    );
    expect(decision).toEqual({ continue: false, reason: "max-iterations-reached" });
  });

  it("stops with no-progress-diff-overlap when the last two rounds overlap", () => {
    const decision = shouldContinueLoop(
      state({
        iteration_count: 1,
        max_iterations: 2,
        previous_diffs: [
          [diff({ shot_id: SHOT_ID, param_path: "time.durationInFrames" })],
          [diff({ shot_id: SHOT_ID, param_path: "time.durationInFrames", new_value: 70 })],
        ],
      }),
    );
    expect(decision).toEqual({ continue: false, reason: "no-progress-diff-overlap" });
  });

  it("stops with no-progress-metric-unimproved when the metric did not improve", () => {
    const decision = shouldContinueLoop(
      state({
        iteration_count: 1,
        max_iterations: 2,
        previous_diffs: [[diff()], [diff({ param_path: "order" })]],
        previous_verifier_metrics: [{ severity: 2 }, { severity: 2 }],
      }),
    );
    expect(decision).toEqual({ continue: false, reason: "no-progress-metric-unimproved" });
  });

  it("continues on a non-overlapping, improving, under-bound round", () => {
    const decision = shouldContinueLoop(
      state({
        iteration_count: 1,
        max_iterations: 2,
        previous_diffs: [[diff()], [diff({ param_path: "order" })]],
        previous_verifier_metrics: [{ severity: 2 }, { severity: 1 }],
      }),
    );
    expect(decision).toEqual({ continue: true });
  });

  it("prefers the max-iterations bound over a concurrent overlap", () => {
    const decision = shouldContinueLoop(
      state({
        iteration_count: 2,
        max_iterations: 2,
        previous_diffs: [[diff()], [diff()]],
      }),
    );
    expect(decision.reason).toBe("max-iterations-reached");
  });
});

describe("N07-04 §6.3 no-progress helpers", () => {
  it("detects overlap by (shot_id, param_path) key-set intersection", () => {
    expect(predictedDiffsOverlap([diff()], [diff({ param_path: "order" })])).toBe(false);
    expect(predictedDiffsOverlap([diff()], [diff({ new_value: 1 })])).toBe(true);
    expect(predictedDiffsOverlap([diff({ shot_id: "other" })], [diff({ shot_id: SHOT_ID })])).toBe(
      false,
    );
  });

  it("maps N06 confidence to a fixed, lower-is-better severity (AI-20)", () => {
    expect(verifierMetricOf(verifierResult({ confidence: "clean" })).severity).toBe(0);
    expect(verifierMetricOf(verifierResult({ confidence: "check" })).severity).toBe(1);
    expect(verifierMetricOf(verifierResult({ confidence: "suspect" })).severity).toBe(2);
    expect(verifierMetricOf(verifierResult({ confidence: "n/a" })).severity).toBe(3);
  });

  it("treats null and clean re-checks as passed", () => {
    expect(isRepairVerifierPassed(null)).toBe(true);
    expect(isRepairVerifierPassed(verifierResult({ confidence: "clean" }))).toBe(true);
    expect(isRepairVerifierPassed(verifierResult({ confidence: "check" }))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// runBoundedRepairLoop (node §10 / §11).
// ---------------------------------------------------------------------------

describe("N07-04 §11 AC3 — normal convergence", () => {
  it("terminates normally once the re-check passes (1 round)", async () => {
    await seedBase();
    const h = harness([null]);
    const result = await runBoundedRepairLoop(
      verifierResult({ confidence: "suspect" }),
      { max_iterations: 2, no_progress_detection: true },
      { projectId: PROJECT_ID, ports: h.ports },
    );

    expect(result.terminated).toBe(false);
    expect(result.termination_reason).toBeUndefined();
    expect(result.iterations_executed).toBe(1);
    expect(result.last_proposal).toBeDefined();
    expect(h.commitCalls()).toBe(1);
    expect(h.reverifyCalls()).toBe(1);
  });

  it("converges after two rounds and never exceeds max_iterations", async () => {
    await seedBase();
    const h = harness([
      verifierResult({
        confidence: "check",
        repair_target: {
          shot_id: SHOT_ID,
          param_path: "order",
          observed_value: 0,
          corrected_value: 1,
        },
      }),
      null,
    ]);
    const result = await runBoundedRepairLoop(
      verifierResult({ confidence: "suspect" }),
      { max_iterations: 2, no_progress_detection: true },
      { projectId: PROJECT_ID, ports: h.ports },
    );

    expect(result.terminated).toBe(false);
    expect(result.iterations_executed).toBe(2);
    expect(result.iterations_executed).toBeLessThanOrEqual(2);
    expect(h.commitCalls()).toBe(2);
  });
});

describe("N07-04 §11 AC1 / §10 — hard max_iterations bound", () => {
  it("terminates at exactly max_iterations and never executes the bound+1 round", async () => {
    await seedBase();
    const h = harness([
      verifierResult({
        confidence: "check",
        repair_target: {
          shot_id: SHOT_ID,
          param_path: "order",
          observed_value: 0,
          corrected_value: 1,
        },
      }),
      verifierResult({
        confidence: "check",
        repair_target: {
          shot_id: SHOT_ID,
          param_path: "time.startFrame",
          observed_value: 0,
          corrected_value: 5,
        },
      }),
    ]);
    const result = await runBoundedRepairLoop(
      verifierResult({ confidence: "suspect" }),
      { max_iterations: 2, no_progress_detection: true },
      { projectId: PROJECT_ID, ports: h.ports },
    );

    expect(result.terminated).toBe(true);
    expect(result.termination_reason).toBe("max-iterations-reached");
    expect(result.iterations_executed).toBe(2);
    expect(h.commitCalls()).toBe(2); // executeRepair ran exactly max_iterations times
    expect(h.reverifyCalls()).toBe(2);
    // AC5: a non-empty terminal proposal is reported for human/model review.
    expect(result.last_proposal).toBeDefined();
    expect((result.last_proposal as RepairProposal).predicted_diff.length).toBeGreaterThan(0);
  });
});

describe("N07-04 §11 AC2 — no-progress early termination", () => {
  it("stops on diff overlap without executing the overlapping round", async () => {
    await seedBase();
    const h = harness([
      verifierResult({
        confidence: "check",
        repair_target: {
          shot_id: SHOT_ID,
          param_path: "time.durationInFrames",
          observed_value: 80,
          corrected_value: 70,
        },
      }),
    ]);
    const result = await runBoundedRepairLoop(
      verifierResult({ confidence: "check" }),
      { max_iterations: 2, no_progress_detection: true },
      { projectId: PROJECT_ID, ports: h.ports },
    );

    expect(result.terminated).toBe(true);
    expect(result.termination_reason).toBe("no-progress-diff-overlap");
    expect(result.iterations_executed).toBe(1);
    expect(h.commitCalls()).toBe(1); // the overlapping round never executed
  });

  it("stops on a non-improving metric without executing the next round", async () => {
    await seedBase();
    const h = harness([
      verifierResult({
        confidence: "suspect",
        repair_target: {
          shot_id: SHOT_ID,
          param_path: "order",
          observed_value: 0,
          corrected_value: 1,
        },
      }),
    ]);
    const result = await runBoundedRepairLoop(
      verifierResult({ confidence: "suspect" }),
      { max_iterations: 2, no_progress_detection: true },
      { projectId: PROJECT_ID, ports: h.ports },
    );

    expect(result.terminated).toBe(true);
    expect(result.termination_reason).toBe("no-progress-metric-unimproved");
    expect(result.iterations_executed).toBe(1);
    expect(h.commitCalls()).toBe(1);
  });
});

describe("N07-04 §11 AC4 — invalid iteration policy", () => {
  it("rejects zero, negative, non-integer and over-ceiling bounds before entering the loop", async () => {
    // No project is seeded: if the loop body were entered, resolveBaseRevision
    // would fail with a different error instead of the policy error.
    for (const max_iterations of [0, -1, 1.5, 3]) {
      const h = harness([]);
      const error = await runBoundedRepairLoop(
        verifierResult(),
        { max_iterations, no_progress_detection: true },
        { projectId: PROJECT_ID, ports: h.ports },
      ).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(RepairLoopBoundingError);
      expect((error as RepairLoopBoundingError).code).toBe("invalid-iteration-policy");
      expect(h.commitCalls()).toBe(0);
      expect(h.reverifyCalls()).toBe(0);
    }
  });

  it("accepts a valid lower bound", () => {
    expect(assertValidIterationPolicy({ max_iterations: 1, no_progress_detection: true })).toBe(1);
    expect(assertValidIterationPolicy({ max_iterations: 2, no_progress_detection: true })).toBe(2);
  });
});

describe("N07-04 loop state is shot-local", () => {
  it("uses the base revision resolved at each round (head advances per execution)", async () => {
    const baseRevisionId = await seedBase();
    const h = harness([
      verifierResult({
        confidence: "check",
        repair_target: {
          shot_id: SHOT_ID,
          param_path: "order",
          observed_value: 0,
          corrected_value: 1,
        },
      }),
      null,
    ]);
    const result = await runBoundedRepairLoop(
      verifierResult({ confidence: "suspect" }),
      { max_iterations: 2, no_progress_detection: true },
      { projectId: PROJECT_ID, ports: h.ports },
    );

    expect(result.iterations_executed).toBe(2);
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).not.toBe(baseRevisionId);
    // The second round's proposal was generated against the post-round-1 head.
    expect(h.contexts().length).toBe(2);
  });
});
