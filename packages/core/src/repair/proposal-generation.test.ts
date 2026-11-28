// N07-02-repair-proposal-generation — unit/integration tests (node §10/§11).
//
// Covers §11 AC1-AC5, the §6.3 grading table (Deterministic FAIL /
// Motion-Perceptual suspect-check / Semantic / unknown fail-safe), the fixed
// AI-20 `expected_confidence_after` RULE, deterministic `predicted_diff`
// generation, the single-shot bounded default, and the N02-03 base-revision
// auto-fill. The proposal is validated against N07-01's runtime validator
// through its six-invariant projection (see `assertRepairProposal`).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getLatestRevision,
  insertRevision,
  openProjectStore,
  runMigrations,
  type ProjectSnapshot,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { DEFAULT_REPAIR_ITERATION_POLICY, DEFAULT_SHOT_SCOPE } from "./invariants.js";
import {
  ADVISORY_PROPOSAL_REASON,
  DETERMINISTIC_NOT_CANDIDATE_REASON,
  FAST_LANE_CANDIDATE_REASON,
  RepairProposalGenerationError,
  SEMANTIC_FORBIDDEN_REASON,
  assertRepairProposal,
  classifySignalLayer,
  evaluateFastLaneCandidate,
  generateRepairProposal,
  predictedConfidenceAfter,
  resolveBaseRevision,
  unknownSignalLayerReason,
  type RepairProposal,
  type VerifierCheckResult,
} from "./proposal-generation.js";
import { RepairInvariantViolationError, validateRepairInvariantContract } from "./validation.js";

const CAS_A = `sha256:${"a".repeat(64)}`;
const CAS_B = `sha256:${"b".repeat(64)}`;
const FIXED_NOW = "2026-10-06T00:00:00.000Z";

function verifierResult(overrides: Partial<VerifierCheckResult> = {}): VerifierCheckResult {
  return {
    id: "D1",
    "layer-tag": "delivery-container",
    measurement: "program",
    gate: "fail-closed",
    confidence: "check",
    "evidence-ref": { casRef: CAS_A },
    repair_target: {
      shot_id: "shot-1",
      param_path: "composition.width",
      observed_value: 1280,
      corrected_value: 1920,
    },
    ...overrides,
  };
}

function baseRef(revisionId: string = CAS_A) {
  return { project_id: "proj-1", revision_id: revisionId };
}

const opts = { now: () => FIXED_NOW };

describe("N07-02 §6.3 grading table / §11 AC1-AC3", () => {
  it("AC1: Deterministic QA fail-closed hit is a fast-lane candidate", () => {
    const result = verifierResult();
    const proposal = generateRepairProposal(result, baseRef(), opts);
    expect(proposal.eligible_for_fast_lane).toBe(true);
    expect(proposal.eligibility_reason).toBe(FAST_LANE_CANDIDATE_REASON);
    expect(proposal.source_verifier_result.layer_tag).toBe("deterministic");
    expect(evaluateFastLaneCandidate(result).eligible).toBe(true);
  });

  it("AC1 (raw tag): a literal `deterministic` layer-tag also qualifies", () => {
    const proposal = generateRepairProposal(
      verifierResult({ "layer-tag": "deterministic" }),
      baseRef(),
      opts,
    );
    expect(proposal.eligible_for_fast_lane).toBe(true);
  });

  it("AC1 negative: deterministic with an advisory gate or a clean confidence is not a candidate", () => {
    for (const result of [
      verifierResult({ gate: "advisory" }),
      verifierResult({ confidence: "clean" }),
      verifierResult({ confidence: "n/a" }),
    ]) {
      const proposal = generateRepairProposal(result, baseRef(), opts);
      expect(proposal.eligible_for_fast_lane).toBe(false);
      expect(proposal.eligibility_reason).toBe(DETERMINISTIC_NOT_CANDIDATE_REASON);
    }
  });

  it("AC2: Motion QA confidence=suspect falls back to a proposal", () => {
    const proposal = generateRepairProposal(
      verifierResult({ "layer-tag": "motion", gate: "advisory", confidence: "suspect" }),
      baseRef(),
      opts,
    );
    expect(proposal.eligible_for_fast_lane).toBe(false);
    expect(proposal.eligibility_reason).toBe(ADVISORY_PROPOSAL_REASON);
  });

  it("AC2 (perceptual/check): too subjective for the fast lane", () => {
    const proposal = generateRepairProposal(
      verifierResult({ "layer-tag": "perceptual", gate: "advisory", confidence: "check" }),
      baseRef(),
      opts,
    );
    expect(proposal.eligible_for_fast_lane).toBe(false);
    expect(proposal.eligibility_reason).toBe(ADVISORY_PROPOSAL_REASON);
  });

  it("AC3: Semantic QA is forbidden and the reason says so", () => {
    const proposal = generateRepairProposal(
      verifierResult({ "layer-tag": "semantic", gate: "advisory", confidence: "check" }),
      baseRef(),
      opts,
    );
    expect(proposal.eligible_for_fast_lane).toBe(false);
    expect(proposal.eligibility_reason).toBe(SEMANTIC_FORBIDDEN_REASON);
    expect(proposal.eligibility_reason).toContain("禁止自动修复");
  });

  it("AC3 (unknown tag): fail-safe default is no fast lane", () => {
    const result = verifierResult({ "layer-tag": "novel-layer" });
    const proposal = generateRepairProposal(result, baseRef(), opts);
    expect(proposal.eligible_for_fast_lane).toBe(false);
    expect(proposal.eligibility_reason).toBe(unknownSignalLayerReason("novel-layer"));
    expect(proposal.eligibility_reason).toContain("fail-safe");
    expect(proposal.source_verifier_result.layer_tag).toBe("novel-layer");
    expect(evaluateFastLaneCandidate(result).eligible).toBe(false);
  });

  it("classifies exactly the known N06 layer tags", () => {
    expect(classifySignalLayer("delivery-container")).toBe("deterministic");
    expect(classifySignalLayer("deterministic")).toBe("deterministic");
    expect(classifySignalLayer("motion")).toBe("motion");
    expect(classifySignalLayer("perceptual")).toBe("perceptual");
    expect(classifySignalLayer("semantic")).toBe("semantic");
    expect(classifySignalLayer("mystery")).toBeUndefined();
  });
});

describe("N07-02 fixed RULE predicted_verifier_delta (AI-20)", () => {
  it("maps the signal layer to expected_confidence_after deterministically", () => {
    expect(predictedConfidenceAfter(verifierResult())).toBe("clean");
    expect(
      predictedConfidenceAfter(verifierResult({ "layer-tag": "motion", confidence: "suspect" })),
    ).toBe("check");
    expect(
      predictedConfidenceAfter(verifierResult({ "layer-tag": "perceptual", confidence: "check" })),
    ).toBe("check");
    expect(predictedConfidenceAfter(verifierResult({ "layer-tag": "semantic" }))).toBe("n/a");
    expect(predictedConfidenceAfter(verifierResult({ "layer-tag": "novel" }))).toBe("n/a");
  });
});

describe("N07-02 §6.4 predicted_diff generation", () => {
  it("produces the expected structured parameter-level diff", () => {
    const proposal = generateRepairProposal(verifierResult(), baseRef(), opts);
    expect(proposal.predicted_diff).toHaveLength(1);
    const entry = proposal.predicted_diff[0];
    if (entry === undefined) throw new Error("expected one predicted_diff entry");
    expect(entry.shot_id).toBe("shot-1");
    expect(entry.param_path).toBe("composition.width");
    expect(entry.old_value).toBe(1280);
    expect(entry.new_value).toBe(1920);
    expect(entry.predicted_verifier_delta).toEqual({
      check_id: "D1",
      expected_confidence_after: "clean",
    });
  });

  it("carries the Verifier evidence-ref and check id into source_verifier_result", () => {
    const proposal = generateRepairProposal(verifierResult(), baseRef(), opts);
    expect(proposal.source_verifier_result).toEqual({
      check_id: "D1",
      layer_tag: "deterministic",
      confidence: "check",
      evidence_ref: CAS_A,
    });
  });
});

describe("N07-02 §11 AC4: single-shot bounded default", () => {
  it("defaults shot_scope to single-shot and bounds to the offending shot", () => {
    const proposal = generateRepairProposal(verifierResult(), baseRef(), opts);
    expect(proposal.shot_scope).toBe(DEFAULT_SHOT_SCOPE);
    expect(proposal.shot_scope).toBe("single-shot");
    expect(proposal.bounded.shot_ids).toEqual(["shot-1"]);
    expect(proposal.bounded.param_families).toEqual(["composition"]);
    expect(proposal.bounded.writable_files).toEqual([]);
    expect(proposal.cross_shot_upgrade).toBeUndefined();
  });

  it("honours an explicit param_family and defaults iteration_policy to N07-01's fixed RULE", () => {
    const proposal = generateRepairProposal(
      verifierResult({
        repair_target: {
          shot_id: "shot-9",
          param_path: "time.durationInFrames",
          observed_value: 60,
          corrected_value: 48,
          param_family: "time",
        },
      }),
      baseRef(),
      opts,
    );
    expect(proposal.bounded.shot_ids).toEqual(["shot-9"]);
    expect(proposal.bounded.param_families).toEqual(["time"]);
    expect(proposal.iteration_policy).toEqual(DEFAULT_REPAIR_ITERATION_POLICY);
  });
});

describe("N07-02 §11 AC5: N07-01 invariant validation", () => {
  it("the generated proposal's six-invariant projection passes N07-01's validator", () => {
    const proposal = generateRepairProposal(verifierResult(), baseRef(), opts);
    const projection = {
      base_revision: proposal.base_revision,
      predicted_diff: proposal.predicted_diff,
      rollback_point: proposal.rollback_point,
      bounded: proposal.bounded,
      iteration_policy: proposal.iteration_policy,
      shot_scope: proposal.shot_scope,
    };
    const result = validateRepairInvariantContract(projection);
    expect(result.valid).toBe(true);
    expect(result.violated).toBeNull();
    expect(assertRepairProposal(proposal)).toBe(proposal);
  });

  it("fill rollback_point from the base revision (R3) with the injected clock", () => {
    const proposal = generateRepairProposal(verifierResult(), baseRef(CAS_B), opts);
    expect(proposal.rollback_point.revision_handle).toEqual(baseRef(CAS_B));
    expect(proposal.rollback_point.created_at).toBe(FIXED_NOW);
    expect(proposal.base_revision).toEqual(baseRef(CAS_B));
  });

  it("fails closed on a malformed base revision with a RepairInvariantViolationError", () => {
    expect(() =>
      generateRepairProposal(
        verifierResult(),
        { project_id: "proj-1", revision_id: "rev-1" },
        opts,
      ),
    ).toThrow(RepairInvariantViolationError);
  });
});

describe("N07-02 input guards", () => {
  it("rejects a result missing an id", () => {
    expect(() => generateRepairProposal(verifierResult({ id: "" }), baseRef(), opts)).toThrow(
      RepairProposalGenerationError,
    );
  });

  it("rejects a result missing an evidence-ref", () => {
    const result = verifierResult();
    // Deliberately construct the malformed shape at runtime.
    const malformed = { ...result, "evidence-ref": undefined } as unknown as VerifierCheckResult;
    expect(() => generateRepairProposal(malformed, baseRef(), opts)).toThrow(
      RepairProposalGenerationError,
    );
  });

  it("rejects a result missing a repair_target (the AI-14 entry alone cannot yield a diff)", () => {
    const malformed = { ...verifierResult() } as Record<string, unknown>;
    delete malformed["repair_target"];
    expect(() =>
      generateRepairProposal(malformed as unknown as VerifierCheckResult, baseRef(), opts),
    ).toThrow(RepairProposalGenerationError);
  });
});

describe("N07-02 §6.6 base_revision auto-fill from N02-03", () => {
  const PROJECT_ID = "proj-1";
  const ASSET_REF = `sha256:${"a".repeat(64)}`;
  const SNAPSHOT: ProjectSnapshot = {
    schemaVersion: "0.1",
    id: PROJECT_ID,
    composition: { width: 1920, height: 1080, fps: 30, durationInFrames: 90 },
    seed: 42,
    assets: [],
    shots: [
      {
        id: "shot-1",
        order: 0,
        time: { startFrame: 0, durationInFrames: 90 },
        renderer: { rendererId: "canvas", document: { kind: "canvas", ref: ASSET_REF } },
        acceptance: [],
      },
    ],
  };

  let tempDir: string;
  let connection: ProjectStoreConnection;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "motion-n07-02-"));
    connection = openProjectStore(join(tempDir, "store.sqlite"));
    runMigrations(connection);
    connection.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run(PROJECT_ID, "0.1", "{}", 42);
  });

  afterEach(() => {
    connection.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("resolveBaseRevision matches getLatestRevision and lands in the proposal", () => {
    const created = insertRevision(connection, {
      projectId: PROJECT_ID,
      snapshot: SNAPSHOT,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const latest = getLatestRevision(connection, PROJECT_ID);
    expect(latest?.revisionId).toBe(created.revisionId);

    const resolved = resolveBaseRevision(connection, PROJECT_ID);
    expect(resolved).toEqual({ project_id: PROJECT_ID, revision_id: created.revisionId });

    const proposal = generateRepairProposal(verifierResult(), resolved, opts);
    expect(proposal.base_revision).toEqual(resolved);
    expect(proposal.base_revision.revision_id).toBe(latest?.revisionId);
    expect(proposal.rollback_point.revision_handle).toEqual(resolved);
  });

  it("accepts an N02-03 RevisionRecord directly and normalizes its handle", () => {
    const created = insertRevision(connection, {
      projectId: PROJECT_ID,
      snapshot: SNAPSHOT,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const proposal = generateRepairProposal(verifierResult(), created, opts);
    expect(proposal.base_revision).toEqual({
      project_id: PROJECT_ID,
      revision_id: created.revisionId,
    });
  });

  it("fails closed when the project has no revision", () => {
    expect(() => resolveBaseRevision(connection, PROJECT_ID)).toThrow(
      RepairProposalGenerationError,
    );
  });
});

describe("N07-02 strict proposal-only shape", () => {
  it("exposes exactly the three proposal-only fields on top of the six invariants", () => {
    const proposal: RepairProposal = generateRepairProposal(verifierResult(), baseRef(), opts);
    expect(Object.keys(proposal).sort()).toEqual(
      [
        "base_revision",
        "bounded",
        "eligible_for_fast_lane",
        "eligibility_reason",
        "iteration_policy",
        "predicted_diff",
        "rollback_point",
        "shot_scope",
        "source_verifier_result",
      ].sort(),
    );
  });

  it("documents the N07-01 additionalProperties:false interaction (full proposal is a superset)", () => {
    // N07-01's validator is deliberately `additionalProperties:false`, so the
    // full proposal cannot be passed verbatim; `assertRepairProposal` validates
    // the six-invariant projection instead. This test locks that interaction.
    const proposal = generateRepairProposal(verifierResult(), baseRef(), opts);
    expect(validateRepairInvariantContract(proposal).valid).toBe(false);
  });
});
