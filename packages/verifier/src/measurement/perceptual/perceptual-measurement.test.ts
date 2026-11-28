// N06-03-motion-qa-measurement-layer — Perceptual layer tests (node §10/§11).
//
// P1/P2/P3 refuse a non-`reference_eligible` input with `confidence=n/a`
// (ARCHITECTURE.md §7-7); P1 on an eligible identical input is clean; P5/P10 have
// known-good/known-bad samples; and a regression test pins `gate=advisory`.

import { describe, expect, it } from "vitest";

import { createCheckRegistry, validateCheckRegistryEntry } from "../../registry/index.js";
import { evaluatePerceptualMeasurement, registerPerceptualMeasurement } from "./run.js";
import type { PerceptualMeasurementFacts, PerceptualMeasurementResult } from "./contract.js";

const HASH = `sha256:${"b".repeat(64)}`;

function facts(overrides: Partial<PerceptualMeasurementFacts> = {}): PerceptualMeasurementFacts {
  return {
    referenceEligible: true,
    referenceHashes: null,
    candidateHashes: null,
    psnrSamples: null,
    ssimVmafSamples: null,
    lumaSpread: null,
    audioCues: null,
    ...overrides,
  };
}

function run(overrides: Partial<PerceptualMeasurementFacts> = {}) {
  return evaluatePerceptualMeasurement({
    renderedArtifactRef: { casRef: HASH },
    facts: facts(overrides),
  });
}

function byId(runValue: ReturnType<typeof run>, id: PerceptualMeasurementResult["checkId"]) {
  const found = runValue.results.find((result) => result.checkId === id);
  if (found === undefined) {
    throw new Error(`missing result ${id}`);
  }
  return found;
}

describe("N06-03 perceptual — P1 exact hash regression", () => {
  it("refuses a non-reference-eligible input with confidence=n/a", () => {
    const result = byId(
      run({
        referenceEligible: false,
        referenceHashes: ["h0", "h1"],
        candidateHashes: ["h0", "h1"],
      }),
      "P1",
    );
    expect(result.confidence).toBe("n/a");
    expect(result.referenceEligible).toBe(false);
    expect(result.diagnostic.code).toBe("P1_NOT_REFERENCE_ELIGIBLE");
    expect(result.entry.gate).toBe("advisory");
  });

  it("is clean on an eligible input whose hashes match exactly", () => {
    const result = byId(
      run({
        referenceEligible: true,
        referenceHashes: ["h0", "h1"],
        candidateHashes: ["h0", "h1"],
      }),
      "P1",
    );
    expect(result.confidence).toBe("clean");
    expect(result.referenceEligible).toBe(true);
    expect(result.entry.gate).toBe("advisory");
  });

  it("is suspect on an eligible input with a mismatched frame", () => {
    const result = byId(
      run({
        referenceEligible: true,
        referenceHashes: ["h0", "h1"],
        candidateHashes: ["h0", "hX"],
      }),
      "P1",
    );
    expect(result.confidence).toBe("suspect");
    expect(result.frameRefs).toEqual([1]);
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 perceptual — P2 PSNR", () => {
  it("refuses a non-reference-eligible input", () => {
    const result = byId(
      run({ referenceEligible: false, psnrSamples: [{ frame: 0, psnrDb: 40 }] }),
      "P2",
    );
    expect(result.confidence).toBe("n/a");
    expect(result.referenceEligible).toBe(false);
  });

  it("is clean above threshold and suspect below it", () => {
    expect(
      byId(
        run({
          psnrSamples: [
            { frame: 0, psnrDb: 40 },
            { frame: 1, psnrDb: 35 },
          ],
        }),
        "P2",
      ).confidence,
    ).toBe("clean");
    const result = byId(run({ psnrSamples: [{ frame: 0, psnrDb: 20 }] }), "P2");
    expect(result.confidence).toBe("suspect");
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 perceptual — P3 SSIM/VMAF", () => {
  it("refuses a non-reference-eligible input", () => {
    const result = byId(
      run({ referenceEligible: false, ssimVmafSamples: [{ frame: 0, ssim: 0.99 }] }),
      "P3",
    );
    expect(result.confidence).toBe("n/a");
    expect(result.referenceEligible).toBe(false);
    expect(result.diagnostic.code).toBe("P3_NOT_REFERENCE_ELIGIBLE");
  });

  it("is clean above thresholds and suspect below them", () => {
    expect(
      byId(run({ ssimVmafSamples: [{ frame: 0, ssim: 0.99, vmaf: 95 }] }), "P3").confidence,
    ).toBe("clean");
    const result = byId(run({ ssimVmafSamples: [{ frame: 0, ssim: 0.8 }] }), "P3");
    expect(result.confidence).toBe("suspect");
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 perceptual — P5 luma consistency", () => {
  it("is clean within the spread and check above it", () => {
    expect(byId(run({ lumaSpread: 0.1 }), "P5").confidence).toBe("clean");
    const result = byId(run({ lumaSpread: 0.25 }), "P5");
    expect(result.confidence).toBe("check");
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 perceptual — P10 SFX presence/masking", () => {
  it("is clean when all cues are present and unmasked, check otherwise", () => {
    expect(
      byId(run({ audioCues: [{ frame: 0, peakDb: -10, masked: false }] }), "P10").confidence,
    ).toBe("clean");

    const masked = byId(run({ audioCues: [{ frame: 0, peakDb: -10, masked: true }] }), "P10");
    expect(masked.confidence).toBe("check");
    expect(masked.entry.gate).toBe("advisory");

    const missing = byId(run({ audioCues: [{ frame: 3, peakDb: -60, masked: false }] }), "P10");
    expect(missing.confidence).toBe("check");
  });
});

describe("N06-03 perceptual — registry integration and gate regression", () => {
  it("registers all five P checks as advisory program entries", () => {
    const registry = createCheckRegistry();
    const result = run({
      referenceHashes: ["h0"],
      candidateHashes: ["h0"],
      psnrSamples: [{ frame: 0, psnrDb: 40 }],
      ssimVmafSamples: [{ frame: 0, ssim: 0.99, vmaf: 95 }],
      lumaSpread: 0.1,
      audioCues: [{ frame: 0, peakDb: -10, masked: false }],
    });
    const registration = registerPerceptualMeasurement(registry, result);
    expect(registration.valid).toBe(true);
    expect(registry.size).toBe(5);
    const perceptual = registry.query({ layerTag: "perceptual" });
    expect(perceptual).toHaveLength(5);
    expect(perceptual.every((entry) => entry.gate === "advisory")).toBe(true);
    expect(perceptual.every((entry) => entry.measurement === "program")).toBe(true);
    expect(perceptual.every((entry) => validateCheckRegistryEntry(entry).valid)).toBe(true);
  });

  it("never emits gate=fail-closed for any P result", () => {
    const result = run({
      referenceHashes: ["h0"],
      candidateHashes: ["hX"],
      psnrSamples: [{ frame: 0, psnrDb: 10 }],
      ssimVmafSamples: [{ frame: 0, ssim: 0.5, vmaf: 30 }],
      lumaSpread: 0.9,
      audioCues: [{ frame: 0, peakDb: -60, masked: true }],
    });
    expect(result.results.map((r) => r.entry.gate).every((gate) => gate === "advisory")).toBe(true);
  });
});
