// N06-02-deterministic-delivery-qa-gate — D1-D13 tests (node §10/§11).
//
// known-good / known-bad classification, gate-strength switching for D10/D11,
// and the contractual advisory-only behavior of D12/D13.

import { describe, expect, it } from "vitest";

import { createCheckRegistry } from "../../registry/index.js";
import { evaluateAndRegisterDeliveryGate, evaluateDeliveryContainer } from "./gate.js";
import type { DeliveryArtifactFacts, DeliveryGateInput, DeliveryGateResult } from "./contract.js";

const GOOD_HASH = `sha256:${"a".repeat(64)}`;

function goodFacts(overrides: Partial<DeliveryArtifactFacts> = {}): DeliveryArtifactFacts {
  return {
    width: 1920,
    height: 1080,
    frameRate: { numerator: 30, denominator: 1 },
    frameCount: 300,
    video: { codec: "h264", profile: "High", pixFmt: "yuv420p" },
    audioTracks: [{ codec: "aac", sampleRate: 48000, channels: 2 }],
    durationSeconds: 10,
    videoDurationSeconds: 10,
    audioDurationSeconds: 10,
    integrity: { readable: true, sizeBytes: 1000, contentHash: GOOD_HASH },
    loudnessLufs: -14,
    truePeakDbtp: -1.5,
    silenceSegments: [],
    blackSegments: [],
    maskingWarnings: [],
    ...overrides,
  };
}

function goodInput(overrides: Partial<DeliveryGateInput> = {}): DeliveryGateInput {
  return {
    renderedArtifactRef: { casRef: GOOD_HASH },
    expectedSpec: {
      width: 1920,
      height: 1080,
      frameRate: { numerator: 30, denominator: 1 },
      frameCount: 300,
      video: { codec: "h264", profile: "High", pixFmt: "yuv420p" },
      audio: { required: true, expectedTrackCount: 1 },
      durationSeconds: 10,
      expectedContentHash: GOOD_HASH,
    },
    facts: goodFacts(),
    ...overrides,
  };
}

function resultById(results: readonly DeliveryGateResult[], id: string): DeliveryGateResult {
  const found = results.find((result) => result.checkId === id);
  if (found === undefined) {
    throw new Error(`missing result ${id}`);
  }
  return found;
}

describe("N06-02 delivery-container gate — known-good D1-D9", () => {
  it("classifies an on-spec artifact as clean fail-closed PASS for D1-D9", () => {
    const run = evaluateDeliveryContainer(goodInput());
    for (const id of ["D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8", "D9"]) {
      const result = resultById(run.results, id);
      expect(result.entry.gate, id).toBe("fail-closed");
      expect(result.entry.measurement, id).toBe("program");
      expect(result.entry["layer-tag"], id).toBe("delivery-container");
      expect(result.verdict, id).toBe("pass");
      expect(result.confidence, id).toBe("clean");
    }
    expect(run.verdict).toBe("pass");
    expect(run.blockedBy).toEqual([]);
  });
});

describe("N06-02 delivery-container gate — known-bad D1-D9", () => {
  const cases: readonly {
    readonly id: string;
    readonly input: DeliveryGateInput;
    readonly errorClass: string;
  }[] = [
    {
      id: "D1",
      input: goodInput({ facts: goodFacts({ width: 1280 }) }),
      errorClass: "render-deviation",
    },
    {
      id: "D2",
      input: goodInput({ facts: goodFacts({ frameRate: { numerator: 24, denominator: 1 } }) }),
      errorClass: "render-deviation",
    },
    {
      id: "D3",
      input: goodInput({ facts: goodFacts({ frameCount: 299 }) }),
      errorClass: "render-deviation",
    },
    {
      id: "D4",
      input: goodInput({ facts: goodFacts({ video: { codec: "vp9" } }) }),
      errorClass: "render-deviation",
    },
    {
      id: "D5",
      input: goodInput({ facts: goodFacts({ audioTracks: [] }) }),
      errorClass: "render-deviation",
    },
    {
      id: "D6",
      input: goodInput({ facts: goodFacts({ durationSeconds: 10.2 }) }),
      errorClass: "render-deviation",
    },
    {
      id: "D7",
      input: goodInput({ facts: goodFacts({ audioDurationSeconds: 10.5 }) }),
      errorClass: "render-deviation",
    },
    {
      id: "D8",
      input: goodInput({
        facts: goodFacts({
          integrity: { readable: false, sizeBytes: 1000, contentHash: GOOD_HASH },
        }),
      }),
      errorClass: "render-deviation",
    },
    {
      id: "D9",
      input: goodInput({
        facts: goodFacts({
          integrity: { readable: true, sizeBytes: 1000, contentHash: `sha256:${"b".repeat(64)}` },
        }),
      }),
      errorClass: "render-deviation",
    },
  ];

  for (const testCase of cases) {
    it(`fails ${testCase.id} fail-closed with the right error class`, () => {
      const run = evaluateDeliveryContainer(testCase.input);
      const result = resultById(run.results, testCase.id);
      expect(result.entry.gate).toBe("fail-closed");
      expect(result.verdict).toBe("fail");
      expect(result.confidence).toBe("suspect");
      expect(result.errorClass).toBe(testCase.errorClass);
      expect(run.verdict).toBe("fail");
      expect(run.blockedBy).toContain(testCase.id);
    });
  }
});

describe("N06-02 delivery-container gate — D6 spec-contradiction vs render-deviation", () => {
  it("classifies an internally contradictory spec as spec-contradiction", () => {
    const base = goodInput();
    const input: DeliveryGateInput = {
      ...base,
      expectedSpec: { ...base.expectedSpec, durationSeconds: 12 }, // frameCount/frameRate imply 10s
    };
    const result = resultById(evaluateDeliveryContainer(input).results, "D6");
    expect(result.verdict).toBe("fail");
    expect(result.errorClass).toBe("spec-contradiction");
  });
});

describe("N06-02 delivery-container gate — D10/D11 gate strength switching", () => {
  it("keeps D10/D11 advisory and non-blocking without a target platform profile", () => {
    const run = evaluateDeliveryContainer(goodInput());
    for (const id of ["D10", "D11"]) {
      const result = resultById(run.results, id);
      expect(result.entry.gate, id).toBe("advisory");
      expect(result.verdict, id).toBe("pass");
    }
    expect(run.verdict).toBe("pass");
    expect(run.blockedBy).not.toContain("D10");
    expect(run.blockedBy).not.toContain("D11");
  });

  it("fails D10/D11 fail-closed when a target platform profile is supplied and violated", () => {
    const input = goodInput({
      facts: goodFacts({ loudnessLufs: -20, truePeakDbtp: -0.5 }),
      targetPlatformProfile: {
        id: "tiktok",
        loudness: { targetLufs: -14, toleranceLu: 1 },
        truePeak: { maxDbtp: -1.5 },
      },
    });
    const run = evaluateDeliveryContainer(input);
    const d10 = resultById(run.results, "D10");
    const d11 = resultById(run.results, "D11");
    expect(d10.entry.gate).toBe("fail-closed");
    expect(d10.verdict).toBe("fail");
    expect(d10.errorClass).toBe("render-deviation");
    expect(d11.entry.gate).toBe("fail-closed");
    expect(d11.verdict).toBe("fail");
    expect(run.blockedBy).toContain("D10");
    expect(run.blockedBy).toContain("D11");
  });

  it("passes D10/D11 fail-closed when the profile targets are met", () => {
    const run = evaluateDeliveryContainer(
      goodInput({
        targetPlatformProfile: {
          id: "tiktok",
          loudness: { targetLufs: -14, toleranceLu: 1 },
          truePeak: { maxDbtp: -1.5 },
        },
      }),
    );
    expect(resultById(run.results, "D10").entry.gate).toBe("fail-closed");
    expect(resultById(run.results, "D10").verdict).toBe("pass");
    expect(resultById(run.results, "D11").entry.gate).toBe("fail-closed");
    expect(resultById(run.results, "D11").verdict).toBe("pass");
  });
});

describe("N06-02 delivery-container gate — D12/D13 are advisory-only", () => {
  it("records black/silence segments but never gates, even when the threshold triggers", () => {
    const run = evaluateDeliveryContainer(
      goodInput({
        facts: goodFacts({
          blackSegments: [{ startSeconds: 0, endSeconds: 1 }],
          silenceSegments: [{ startSeconds: 5, endSeconds: 6 }],
          maskingWarnings: ["under_mix_lu=9"],
        }),
      }),
    );
    const d12 = resultById(run.results, "D12");
    const d13 = resultById(run.results, "D13");
    expect(d12.entry.gate).toBe("advisory");
    expect(d12.confidence).toBe("check");
    expect(d12.verdict).toBe("pass");
    expect(d13.entry.gate).toBe("advisory");
    expect(d13.confidence).toBe("check");
    expect(d13.verdict).toBe("pass");
    expect(run.verdict).toBe("pass");
    expect(run.blockedBy).toEqual([]);
  });
});

describe("FP51 delivery-container gate — an unmeasured fact is never clean", () => {
  it("D12: null silence (with measured-empty black) is not-applicable D12_UNMEASURED", () => {
    const run = evaluateDeliveryContainer(
      goodInput({ facts: goodFacts({ silenceSegments: null, blackSegments: [] }) }),
    );
    const d12 = resultById(run.results, "D12");
    expect(d12.verdict).toBe("not-applicable");
    expect(d12.confidence).toBe("n/a");
    expect(d12.entry.gate).toBe("advisory");
    expect(d12.diagnostic.code).toBe("D12_UNMEASURED");
  });

  it("D12: both arrays measured empty is D12_OK", () => {
    const run = evaluateDeliveryContainer(
      goodInput({ facts: goodFacts({ silenceSegments: [], blackSegments: [] }) }),
    );
    const d12 = resultById(run.results, "D12");
    expect(d12.verdict).toBe("pass");
    expect(d12.confidence).toBe("clean");
    expect(d12.diagnostic.code).toBe("D12_OK");
  });

  it("D12: a measured segment is reported even when the other array is unmeasured", () => {
    const run = evaluateDeliveryContainer(
      goodInput({
        facts: goodFacts({
          silenceSegments: null,
          blackSegments: [{ startSeconds: 0, endSeconds: 1 }],
        }),
      }),
    );
    const d12 = resultById(run.results, "D12");
    expect(d12.verdict).toBe("pass");
    expect(d12.confidence).toBe("check");
    expect(d12.diagnostic.code).toBe("D12_SEGMENTS_PRESENT");
  });

  it("D13: null maskingWarnings is not-applicable D13_UNMEASURED", () => {
    const run = evaluateDeliveryContainer(
      goodInput({ facts: goodFacts({ maskingWarnings: null }) }),
    );
    const d13 = resultById(run.results, "D13");
    expect(d13.verdict).toBe("not-applicable");
    expect(d13.confidence).toBe("n/a");
    expect(d13.diagnostic.code).toBe("D13_UNMEASURED");
  });

  it("D13: an empty measured array is D13_OK; a warning is D13_WARNINGS_PRESENT", () => {
    const ok = evaluateDeliveryContainer(
      goodInput({ facts: goodFacts({ maskingWarnings: [] }) }),
    );
    expect(resultById(ok.results, "D13").diagnostic.code).toBe("D13_OK");
    expect(resultById(ok.results, "D13").confidence).toBe("clean");
    const warned = evaluateDeliveryContainer(
      goodInput({ facts: goodFacts({ maskingWarnings: ["under_mix_lu=9"] }) }),
    );
    expect(resultById(warned.results, "D13").diagnostic.code).toBe("D13_WARNINGS_PRESENT");
    expect(resultById(warned.results, "D13").confidence).toBe("check");
  });

  it("property: with every nullable measurement member null, no D10-D13 check is clean", () => {
    const run = evaluateDeliveryContainer(
      goodInput({
        facts: goodFacts({
          loudnessLufs: null,
          truePeakDbtp: null,
          silenceSegments: null,
          blackSegments: null,
          maskingWarnings: null,
        }),
      }),
    );
    for (const id of ["D10", "D11", "D12", "D13"]) {
      expect(resultById(run.results, id).confidence, id).not.toBe("clean");
    }
  });
});

describe("N06-02 delivery-container gate — registry integration", () => {
  it("registers all D1-D13 entries through the N06-01 registry", () => {
    const registry = createCheckRegistry();
    const { run, registration } = evaluateAndRegisterDeliveryGate(goodInput(), registry);
    expect(registration.valid).toBe(true);
    expect(registry.size).toBe(13);
    expect(run.entries).toHaveLength(13);
    expect(registry.query({ layerTag: "delivery-container" })).toHaveLength(13);
    const failClosed = registry.query({ gate: "fail-closed" });
    // D1-D9 only, since no profile: D10-D13 are advisory.
    expect(failClosed.map((entry) => entry.id)).toEqual([
      "D1",
      "D2",
      "D3",
      "D4",
      "D5",
      "D6",
      "D7",
      "D8",
      "D9",
    ]);
  });
});
