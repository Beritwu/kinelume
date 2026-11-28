// N07-05-repair-test-harness — end-to-end tests (node §6/§10/§11).
//
// The N07 major-node completion condition, exercised end to end against the real
// N07-01..N07-04 implementations (no implementation code is added here):
//   1. a known Verifier failure yields a proposal satisfying all six AI-16
//      invariants (N07-01 + N07-02);
//   2. the bounded loop stops at exactly `max_iterations` and never executes the
//      `max_iterations + 1`-th round (N07-04);
//   3. a CAS-guarded rollback restores the base revision, and is refused with
//      `stale-revision` once the head advanced (N07-03 + ACR-001);
//   plus the bounded-whitelist end-to-end hard gate (N07-02 + N07-03 §11 AC5).
//
// The reusable failure fixtures live in ./known-verifier-failures.ts so N10-03
// can import them (node §9).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getLatestRevision,
  getRevision,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  REPAIR_INVARIANT_KEYS,
  createProjectCommandApi,
  evaluateFastLaneEligibility,
  executeRepair,
  generateRepairProposal,
  isStaleRevisionError,
  rollback,
  runBoundedRepairLoop,
  validateRepairInvariantContract,
  type ProjectCommandApi,
  type RepairExecutionPorts,
  type RepairLoopPorts,
  type RepairProposal,
  type VerifierCheckResult,
} from "../../index.js";

import {
  KNOWN_DETERMINISTIC_FAILURE_CAS,
  REPAIR_HARNESS_DOC_REF,
  REPAIR_HARNESS_PROJECT_ID,
  REPAIR_HARNESS_SHOT_ID,
  knownDeterministicFailureFixture,
  knownMotionSuspectFixture,
  knownPerceptualSuspectFixture,
  nonConvergingVerifierSequenceFixture,
} from "./known-verifier-failures.js";

const PROJECT_ID = REPAIR_HARNESS_PROJECT_ID;
const SHOT_ID = REPAIR_HARNESS_SHOT_ID;
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };
const BASE_REF = { project_id: PROJECT_ID, revision_id: `sha256:${"a".repeat(64)}` };

let tempDir: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;
let ports: RepairExecutionPorts;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n07-05-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
  ports = { connection, commands: api };
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

/** Creates a project with one shot and commits it, returning the base revision id. */
async function seedBase(): Promise<string> {
  await api.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 42 });
  await api.createShot({
    projectId: PROJECT_ID,
    id: SHOT_ID,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: REPAIR_HARNESS_DOC_REF } },
    acceptance: [{ specId: "deterministic" }],
  });
  const committed = await api.commitRevision({ projectId: PROJECT_ID });
  return committed.revisionId;
}

/** The six-invariant projection of a proposal (N07-01's schema is not a superset). */
function invariantsOf(proposal: RepairProposal): Record<string, unknown> {
  return {
    base_revision: proposal.base_revision,
    predicted_diff: proposal.predicted_diff,
    rollback_point: proposal.rollback_point,
    bounded: proposal.bounded,
    iteration_policy: proposal.iteration_policy,
    shot_scope: proposal.shot_scope,
  };
}

interface LoopHarness {
  readonly ports: RepairLoopPorts;
  /** Counts successful N07-03 publishes — i.e. rounds that actually executed. */
  readonly publishCalls: () => number;
  readonly reverifyCalls: () => number;
}

/**
 * Builds loop ports whose Verifier re-check walks a canned sequence (a `null`
 * means the re-check passed) and which count the single-writer publish step.
 * Because every fixture here is Deterministic fast-lane eligible, a publish can
 * only happen after a successful `executeRepair`, so the count equals the number
 * of executed rounds (the same instrumentation N07-04 §10 uses).
 */
function loopHarness(sequence: readonly (VerifierCheckResult | null)[]): LoopHarness {
  let publishCalls = 0;
  let reverifyCalls = 0;
  let index = 0;
  const commands: ProjectCommandApi = {
    ...api,
    commitRevisionIfHead: (input) => {
      publishCalls += 1;
      return api.commitRevisionIfHead(input);
    },
  };
  const reverify = (): VerifierCheckResult | null => {
    reverifyCalls += 1;
    const next = sequence[index];
    index += 1;
    return next ?? null;
  };
  return {
    ports: { connection, commands, reverify },
    publishCalls: () => publishCalls,
    reverifyCalls: () => reverifyCalls,
  };
}

// ---------------------------------------------------------------------------
// End-to-end test 1 — the six AI-16 invariants (N07-01 + N07-02).
// ---------------------------------------------------------------------------

describe("N07-05 §11 AC1 — known failure yields a six-invariant proposal", () => {
  it("fills every invariant from the Deterministic failure and passes N07-01", () => {
    const proposal = generateRepairProposal(knownDeterministicFailureFixture, BASE_REF);

    for (const key of REPAIR_INVARIANT_KEYS) {
      expect(proposal).toHaveProperty(key);
    }

    const validation = validateRepairInvariantContract(invariantsOf(proposal));
    expect(validation.valid).toBe(true);
    expect(validation.violated).toBeNull();

    // base_revision is filled from the caller's N02-03 handle.
    expect(proposal.base_revision).toEqual(BASE_REF);
    // predicted_diff is non-empty and carries the located target.
    expect(proposal.predicted_diff.length).toBeGreaterThan(0);
    expect(proposal.predicted_diff[0]?.param_path).toBe("time.durationInFrames");
    expect(proposal.predicted_diff[0]?.new_value).toBe(80);
    // rollback_point is frozen at the base revision with an ISO-8601 timestamp.
    expect(proposal.rollback_point.revision_handle).toEqual(proposal.base_revision);
    expect(Number.isNaN(Date.parse(proposal.rollback_point.created_at))).toBe(false);
    // bounded is limited to the single triggering shot + param family.
    expect(proposal.bounded.shot_ids).toEqual([SHOT_ID]);
    expect(proposal.bounded.param_families).toEqual(["time"]);
    expect(proposal.bounded.writable_files).toEqual([]);
    // shot-local default plus the Deterministic fast-lane candidate annotation.
    expect(proposal.shot_scope).toBe("single-shot");
    expect(proposal.eligible_for_fast_lane).toBe(true);
    expect(proposal.source_verifier_result.layer_tag).toBe("deterministic");
    expect(proposal.source_verifier_result.evidence_ref).toBe(KNOWN_DETERMINISTIC_FAILURE_CAS);
    expect(evaluateFastLaneEligibility(proposal)).toBe(true);
  });

  it("keeps Motion/Perceptual suspects as valid non-fast-lane default proposals", () => {
    for (const fixture of [knownMotionSuspectFixture, knownPerceptualSuspectFixture]) {
      const proposal = generateRepairProposal(fixture, BASE_REF);
      expect(validateRepairInvariantContract(invariantsOf(proposal)).valid).toBe(true);
      expect(proposal.shot_scope).toBe("single-shot");
      expect(proposal.predicted_diff.length).toBeGreaterThan(0);
      expect(proposal.rollback_point.revision_handle).toEqual(proposal.base_revision);
      expect(proposal.eligible_for_fast_lane).toBe(false);
      expect(evaluateFastLaneEligibility(proposal)).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// End-to-end test 2 — hard max_iterations bound (N07-04).
// ---------------------------------------------------------------------------

describe("N07-05 §11 AC2 — loop bounding stops at max_iterations", () => {
  it("terminates at exactly max_iterations and never executes the bound+1 round", async () => {
    await seedBase();
    const h = loopHarness(nonConvergingVerifierSequenceFixture);

    const result = await runBoundedRepairLoop(
      knownDeterministicFailureFixture,
      { max_iterations: 2, no_progress_detection: true },
      { projectId: PROJECT_ID, ports: h.ports },
    );

    expect(result.terminated).toBe(true);
    expect(result.termination_reason).toBe("max-iterations-reached");
    expect(result.iterations_executed).toBe(2);
    expect(h.publishCalls()).toBe(2);
    expect(h.publishCalls()).toBeLessThanOrEqual(2);
    expect(h.reverifyCalls()).toBe(2);
    // The refused bound+1 round's proposal is still reported (never executed).
    expect(result.last_proposal).toBeDefined();
    expect(result.last_proposal?.predicted_diff[0]?.param_path).toBe("time.startFrame");
  });
});

// ---------------------------------------------------------------------------
// End-to-end test 3 — CAS-guarded rollback (N07-03 + ACR-001).
// ---------------------------------------------------------------------------

describe("N07-05 §11 AC3 — CAS-guarded rollback restores the base revision", () => {
  it("rolls back to the base revision when the head is unchanged", async () => {
    const baseRevisionId = await seedBase();
    const proposal = generateRepairProposal(knownDeterministicFailureFixture, {
      project_id: PROJECT_ID,
      revision_id: baseRevisionId,
    });

    const result = await executeRepair(proposal, { ports });
    expect(result.new_revision.revision_id).not.toBe(baseRevisionId);
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(
      result.new_revision.revision_id,
    );

    await rollback(result.rollback_point, {
      ports,
      expectedHeadRevisionId: result.new_revision.revision_id,
    });

    const head = getLatestRevision(connection, PROJECT_ID)?.revisionId;
    expect(result.rollback_point.revision_handle.revision_id).toBe(baseRevisionId);
    expect(head).toBe(baseRevisionId);
    expect(head).not.toBe(result.new_revision.revision_id);
    // Append-only: the repaired revision is still present in the revision chain.
    expect(getRevision(connection, result.new_revision.revision_id)).not.toBeNull();
  });

  it("refuses with stale-revision once the head advanced past the repair", async () => {
    const baseRevisionId = await seedBase();
    const proposal = generateRepairProposal(knownDeterministicFailureFixture, {
      project_id: PROJECT_ID,
      revision_id: baseRevisionId,
    });
    const result = await executeRepair(proposal, { ports });

    await api.updateShot({
      shotId: SHOT_ID,
      patch: { time: { startFrame: 0, durationInFrames: 60 } },
    });
    const advanced = await api.commitRevision({ projectId: PROJECT_ID });
    expect(advanced.revisionId).not.toBe(result.new_revision.revision_id);

    const error = await rollback(result.rollback_point, {
      ports,
      expectedHeadRevisionId: result.new_revision.revision_id,
    }).catch((caught: unknown) => caught);

    expect(isStaleRevisionError(error)).toBe(true);
    expect((error as { code?: string }).code).toBe("stale-revision");
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(advanced.revisionId);
  });
});

// ---------------------------------------------------------------------------
// End-to-end supplement — the bounded whitelist hard gate (N07-02 + N07-03 §5).
// ---------------------------------------------------------------------------

describe("N07-05 §10 — bounded whitelist end to end", () => {
  it("refuses an out-of-bounds proposal even when acceptance is supplied", async () => {
    const baseRevisionId = await seedBase();
    const base = generateRepairProposal(knownDeterministicFailureFixture, {
      project_id: PROJECT_ID,
      revision_id: baseRevisionId,
    });
    const entry = base.predicted_diff[0]!;
    const outOfBounds = {
      ...base,
      predicted_diff: [{ ...entry, shot_id: "shot-other" }],
    } as RepairProposal;

    await expect(executeRepair(outOfBounds, { ports, acceptance: "accept" })).rejects.toMatchObject(
      {
        code: "bounded-violation",
      },
    );
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(baseRevisionId);
  });
});
