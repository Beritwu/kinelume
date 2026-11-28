// N07-03-repair-execution-rollback — tests (node §10/§11).
//
// Covers the narrow Deterministic fast lane, the default proposal→confirm→execute
// path, the base-revision CAS pre-check, the bounded hard gate, the CAS-guarded
// rollback pointer move, the four `requiresHumanAcceptance` triggers, and the
// I-6 untrusted-content escaping. All writes go through the N02-EXT-01 CAS
// commands (`commitRevisionIfHead` / `setProjectHeadIfHead`) authorized by ACR-001.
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
  buildAcceptancePrompt,
  createProjectCommandApi,
  escapeUntrustedContent,
  evaluateFastLaneEligibility,
  executeRepair,
  generateRepairProposal,
  isIdempotentPredictedDiff,
  isStaleRevisionError,
  requiresHumanAcceptance,
  resolveRollbackPoint,
  rollback,
  type ProjectCommandApi,
  type RepairExecutionPorts,
  type RepairProposal,
  type RollbackPoint,
  type VerifierCheckResult,
} from "../index.js";

const PROJECT_ID = "proj-1";
const SHOT_ID = "shot-1";
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };
const DOC_REF = `sha256:${"b".repeat(64)}`;
const EVIDENCE = `sha256:${"e".repeat(64)}`;
const CAS_A = `sha256:${"a".repeat(64)}`;

let tempDir: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;
let ports: RepairExecutionPorts;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n07-03-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
  ports = { connection, commands: api };
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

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

/** Creates a project with one shot and commits it, returning the base revision id. */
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

function buildProposal(
  baseRevisionId: string,
  result: VerifierCheckResult = verifierResult(),
): RepairProposal {
  return generateRepairProposal(result, { project_id: PROJECT_ID, revision_id: baseRevisionId });
}

/** The persisted shot's `durationInFrames` inside a revision snapshot. */
function shotDuration(revisionId: string): number {
  const revision = getRevision(connection, revisionId);
  const snapshot = revision?.snapshot as
    { shots?: Array<{ id: string; time: { durationInFrames: number } }> } | undefined;
  return snapshot?.shots?.find((shot) => shot.id === SHOT_ID)?.time.durationInFrames ?? -1;
}

describe("N07-03 §11 AC1 — Deterministic fast lane", () => {
  it("executes a five-condition proposal without an acceptance result", async () => {
    const baseRevisionId = await seedBase();
    const proposal = buildProposal(baseRevisionId);

    expect(proposal.eligible_for_fast_lane).toBe(true); // N07-02 candidate hint
    expect(evaluateFastLaneEligibility(proposal)).toBe(true);

    const result = await executeRepair(proposal, { ports });

    expect(result.executed_via_fast_lane).toBe(true);
    expect(result.new_revision.project_id).toBe(PROJECT_ID);
    expect(result.new_revision.revision_id).not.toBe(baseRevisionId);
    expect(result.rollback_point.revision_handle.revision_id).toBe(baseRevisionId);
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(
      result.new_revision.revision_id,
    );
    expect(shotDuration(result.new_revision.revision_id)).toBe(80);
  });
});

describe("N07-03 §11 AC2 — default proposal requires confirmation", () => {
  it("refuses a Motion QA proposal without `accept` and leaves the revision unchanged", async () => {
    const baseRevisionId = await seedBase();
    const proposal = buildProposal(
      baseRevisionId,
      verifierResult({ "layer-tag": "motion", gate: "advisory", confidence: "suspect" }),
    );

    expect(evaluateFastLaneEligibility(proposal)).toBe(false);
    await expect(executeRepair(proposal, { ports })).rejects.toMatchObject({
      code: "acceptance-required",
    });
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(baseRevisionId);
    expect(shotDuration(baseRevisionId)).toBe(90);
  });

  it("executes a non-fast-lane proposal once `accept` is supplied", async () => {
    const baseRevisionId = await seedBase();
    const proposal = buildProposal(
      baseRevisionId,
      verifierResult({ "layer-tag": "motion", gate: "advisory", confidence: "suspect" }),
    );

    const result = await executeRepair(proposal, { ports, acceptance: "accept" });

    expect(result.executed_via_fast_lane).toBe(false);
    expect(shotDuration(result.new_revision.revision_id)).toBe(80);
  });

  it("honours explicit decline/cancel with no write", async () => {
    const baseRevisionId = await seedBase();
    const proposal = buildProposal(baseRevisionId);

    await expect(executeRepair(proposal, { ports, acceptance: "decline" })).rejects.toMatchObject({
      code: "acceptance-declined",
    });
    await expect(executeRepair(proposal, { ports, acceptance: "cancel" })).rejects.toMatchObject({
      code: "acceptance-cancelled",
    });
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(baseRevisionId);
  });
});

describe("N07-03 §11 AC3 — base-revision compare-and-swap", () => {
  it("rejects a stale base with stale-revision and never overwrites the concurrent revision", async () => {
    const baseRevisionId = await seedBase();
    const proposal = buildProposal(baseRevisionId);

    // Concurrent advance: a different value is committed before the repair runs.
    await api.updateShot({
      shotId: SHOT_ID,
      patch: { time: { startFrame: 0, durationInFrames: 120 } },
    });
    const advanced = await api.commitRevision({ projectId: PROJECT_ID });
    expect(advanced.revisionId).not.toBe(baseRevisionId);

    const error = await executeRepair(proposal, { ports }).catch((caught: unknown) => caught);
    expect(isStaleRevisionError(error)).toBe(true);
    expect((error as { code: string }).code).toBe("stale-revision");
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(advanced.revisionId);
    expect(shotDuration(advanced.revisionId)).toBe(120);
  });
});

describe("N07-03 §11 AC5 — bounded hard gate", () => {
  it("refuses an out-of-bounds diff regardless of the annotation or acceptance", async () => {
    const baseRevisionId = await seedBase();
    const base = buildProposal(baseRevisionId);
    const entry = base.predicted_diff[0]!;
    const outOfBounds = {
      ...base,
      predicted_diff: [{ ...entry, shot_id: "shot-other" }],
    } as RepairProposal;

    expect(evaluateFastLaneEligibility(outOfBounds)).toBe(false);
    await expect(executeRepair(outOfBounds, { ports, acceptance: "accept" })).rejects.toMatchObject(
      { code: "bounded-violation" },
    );

    const annotated = { ...outOfBounds, eligible_for_fast_lane: true } as RepairProposal;
    await expect(executeRepair(annotated, { ports })).rejects.toMatchObject({
      code: "bounded-violation",
    });

    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(baseRevisionId);
  });
});

describe("N07-03 §11 AC4 — rollback", () => {
  it("moves the head pointer back to the rollback point without replay", async () => {
    const baseRevisionId = await seedBase();
    const proposal = buildProposal(baseRevisionId);
    const result = await executeRepair(proposal, { ports });

    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(
      result.new_revision.revision_id,
    );

    await rollback(result.rollback_point, {
      ports,
      expectedHeadRevisionId: result.new_revision.revision_id,
    });

    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(baseRevisionId);
    // Append-only: the repaired revision is still present.
    expect(getRevision(connection, result.new_revision.revision_id)).not.toBeNull();
  });

  it("is CAS-guarded: a concurrently advanced head is not clobbered", async () => {
    const baseRevisionId = await seedBase();
    const proposal = buildProposal(baseRevisionId);
    const result = await executeRepair(proposal, { ports });

    // Advance the head past the repaired revision.
    await api.updateShot({
      shotId: SHOT_ID,
      patch: { time: { startFrame: 0, durationInFrames: 60 } },
    });
    const advanced = await api.commitRevision({ projectId: PROJECT_ID });

    const error = await rollback(result.rollback_point, {
      ports,
      expectedHeadRevisionId: result.new_revision.revision_id,
    }).catch((caught: unknown) => caught);

    expect(isStaleRevisionError(error)).toBe(true);
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(advanced.revisionId);
  });

  it("refuses a rollback target that does not exist", async () => {
    await seedBase();
    const bogus: RollbackPoint = {
      revision_handle: { project_id: PROJECT_ID, revision_id: `sha256:${"c".repeat(64)}` },
      created_at: new Date().toISOString(),
    };
    await expect(rollback(bogus, { ports, expectedHeadRevisionId: CAS_A })).rejects.toMatchObject({
      code: "rollback-target-missing",
    });
  });
});

describe("N07-03 §6.2 evaluateFastLaneEligibility", () => {
  const base = { project_id: PROJECT_ID, revision_id: CAS_A };

  it("is false for cross-shot scope", () => {
    const proposal = generateRepairProposal(verifierResult(), base);
    const crossShot = {
      ...proposal,
      shot_scope: "cross-shot",
      cross_shot_upgrade: { reason: "shared asset", human_acceptance_required: true },
    } as RepairProposal;
    expect(evaluateFastLaneEligibility(crossShot)).toBe(false);
  });

  it("is false for an empty diff", () => {
    const proposal = generateRepairProposal(verifierResult(), base);
    expect(evaluateFastLaneEligibility({ ...proposal, predicted_diff: [] } as RepairProposal)).toBe(
      false,
    );
  });

  it("is false when the diff is not idempotent (conflicting targets)", () => {
    const proposal = generateRepairProposal(verifierResult(), base);
    const entry = proposal.predicted_diff[0]!;
    const conflicting = {
      ...proposal,
      predicted_diff: [entry, { ...entry, new_value: 70 }],
    } as RepairProposal;
    expect(isIdempotentPredictedDiff(conflicting.predicted_diff)).toBe(false);
    expect(evaluateFastLaneEligibility(conflicting)).toBe(false);
  });

  it("is false when the rollback point is structurally invalid", () => {
    const proposal = generateRepairProposal(verifierResult(), base);
    const invalid = {
      ...proposal,
      rollback_point: {
        revision_handle: { project_id: PROJECT_ID, revision_id: "not-a-cas-handle" },
        created_at: "not-a-date",
      },
    } as RepairProposal;
    expect(evaluateFastLaneEligibility(invalid)).toBe(false);
  });

  it("is false for a non-deterministic source layer", () => {
    const proposal = generateRepairProposal(
      verifierResult({ "layer-tag": "motion", gate: "advisory", confidence: "suspect" }),
      base,
    );
    expect(evaluateFastLaneEligibility(proposal)).toBe(false);
  });

  it("is deterministic: repeated evaluation is stable", () => {
    const proposal = generateRepairProposal(verifierResult(), base);
    expect(evaluateFastLaneEligibility(proposal)).toBe(evaluateFastLaneEligibility(proposal));
  });
});

describe("N07-03 §6.3 requiresHumanAcceptance — four triggers", () => {
  const base = { project_id: PROJECT_ID, revision_id: CAS_A };

  it("does not force a human for a bounded deterministic single-shot proposal", () => {
    const proposal = generateRepairProposal(verifierResult(), base);
    expect(requiresHumanAcceptance(proposal)).toBe(false);
  });

  it("(a) forces a human when the diff crosses the bounded whitelist", () => {
    const proposal = generateRepairProposal(verifierResult(), base);
    const entry = proposal.predicted_diff[0]!;
    const out = {
      ...proposal,
      predicted_diff: [{ ...entry, shot_id: "shot-other" }],
    } as RepairProposal;
    expect(requiresHumanAcceptance(out)).toBe(true);
  });

  it("(b) forces a human for a Semantic QA proposal", () => {
    const proposal = generateRepairProposal(
      verifierResult({ "layer-tag": "semantic", gate: "advisory", confidence: "check" }),
      base,
    );
    expect(requiresHumanAcceptance(proposal)).toBe(true);
  });

  it("(b) forces a human for an unrecognised/unverified layer", () => {
    const proposal = generateRepairProposal(verifierResult({ "layer-tag": "novel-layer" }), base);
    expect(requiresHumanAcceptance(proposal)).toBe(true);
  });

  it("(c) forces a human when the rollback point is invalid", () => {
    const proposal = generateRepairProposal(verifierResult(), base);
    const invalid = {
      ...proposal,
      rollback_point: {
        revision_handle: { project_id: PROJECT_ID, revision_id: CAS_A },
        created_at: "not-a-date",
      },
    } as RepairProposal;
    expect(requiresHumanAcceptance(invalid)).toBe(true);
  });

  it("(c) forces a human when the repair writes/overwrites files", () => {
    const proposal = generateRepairProposal(verifierResult(), base);
    const writing = {
      ...proposal,
      bounded: { ...proposal.bounded, writable_files: ["out/final.mp4"] },
    } as RepairProposal;
    expect(requiresHumanAcceptance(writing)).toBe(true);
  });

  it("(d) forces a human for a pre-delivery final sign-off", () => {
    const proposal = generateRepairProposal(verifierResult(), base);
    expect(requiresHumanAcceptance(proposal, { finalDeliverySignoff: true })).toBe(true);
  });
});

describe("N07-03 §6.4 Step 2 — rollback-point resolution", () => {
  it("re-solidifies a rollback point whose target revision is missing", async () => {
    const baseRevisionId = await seedBase();
    const proposal = buildProposal(baseRevisionId);
    const missingTarget = {
      ...proposal,
      rollback_point: {
        revision_handle: { project_id: PROJECT_ID, revision_id: `sha256:${"f".repeat(64)}` },
        created_at: new Date().toISOString(),
      },
    } as RepairProposal;

    const resolved = resolveRollbackPoint(missingTarget, connection);
    expect(resolved.revision_handle.revision_id).toBe(baseRevisionId);
  });
});

describe("N07-03 §6.6 untrusted-content escaping (I-6)", () => {
  it("neutralises control characters, code fences and tags", () => {
    const escaped = escapeUntrustedContent("a\u0000b```code```<script>x</script>");
    expect(escaped).not.toContain("\u0000");
    expect(escaped).not.toContain("```");
    expect(escaped).toContain("&lt;script&gt;");
  });

  it("builds an escaped acceptance prompt from a proposal", () => {
    const proposal = generateRepairProposal(verifierResult(), {
      project_id: PROJECT_ID,
      revision_id: CAS_A,
    });
    const prompt = buildAcceptancePrompt(proposal);
    expect(prompt).toContain("D1");
    expect(prompt).toContain("time.durationInFrames");
  });
});
