// N06-06-verifier-test-harness — the N06 major-node end-to-end suite (node §10/§11).
//
// Runs the known-good / known-bad sample set through the real N06-01..N06-05
// implementations and asserts the classification outcome: fail-closed spec
// violations and the safety red line are rejected; advisory flags are recorded
// but never block; the intent whitelist is accounted for without altering raw
// evidence; a contact sheet can be generated and written back as registry
// evidence. Counts are reported raw, never as a bare "pass" (PROOF_PROTOCOL §4).

import { describe, expect, it } from "vitest";

import { CAS_REF_PATTERN } from "../../src/registry/index.js";
import { evaluateIntentGating, type IntentManifest } from "../../src/intent-manifest/index.js";
import { SAMPLE_CATEGORIES } from "./contract.js";
import { reportById, runSampleSuite } from "./runner.js";
import { VERIFIER_SAMPLE_SET } from "./samples.js";

const FPS_30 = { numerator: 30, denominator: 1 } as const;

const suite = runSampleSuite();

describe("N06-06 — sample suite classification (AC1)", () => {
  it("AC1: every sample matches its expected classification (raw counts)", () => {
    expect(suite.total).toBe(VERIFIER_SAMPLE_SET.length);
    expect(suite.passed).toBe(6);
    expect(suite.failed).toBe(0);
    // Raw-count form required by PROOF_PROTOCOL.md §4.
    expect(`${suite.passed} passed, ${suite.failed} failed`).toBe("6 passed, 0 failed");
    for (const report of suite.reports) {
      expect(report.matchesExpected, `${report.caseId}: ${JSON.stringify(report.mismatches)}`).toBe(
        true,
      );
    }
  });

  it("AC1: the sample set covers all six node §6 categories", () => {
    const categories = new Set(suite.reports.map((report) => report.category));
    for (const category of SAMPLE_CATEGORIES) {
      expect(categories.has(category), `missing category ${category}`).toBe(true);
    }
    expect(suite.reports).toHaveLength(SAMPLE_CATEGORIES.length);
  });
});

describe("N06-06 — known-good sample (AC1)", () => {
  const report = reportById(suite, "known-good-compliant-render");

  it("all fail-closed checks pass clean and every advisory check is clean", () => {
    expect(report?.blocked).toBe(false);
    for (const id of ["D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9", "M8", "M11"]) {
      const entry = report?.actualResults.find((candidate) => candidate.id === id);
      expect(entry?.gate, `${id} gate`).toBe("fail-closed");
      expect(entry?.confidence, `${id} confidence`).toBe("clean");
    }
    for (const id of ["D12", "D13", "M1", "M9", "P1", "P5", "P10"]) {
      const entry = report?.actualResults.find((candidate) => candidate.id === id);
      expect(entry?.gate, `${id} gate`).toBe("advisory");
      expect(entry?.confidence, `${id} confidence`).toBe("clean");
    }
  });

  it("registry entries expose raw confidence only — no derived approval field (AI-14)", () => {
    for (const entry of report?.actualResults ?? []) {
      expect(Object.keys(entry).sort()).toEqual(
        ["confidence", "evidence-ref", "gate", "id", "layer-tag", "measurement"].sort(),
      );
    }
  });
});

describe("N06-06 — known-bad spec sample (AC2)", () => {
  const report = reportById(suite, "known-bad-spec-resolution-mismatch");

  it("AC2: the D1 fail-closed spec violation is rejected and recorded raw", () => {
    expect(report?.blocked).toBe(true);
    expect(report?.blockingCheckIds).toContain("D1");
    const d1 = report?.actualResults.find((candidate) => candidate.id === "D1");
    expect(d1?.gate).toBe("fail-closed");
    expect(d1?.confidence).toBe("suspect");
  });

  it("AC2: the other fail-closed D-checks remain clean (only D1 blocks)", () => {
    for (const id of ["D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9"]) {
      const entry = report?.actualResults.find((candidate) => candidate.id === id);
      expect(entry?.confidence, `${id} confidence`).toBe("clean");
    }
  });
});

describe("N06-06 — known-bad safety sample (AC1)", () => {
  const report = reportById(suite, "known-bad-safety-photosensitivity");

  it("AC1: the M11 photosensitivity red line fails unconditionally", () => {
    expect(report?.blocked).toBe(true);
    expect(report?.blockingCheckIds).toContain("M11");
    const m11 = report?.actualResults.find((candidate) => candidate.id === "M11");
    expect(m11?.gate).toBe("fail-closed");
    expect(m11?.confidence).toBe("suspect");
  });

  it("AC1: no intent declaration can exempt M11 (holds/stylistic do not match)", () => {
    const m11 = report?.actualResults.find((candidate) => candidate.id === "M11");
    expect(m11).toBeDefined();
    const overBroad: IntentManifest = {
      holds: [{ startFrame: 0, endFrame: 60, reason: "whole render declared intentional" }],
      transitions: [],
      handoffs: [],
      stylistic: ["glitch"],
    };
    const gating = evaluateIntentGating({
      manifest: overBroad,
      frameRate: FPS_30,
      advisoryResults: [{ entry: m11!, frameRefs: [] }],
    });
    expect(gating.valid).toBe(true);
    expect(gating.decisions).toHaveLength(1);
    const decision = gating.decisions[0];
    expect(decision?.whitelistHit).toBe(false);
    expect(decision?.effectiveGate).toBe("fail-closed");
    expect(decision?.originalEntry).toBe(m11);
  });

  it("AC1: an explicit exemptChecks request naming M11 is rejected whole", () => {
    const overBroad: IntentManifest = {
      holds: [],
      transitions: [],
      handoffs: [],
      stylistic: [],
      exemptChecks: ["M11"],
    };
    const gating = evaluateIntentGating({
      manifest: overBroad,
      frameRate: FPS_30,
      advisoryResults: [],
    });
    expect(gating.valid).toBe(false);
    expect(gating.decisions).toHaveLength(0);
    expect(gating.errors.some((error) => error.code === "fail-closed-not-exemptible")).toBe(true);
  });
});

describe("N06-06 — advisory-not-blocking sample (AC3)", () => {
  const report = reportById(suite, "advisory-not-blocking");

  it("AC3: advisory flags are recorded but the run is not blocked", () => {
    expect(report?.blocked).toBe(false);
    expect(report?.blockingCheckIds).toHaveLength(0);

    const d12 = report?.actualResults.find((candidate) => candidate.id === "D12");
    expect(d12?.gate).toBe("advisory");
    expect(d12?.confidence).toBe("check");

    const m1 = report?.actualResults.find((candidate) => candidate.id === "M1");
    expect(m1?.gate).toBe("advisory");
    expect(m1?.confidence).toBe("suspect");

    const m9 = report?.actualResults.find((candidate) => candidate.id === "M9");
    expect(m9?.gate).toBe("advisory");
    expect(m9?.confidence).toBe("check");
  });

  it("AC3: no advisory measurement entry is ever fail-closed (AI-15)", () => {
    for (const entry of report?.actualResults ?? []) {
      if (entry.id === "M8" || entry.id === "M11") continue;
      if (entry["layer-tag"] === "motion" || entry["layer-tag"] === "perceptual") {
        expect(entry.gate, `${entry.id} gate`).toBe("advisory");
      }
    }
  });
});

describe("N06-06 — whitelist-hit sample (AC5)", () => {
  const report = reportById(suite, "whitelist-hit-intent-exemption");

  it("AC5: holds/transitions hit the advisory flags and are accounted as exempted", () => {
    expect(report?.blocked).toBe(false);
    const gating = report?.gating;
    expect(gating?.valid).toBe(true);

    const m1 = gating?.decisions.find((decision) => decision.checkId === "M1");
    expect(m1?.whitelistHit).toBe(true);
    expect(m1?.effectiveGate).toBe("exempted");
    expect(m1?.matchedIntents.length ?? 0).toBeGreaterThan(0);

    const m9 = gating?.decisions.find((decision) => decision.checkId === "M9");
    expect(m9?.whitelistHit).toBe(true);
    expect(m9?.effectiveGate).toBe("exempted");
    expect(m9?.matchedIntents.some((label) => label.startsWith("holds["))).toBe(true);
  });

  it("AC5: the exemption is annotated without overwriting the raw measurement", () => {
    const m1Entry = report?.actualResults.find((candidate) => candidate.id === "M1");
    const m9Entry = report?.actualResults.find((candidate) => candidate.id === "M9");
    expect(m1Entry?.confidence).toBe("suspect");
    expect(m1Entry?.gate).toBe("advisory");
    expect(m9Entry?.confidence).toBe("check");
    expect(m9Entry?.gate).toBe("advisory");

    const m1Decision = report?.gating?.decisions.find((decision) => decision.checkId === "M1");
    const m9Decision = report?.gating?.decisions.find((decision) => decision.checkId === "M9");
    expect(m1Decision?.originalEntry).toStrictEqual(m1Entry);
    expect(m9Decision?.originalEntry).toStrictEqual(m9Entry);
  });
});

describe("N06-06 — contact-sheet sample (AC4)", () => {
  const report = reportById(suite, "contact-sheet-from-suspects");

  it("AC4: a contact sheet is generated from N06-03 suspect evidence", () => {
    const sheet = report?.contactSheet;
    expect(sheet).toBeDefined();
    expect(CAS_REF_PATTERN.test(sheet?.imageRef ?? "")).toBe(true);
    expect(sheet?.evidenceRef.casRef).toBe(sheet?.imageRef);
    expect(sheet?.image.bytes.length ?? 0).toBeGreaterThan(8);
    expect(sheet?.image.bytes[0]).toBe(0x89); // PNG signature
    expect(sheet?.image.bytes[1]).toBe(0x50);
    expect(sheet?.frameLabels.some((label) => label.flagged)).toBe(true);
  });

  it("AC4: the generated sheet is written back to the registry as P11 evidence", () => {
    expect(report?.contactSheetRegistered).toBe(true);
    const p11 = report?.actualResults.find((candidate) => candidate.id === "P11");
    expect(p11).toBeDefined();
    expect(p11?.["layer-tag"]).toBe("perceptual");
    expect(p11?.gate).toBe("advisory");
    expect(p11?.["evidence-ref"].casRef).toBe(report?.contactSheet?.imageRef);
  });
});
