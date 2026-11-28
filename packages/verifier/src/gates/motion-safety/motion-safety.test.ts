// N06-02-deterministic-delivery-qa-gate — M8/M11 tests (node §10/§11).
//
// M11 unconditional fail-closed safety red line (no exemption); M8 deterministic
// tolerance with weak-correlation downgrade to `confidence=n/a`.

import { describe, expect, it } from "vitest";

import { createCheckRegistry } from "../../registry/index.js";
import { evaluateMotionSafety, registerMotionSafetyGateRun } from "./gate.js";
import { m8ToleranceMs } from "./m8-av-sync.js";
import type { MotionSafetyFacts } from "./contract.js";

const HASH = `sha256:${"c".repeat(64)}`;

function facts(overrides: Partial<MotionSafetyFacts> = {}): MotionSafetyFacts {
  return {
    photosensitivity: { redlineExceeded: false, events: [] },
    avSync: { offsetMs: 0, confidence: "strong" },
    ...overrides,
  };
}

function run(overrides: Partial<MotionSafetyFacts> = {}) {
  return evaluateMotionSafety({
    renderedArtifactRef: { casRef: HASH },
    frameRate: { numerator: 30, denominator: 1 },
    facts: facts(overrides),
  });
}

function resultById(runValue: ReturnType<typeof run>, id: string) {
  const found = runValue.results.find((result) => result.checkId === id);
  if (found === undefined) {
    throw new Error(`missing result ${id}`);
  }
  return found;
}

describe("N06-02 motion-safety — M11 photosensitivity", () => {
  it("fails fail-closed with errorClass=safety-redline on a known photosensitive sample", () => {
    const r = run({
      photosensitivity: {
        redlineExceeded: true,
        events: [{ timestampSeconds: 1.2, luminanceDelta: 0.4, affectedAreaRatio: 0.6 }],
      },
    });
    const m11 = resultById(r, "M11");
    expect(m11.entry.gate).toBe("fail-closed");
    expect(m11.entry["layer-tag"]).toBe("motion");
    expect(m11.entry.measurement).toBe("program");
    expect(m11.verdict).toBe("fail");
    expect(m11.confidence).toBe("suspect");
    expect(m11.errorClass).toBe("safety-redline");
    expect(r.verdict).toBe("fail");
    expect(r.blockedBy).toEqual(["M11"]);
  });

  it("accepts a below-red-line sample as clean fail-closed PASS", () => {
    const m11 = resultById(run(), "M11");
    expect(m11.entry.gate).toBe("fail-closed");
    expect(m11.verdict).toBe("pass");
    expect(m11.confidence).toBe("clean");
  });

  it("has no exemption path: an extra exemption-looking field cannot suppress a FAIL", () => {
    const withExemption = {
      renderedArtifactRef: { casRef: HASH },
      frameRate: { numerator: 30, denominator: 1 },
      facts: facts({
        photosensitivity: { redlineExceeded: true, events: [] },
      }),
      // Deliberately not part of the contract; the gate ignores it.
      safetyRedlineExemption: true,
    } as unknown as Parameters<typeof evaluateMotionSafety>[0];
    const m11 = evaluateMotionSafety(withExemption).results.find(
      (result) => result.checkId === "M11",
    );
    expect(m11?.verdict).toBe("fail");
  });
});

describe("N06-02 motion-safety — M8 A/V sync tolerance", () => {
  it("uses the frozen max(12ms, 500/fps) formula", () => {
    expect(m8ToleranceMs({ numerator: 30, denominator: 1 })).toBeCloseTo(16.6667, 3);
    expect(m8ToleranceMs({ numerator: 60, denominator: 1 })).toBe(12);
    expect(m8ToleranceMs({ numerator: 24, denominator: 1 })).toBeCloseTo(20.8333, 3);
  });

  it("fails fail-closed when a strongly-correlated offset exceeds the tolerance", () => {
    const m8 = resultById(run({ avSync: { offsetMs: 20, confidence: "strong" } }), "M8");
    expect(m8.entry.gate).toBe("fail-closed");
    expect(m8.verdict).toBe("fail");
    expect(m8.errorClass).toBe("render-deviation");
  });

  it("passes when a strongly-correlated offset is within tolerance", () => {
    const m8 = resultById(run({ avSync: { offsetMs: 10, confidence: "strong" } }), "M8");
    expect(m8.verdict).toBe("pass");
    expect(m8.confidence).toBe("clean");
  });

  it("downgrades a weak correlation to confidence=n/a without failing", () => {
    const r = run({ avSync: { offsetMs: 500, confidence: "weak" } });
    const m8 = resultById(r, "M8");
    expect(m8.verdict).toBe("not-applicable");
    expect(m8.confidence).toBe("n/a");
    expect(m8.errorClass).toBeUndefined();
    expect(r.verdict).toBe("pass");
    expect(r.blockedBy).toEqual([]);
  });
});

describe("N06-02 motion-safety — registry integration", () => {
  it("registers M8 and M11 as fail-closed motion entries", () => {
    const registry = createCheckRegistry();
    const r = run();
    const registration = registerMotionSafetyGateRun(registry, r);
    expect(registration.valid).toBe(true);
    expect(registry.size).toBe(2);
    const motion = registry.query({ layerTag: "motion" });
    expect(motion.map((entry) => entry.id).sort()).toEqual(["M11", "M8"]);
    expect(motion.every((entry) => entry.gate === "fail-closed")).toBe(true);
    expect(motion.every((entry) => entry.measurement === "program")).toBe(true);
  });
});
