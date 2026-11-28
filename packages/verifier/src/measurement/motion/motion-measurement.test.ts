// N06-03-motion-qa-measurement-layer — Motion layer tests (node §10/§11).
//
// Each M-check has a known-good (`clean`) and a known-bad (`suspect`/`check`)
// sample; M6 with no plan degrades to `confidence=n/a`; and a regression test
// pins `gate=advisory` for every entry so no measurement can become fail-closed.

import { describe, expect, it } from "vitest";

import { createCheckRegistry, validateCheckRegistryEntry } from "../../registry/index.js";
import { evaluateMotionMeasurement, registerMotionMeasurement } from "./run.js";
import type { MotionMeasurementFacts, MotionMeasurementResult, WordAnchor } from "./contract.js";

const HASH = `sha256:${"a".repeat(64)}`;
const FRAME_RATE = { numerator: 30, denominator: 1 } as const;
const CLEAN_SERIES = new Array<number>(16).fill(1);

function facts(overrides: Partial<MotionMeasurementFacts> = {}): MotionMeasurementFacts {
  return {
    motionSeries: CLEAN_SERIES,
    frameRate: FRAME_RATE,
    handoffs: [],
    staticSegments: [],
    sourceNoiseRatio: 0,
    wordAnchors: [],
    ...overrides,
  };
}

function run(overrides: Partial<MotionMeasurementFacts> = {}) {
  return evaluateMotionMeasurement({
    renderedArtifactRef: { casRef: HASH },
    facts: facts(overrides),
  });
}

function byId(runValue: ReturnType<typeof run>, id: MotionMeasurementResult["checkId"]) {
  const found = runValue.results.find((result) => result.checkId === id);
  if (found === undefined) {
    throw new Error(`missing result ${id}`);
  }
  return found;
}

describe("N06-03 motion — M1 POP", () => {
  it("is clean on a gentle series and suspect on a hard-cut spike", () => {
    expect(byId(run(), "M1").confidence).toBe("clean");

    const spiky = new Array<number>(16).fill(0.2);
    spiky[6] = 8;
    const result = byId(run({ motionSeries: spiky }), "M1");
    expect(result.confidence).toBe("suspect");
    expect(result.frameRefs).toContain(6);
    expect(result.entry.gate).toBe("advisory");
    expect(result.overlapHints).toEqual(["P6", "M11"]);
  });
});

describe("N06-03 motion — M2 STUTTER", () => {
  it("is clean on smooth motion and suspect on a freeze between moving frames", () => {
    expect(byId(run(), "M2").confidence).toBe("clean");

    const stutter = new Array<number>(16).fill(1);
    stutter[6] = 0.05;
    const result = byId(run({ motionSeries: stutter }), "M2");
    expect(result.confidence).toBe("suspect");
    expect(result.frameRefs).toContain(6);
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 motion — M3 HITCH", () => {
  it("is clean on uniform motion and suspect on a velocity collapse", () => {
    expect(byId(run(), "M3").confidence).toBe("clean");

    const hitch = new Array<number>(16).fill(3);
    hitch[6] = 1;
    const result = byId(run({ motionSeries: hitch }), "M3");
    expect(result.confidence).toBe("suspect");
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 motion — M4 JERK", () => {
  it("is clean on uniform motion and suspect on an un-eased snap", () => {
    expect(byId(run(), "M4").confidence).toBe("clean");

    const jerk = new Array<number>(16).fill(0.1);
    jerk[6] = 3;
    jerk[7] = 2;
    const result = byId(run({ motionSeries: jerk }), "M4");
    expect(result.confidence).toBe("suspect");
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 motion — M5 TELEPORT", () => {
  it("is clean on uniform motion and suspect on a local jump", () => {
    expect(byId(run(), "M5").confidence).toBe("clean");

    const teleport = new Array<number>(16).fill(0.3);
    teleport[6] = 6;
    const result = byId(run({ motionSeries: teleport }), "M5");
    expect(result.confidence).toBe("suspect");
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 motion — M6 HANDOFF-JUMP", () => {
  it("outputs confidence=n/a when no hand-offs plan is supplied", () => {
    const result = byId(run({ handoffs: null }), "M6");
    expect(result.confidence).toBe("n/a");
    expect(result.entry.confidence).toBe("n/a");
    expect(result.entry.gate).toBe("advisory");
    expect(result.numericEvidence.handoffPlanSupplied).toBe(0);
  });

  it("is clean with a plan that has no hand-offs and suspect on a jump at a declared hand-off", () => {
    expect(byId(run({ handoffs: [] }), "M6").confidence).toBe("clean");

    const handoff = new Array<number>(16).fill(0.1);
    handoff[6] = 6;
    const result = byId(run({ motionSeries: handoff, handoffs: [6] }), "M6");
    expect(result.confidence).toBe("suspect");
    expect(result.frameRefs).toContain(6);
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 motion — M7 roughness", () => {
  it("is clean on uniform motion and check on a rough series", () => {
    expect(byId(run(), "M7").confidence).toBe("clean");

    const rough = new Array<number>(12).fill(0);
    rough[6] = 50;
    const result = byId(run({ motionSeries: rough }), "M7");
    expect(result.confidence).toBe("check");
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 motion — M9 static segments", () => {
  it("is clean without a long static segment and check on a >=0.8s hold", () => {
    expect(byId(run({ staticSegments: [] }), "M9").confidence).toBe("clean");
    expect(
      byId(run({ staticSegments: [{ startSeconds: 0.5, endSeconds: 0.9 }] }), "M9").confidence,
    ).toBe("clean");

    const result = byId(run({ staticSegments: [{ startSeconds: 1, endSeconds: 2 }] }), "M9");
    expect(result.confidence).toBe("check");
    expect(result.entry.gate).toBe("advisory");
    expect(result.numericEvidence.longSegmentCount).toBe(1);
  });
});

describe("N06-03 motion — M10 temporal jitter", () => {
  it("is clean on a steady series and check on a jitter burst", () => {
    expect(byId(run(), "M10").confidence).toBe("clean");

    const jitter = new Array<number>(40).fill(1);
    for (let i = 20; i <= 25; i += 1) {
      jitter[i] = 10;
    }
    const flagged = byId(run({ motionSeries: jitter, sourceNoiseRatio: 0 }), "M10");
    expect(flagged.confidence).toBe("check");
    expect(flagged.entry.gate).toBe("advisory");
  });

  it("downgrades a noisy source to clean", () => {
    const jitter = new Array<number>(40).fill(1);
    for (let i = 20; i <= 25; i += 1) {
      jitter[i] = 10;
    }
    const result = byId(run({ motionSeries: jitter, sourceNoiseRatio: 0.9 }), "M10");
    expect(result.confidence).toBe("clean");
    expect(result.diagnostic.code).toBe("M10_NOISY_SOURCE_DOWNGRADED");
  });
});

describe("N06-03 motion — M12 word landing", () => {
  it("is clean on a well-landed anchor, suspect on a badly-landed one", () => {
    const good: WordAnchor[] = [
      { frame: 5, anchorSeconds: 0.2, wordStartSeconds: 0.22, shotOutSeconds: 1.5 },
    ];
    expect(byId(run({ wordAnchors: good }), "M12").confidence).toBe("clean");

    const bad: WordAnchor[] = [
      { frame: 10, anchorSeconds: 1, wordStartSeconds: 1.5, shotOutSeconds: 3 },
    ];
    const result = byId(run({ wordAnchors: bad }), "M12");
    expect(result.confidence).toBe("suspect");
    expect(result.frameRefs).toContain(10);
    expect(result.entry.gate).toBe("advisory");
  });
});

describe("N06-03 motion — registry integration and gate regression", () => {
  it("registers all ten M checks as advisory program entries", () => {
    const registry = createCheckRegistry();
    const result = run();
    const registration = registerMotionMeasurement(registry, result);
    expect(registration.valid).toBe(true);
    expect(registry.size).toBe(10);
    const motion = registry.query({ layerTag: "motion" });
    expect(motion).toHaveLength(10);
    expect(motion.every((entry) => entry.gate === "advisory")).toBe(true);
    expect(motion.every((entry) => entry.measurement === "program")).toBe(true);
    expect(motion.every((entry) => validateCheckRegistryEntry(entry).valid)).toBe(true);
  });

  it("never emits gate=fail-closed, even for a suspect result", () => {
    const spiky = new Array<number>(16).fill(0.2);
    spiky[6] = 8;
    const result = run({ motionSeries: spiky });
    const gates = result.results.map((r) => r.entry.gate);
    expect(gates.every((gate) => gate === "advisory")).toBe(true);
    expect(gates).not.toContain("fail-closed");
  });
});
