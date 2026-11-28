// N07-01-repair-invariant-contract — unit tests (node doc §10/§11).
//
// Covers: AC1 (complete valid contract), AC2 (missing base_revision), AC3
// (cross-shot without upgrade), AC4 (max_iterations <= 0), the per-identifier
// error coverage required by §10, the fixed-RULE constants (AI-20), and AC5
// (INVARIANTS.md <-> 14-repair-safety.md §2.1~§2.7 traceability).
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_REPAIR_ITERATION_POLICY,
  DEFAULT_SHOT_SCOPE,
  REPAIR_CONFIDENCES,
  REPAIR_INVARIANT_KEYS,
  REPAIR_MAX_ITERATIONS_CEILING,
  REPAIR_MAX_ITERATIONS_DEFAULT,
  SHOT_SCOPES,
  isRepairInvariantKey,
} from "./invariants.js";
import {
  RepairInvariantViolationError,
  assertRepairInvariantContract,
  isRepairInvariantContract,
  validateRepairInvariantContract,
} from "./validation.js";

const CAS_A = `sha256:${"a".repeat(64)}`;
const CAS_B = `sha256:${"b".repeat(64)}`;

/** A fresh, fully valid contract known to satisfy all six invariants. */
function validContract(): Record<string, unknown> {
  return {
    base_revision: { project_id: "proj-1", revision_id: CAS_A },
    predicted_diff: [
      {
        shot_id: "shot-1",
        param_path: "time.durationInFrames",
        old_value: 60,
        new_value: 48,
        predicted_verifier_delta: {
          check_id: "D1",
          expected_confidence_after: "clean",
        },
      },
    ],
    rollback_point: {
      revision_handle: { project_id: "proj-1", revision_id: CAS_B },
      created_at: "2026-10-06T00:00:00.000Z",
    },
    bounded: {
      shot_ids: ["shot-1"],
      param_families: ["time"],
      writable_files: ["shots/shot-1.json"],
    },
    iteration_policy: { max_iterations: 2, no_progress_detection: true },
    shot_scope: "single-shot",
  };
}

function validCrossShot(): Record<string, unknown> {
  return {
    ...validContract(),
    shot_scope: "cross-shot",
    cross_shot_upgrade: {
      reason: "shared duration parameter across two shots",
      human_acceptance_required: true,
    },
  };
}

describe("N07-01 repair invariant constants (AI-20 fixed RULE)", () => {
  it("declares exactly the six AI-16 invariant keys", () => {
    expect(REPAIR_INVARIANT_KEYS).toEqual([
      "base_revision",
      "predicted_diff",
      "rollback_point",
      "bounded",
      "iteration_policy",
      "shot_scope",
    ]);
    expect(isRepairInvariantKey("base_revision")).toBe(true);
    expect(isRepairInvariantKey("nope")).toBe(false);
  });

  it("fixes max_iterations default and ceiling at 2 (UNVERIFIED-ESTIMATE, pending POC)", () => {
    expect(REPAIR_MAX_ITERATIONS_DEFAULT).toBe(2);
    expect(REPAIR_MAX_ITERATIONS_CEILING).toBe(2);
    expect(DEFAULT_REPAIR_ITERATION_POLICY.max_iterations).toBe(2);
    expect(DEFAULT_REPAIR_ITERATION_POLICY.no_progress_detection).toBe(true);
  });

  it("defaults the repair scope to single-shot", () => {
    expect(DEFAULT_SHOT_SCOPE).toBe("single-shot");
    expect(SHOT_SCOPES).toEqual(["single-shot", "cross-shot"]);
  });

  it("mirrors the N06-01 AI-14 confidence domain", () => {
    expect(REPAIR_CONFIDENCES).toEqual(["clean", "check", "suspect", "n/a"]);
  });
});

describe("N07-01 RepairInvariantContract runtime validation", () => {
  it("AC1: accepts a complete valid contract and returns it typed", () => {
    const result = validateRepairInvariantContract(validContract());
    expect(result.valid).toBe(true);
    expect(result.violated).toBeNull();
    expect(result.issues).toHaveLength(0);
    expect(result.contract).not.toBeNull();
    expect(result.contract?.shot_scope).toBe("single-shot");

    const asserted = assertRepairInvariantContract(validContract());
    expect(asserted.base_revision.revision_id).toBe(CAS_A);
    expect(isRepairInvariantContract(validContract())).toBe(true);
  });

  it("AC1 (cross-shot): a cross-shot scope with an upgrade path is valid", () => {
    const result = validateRepairInvariantContract(validCrossShot());
    expect(result.valid).toBe(true);
    expect(result.contract?.cross_shot_upgrade?.human_acceptance_required).toBe(true);
  });

  it("AC2: rejects a missing base_revision with the base_revision identifier", () => {
    const value = validContract();
    delete value["base_revision"];

    const result = validateRepairInvariantContract(value);
    expect(result.valid).toBe(false);
    expect(result.violated).toBe("base_revision");

    expect(() => assertRepairInvariantContract(value)).toThrow(RepairInvariantViolationError);
    try {
      assertRepairInvariantContract(value);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(RepairInvariantViolationError);
      expect((error as RepairInvariantViolationError).violated).toBe("base_revision");
    }
  });

  it("AC3: rejects cross-shot without an upgrade path with cross-shot-without-upgrade", () => {
    const value = validContract();
    value["shot_scope"] = "cross-shot";

    const result = validateRepairInvariantContract(value);
    expect(result.valid).toBe(false);
    expect(result.violated).toBe("cross-shot-without-upgrade");

    try {
      assertRepairInvariantContract(value);
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(RepairInvariantViolationError);
      expect((error as RepairInvariantViolationError).violated).toBe("cross-shot-without-upgrade");
    }
  });

  it("AC4: rejects max_iterations zero or negative", () => {
    for (const bad of [0, -1]) {
      const value = validContract();
      value["iteration_policy"] = { max_iterations: bad, no_progress_detection: true };
      const result = validateRepairInvariantContract(value);
      expect(result.valid).toBe(false);
      expect(result.violated).toBe("iteration_policy");
    }
  });
});

describe("N07-01 violation identifier coverage (node §10)", () => {
  const cases: ReadonlyArray<readonly [string, () => unknown, string]> = [
    [
      "base_revision",
      () => {
        const value = validContract();
        delete value["base_revision"];
        return value;
      },
      "base_revision",
    ],
    [
      "predicted_diff",
      () => {
        const value = validContract();
        value["predicted_diff"] = [];
        return value;
      },
      "predicted_diff",
    ],
    [
      "rollback_point",
      () => {
        const value = validContract();
        value["rollback_point"] = { revision_handle: {}, created_at: "not-a-date" };
        return value;
      },
      "rollback_point",
    ],
    [
      "bounded",
      () => {
        const value = validContract();
        delete value["bounded"];
        return value;
      },
      "bounded",
    ],
    [
      "iteration_policy",
      () => {
        const value = validContract();
        value["iteration_policy"] = { max_iterations: 3, no_progress_detection: true };
        return value;
      },
      "iteration_policy",
    ],
    [
      "shot_scope",
      () => {
        const value = validContract();
        value["shot_scope"] = "global";
        return value;
      },
      "shot_scope",
    ],
    [
      "cross-shot-without-upgrade",
      () => {
        const value = validContract();
        value["shot_scope"] = "cross-shot";
        return value;
      },
      "cross-shot-without-upgrade",
    ],
    ["contract", () => 42, "contract"],
  ];

  for (const [name, make, expected] of cases) {
    it(`reports violated="${expected}" for the ${name} case`, () => {
      const value = make();
      const result = validateRepairInvariantContract(value);
      expect(result.valid).toBe(false);
      expect(result.violated).toBe(expected);

      try {
        assertRepairInvariantContract(value);
        expect.unreachable("should have thrown");
      } catch (error) {
        expect(error).toBeInstanceOf(RepairInvariantViolationError);
        const violation = error as RepairInvariantViolationError;
        expect(violation.violated).toBe(expected);
        expect(violation.issues.length).toBeGreaterThan(0);
        expect(violation.name).toBe("RepairInvariantViolationError");
      }
    });
  }
});

describe("N07-01 strict shape enforcement", () => {
  it("rejects an unknown extra top-level field", () => {
    const value = validContract();
    value["approved"] = true;
    const result = validateRepairInvariantContract(value);
    expect(result.valid).toBe(false);
  });

  it("rejects a non-boolean no_progress_detection and a false value (R6)", () => {
    for (const bad of [false, "yes"]) {
      const value = validContract();
      value["iteration_policy"] = { max_iterations: 2, no_progress_detection: bad };
      expect(validateRepairInvariantContract(value).valid).toBe(false);
    }
  });

  it("rejects a non-CAS revision id", () => {
    const value = validContract();
    value["base_revision"] = { project_id: "proj-1", revision_id: "rev-1" };
    expect(validateRepairInvariantContract(value).valid).toBe(false);
  });

  it("rejects a bad predicted_verifier_delta confidence", () => {
    const value = validContract();
    value["predicted_diff"] = [
      {
        shot_id: "shot-1",
        param_path: "time.durationInFrames",
        old_value: 60,
        new_value: 48,
        predicted_verifier_delta: { check_id: "D1", expected_confidence_after: "happy" },
      },
    ];
    const result = validateRepairInvariantContract(value);
    expect(result.valid).toBe(false);
    expect(result.violated).toBe("predicted_diff");
  });

  it("isRepairInvariantContract is false for non-contract inputs", () => {
    expect(isRepairInvariantContract(null)).toBe(false);
    expect(isRepairInvariantContract("contract")).toBe(false);
    expect(isRepairInvariantContract([])).toBe(false);
  });
});

describe("N07-01 AC5: INVARIANTS.md traceability", () => {
  const markdown = readFileSync(new URL("./INVARIANTS.md", import.meta.url), "utf8");

  it("maps all six invariants to 14-repair-safety.md §2.1~§2.7", () => {
    // §2.6 is the conditional human-acceptance mechanism (14 §2.8: 否); the six
    // unconditional ones are §2.1, §2.2, §2.3, §2.4, §2.5 and §2.7.
    for (const section of ["§2.1", "§2.2", "§2.3", "§2.4", "§2.5", "§2.7"]) {
      expect(markdown).toContain(section);
    }
    for (const field of REPAIR_INVARIANT_KEYS) {
      expect(markdown).toContain(field);
    }
    for (const frozen of ["R1", "R3", "R4", "R5", "R6", "R7"]) {
      expect(markdown).toContain(frozen);
    }
  });
});
