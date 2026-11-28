// FP17-independent-review-channel — Review Bundle + VisualFinding contract tests.
//
// Pure (no I/O): known-good / known-bad classification for the two frozen
// contracts (node §6 items 1-2), the evidence-only rule (vlm/human can never be
// fail-closed), and the CAS-lite handle / enum validation.
import { describe, expect, it } from "vitest";

import {
  CHECK_SOURCES,
  EVIDENCE_ONLY_MEASUREMENTS,
  REVIEW_CAS_REF_PATTERN,
  REVIEW_RULE_VERSION,
  isEvidenceOnlyMeasurement,
  validateReviewBundle,
  validateVisualFinding,
} from "./index.js";

const CAS = `sha256:${"a1b2c3d4".repeat(8)}`;
const CAS_OTHER = `sha256:${"f".repeat(64)}`;
const BASELINE = { project_id: "proj-fp17", revision_id: CAS };

const GOOD_BUNDLE = {
  bundleRef: CAS,
  evidenceRefs: [CAS_OTHER],
  baselineRevision: BASELINE,
  ruleVersion: REVIEW_RULE_VERSION,
};

const GOOD_FINDING = {
  baselineRevision: BASELINE,
  evidenceRefs: [CAS_OTHER],
  checkSource: "vlm",
  ruleVersion: REVIEW_RULE_VERSION,
};

describe("§10 Review Bundle — known-good accepted", () => {
  it("accepts a conformant bundle and reads it back frozen", () => {
    const result = validateReviewBundle(GOOD_BUNDLE);
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.bundle?.bundleRef).toBe(CAS);
    expect(Object.isFrozen(result.bundle)).toBe(true);
  });

  it("rejects a missing baseline revision and an empty evidence set", () => {
    const noBaseline = validateReviewBundle({ ...GOOD_BUNDLE, baselineRevision: undefined });
    expect(noBaseline.valid).toBe(false);
    expect(noBaseline.issues.map((i) => i.path)).toContain("bundle.baselineRevision");

    const noEvidence = validateReviewBundle({ ...GOOD_BUNDLE, evidenceRefs: [] });
    expect(noEvidence.valid).toBe(false);
    expect(noEvidence.issues.map((i) => i.path)).toContain("bundle.evidenceRefs");
  });

  it("rejects a malformed CAS handle and an unknown field", () => {
    expect(validateReviewBundle({ ...GOOD_BUNDLE, bundleRef: "not-a-handle" }).valid).toBe(false);
    const extra = validateReviewBundle({ ...GOOD_BUNDLE, approved: true });
    expect(extra.valid).toBe(false);
    expect(extra.issues.map((i) => i.path)).toContain("bundle.approved");
  });
});

describe("§10 VisualFinding — known-good accepted", () => {
  it("accepts the four frozen fields", () => {
    const result = validateVisualFinding(GOOD_FINDING);
    expect(result.valid).toBe(true);
    expect(result.finding?.checkSource).toBe("vlm");
    expect(result.finding?.ruleVersion).toBe(REVIEW_RULE_VERSION);
  });

  it("accepts an optional untrusted advice payload", () => {
    const result = validateVisualFinding({
      ...GOOD_FINDING,
      advice: {
        checkId: "P1",
        layerTag: "perceptual",
        gate: "advisory",
        confidence: "check",
        summary: "title overlaps the safe area",
        paramPath: "time.durationInFrames",
        correctedValue: 45,
      },
    });
    expect(result.valid).toBe(true);
    expect(result.finding?.advice?.paramPath).toBe("time.durationInFrames");
  });

  it("rejects an unknown checkSource, a bad revision handle and a non-object advice", () => {
    expect(validateVisualFinding({ ...GOOD_FINDING, checkSource: "robot" }).valid).toBe(false);
    expect(
      validateVisualFinding({ ...GOOD_FINDING, baselineRevision: { project_id: "p", revision_id: "x" } })
        .valid,
    ).toBe(false);
    expect(validateVisualFinding({ ...GOOD_FINDING, advice: 7 }).valid).toBe(false);
  });

  it("rejects an unknown advice field and an approval-smuggling field", () => {
    const unknown = validateVisualFinding({ ...GOOD_FINDING, advice: { zzz: 1 } });
    expect(unknown.valid).toBe(false);
    expect(unknown.issues.map((i) => i.path)).toContain("finding.advice.zzz");

    const approved = validateVisualFinding({ ...GOOD_FINDING, approved: true });
    expect(approved.valid).toBe(false);
  });
});

describe("§10 evidence-only rule (AI-14/AI-15)", () => {
  it("names vlm/human as the evidence-only measurements", () => {
    expect(EVIDENCE_ONLY_MEASUREMENTS).toEqual(["vlm", "human"]);
    expect(isEvidenceOnlyMeasurement("vlm")).toBe(true);
    expect(isEvidenceOnlyMeasurement("human")).toBe(true);
    expect(isEvidenceOnlyMeasurement("program")).toBe(false);
    expect(isEvidenceOnlyMeasurement("robot")).toBe(false);
  });

  it("reuses exactly the frozen AI-14 measurement vocabulary as checkSource", () => {
    expect(CHECK_SOURCES).toEqual(["program", "vlm", "human"]);
  });

  it("freezes the CAS-lite handle pattern", () => {
    expect(REVIEW_CAS_REF_PATTERN.source).toBe("^sha256:[0-9a-f]{64}$");
  });
});
