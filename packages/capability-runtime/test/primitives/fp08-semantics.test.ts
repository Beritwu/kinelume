// FP08-capability-measurable-semantics — unit tests for the new capability-layer
// contracts (ACR-FACTORY-FP08-001 §6 items 1, 3 and 4; node §10).
//
//   * assertion templates: coverage, variant-is-a-registry-enum, comparison;
//   * time rule: frame/second/shot-relative conversion, non-integral rejection,
//     shot-bounds rejection;
//   * parameter domain: optional/default + closed numeric range register and
//     validate; the illegal combinations are refused at registration.
import { beforeEach, describe, expect, it } from "vitest";

import type { PrimitiveDefinition } from "../../src/primitives/index.js";
import {
  BUILTIN_PRIMITIVES,
  CAPABILITY_ASSERTION_TEMPLATES,
  assertionAnchorFor,
  anchorSatisfied,
  getPrimitive,
  registerBuiltinPrimitives,
  registerPrimitives,
  resetPrimitiveRegistry,
  resolveFrameRange,
  secondsToFrames,
  validateFrameRangeAgainstShot,
  validatePrimitiveCall,
} from "../../src/primitives/index.js";

function asDefs(value: unknown): PrimitiveDefinition[] {
  return value as PrimitiveDefinition[];
}

describe("FP08 assertion templates", () => {
  beforeEach(() => {
    resetPrimitiveRegistry();
    expect(registerPrimitives(BUILTIN_PRIMITIVES).valid).toBe(true);
  });

  it("covers the two FP07-wired families and every variant is a registry enum value", () => {
    const covered = CAPABILITY_ASSERTION_TEMPLATES.map((t) => t.capabilityId).sort();
    expect(covered).toEqual(["camera.move", "transition"]);
    for (const template of CAPABILITY_ASSERTION_TEMPLATES) {
      const definition = getPrimitive(template.capabilityId);
      expect(definition?.version).toBe(template.familyVersion);
      const enumValues = definition?.parameters.flatMap((p) => p.enumValues ?? []) ?? [];
      for (const anchor of template.anchors) {
        expect(enumValues).toContain(anchor.variant);
      }
    }
  });

  it("declares a push and a pull scale floor and an orbit displacement floor", () => {
    const push = assertionAnchorFor("camera.move", "push");
    const pull = assertionAnchorFor("camera.move", "pull");
    const orbit = assertionAnchorFor("camera.move", "orbit");
    if (push === undefined || pull === undefined || orbit === undefined) {
      throw new Error("expected push/pull/orbit anchors to exist");
    }
    expect(push.anchor).toBe("scale-ratio");
    expect(pull.anchor).toBe("scale-ratio");
    expect(orbit.anchor).toBe("centroid-displacement-x-px");
    expect(anchorSatisfied(push, 1.5)).toBe(true);
    expect(anchorSatisfied(push, 1.05)).toBe(false);
    expect(anchorSatisfied(orbit, 40)).toBe(true);
    expect(anchorSatisfied(orbit, 5)).toBe(false);
  });
});

describe("FP08 time-domain rule (ACR-FACTORY-FP08-001 §6 item 3)", () => {
  it("maps a frame input to an absolute frame range", () => {
    const result = resolveFrameRange({ fps: 25, startFrame: 4, atFrame: 2, durationInFrames: 8 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.range.atFrame).toBe(6);
      expect(result.range.durationInFrames).toBe(8);
    }
  });

  it("maps an integral second input through the Shot fps", () => {
    expect(secondsToFrames(0.28, 25)).toEqual({ ok: true, frames: 7 });
    const result = resolveFrameRange({ fps: 25, atSeconds: 0.4, durationSeconds: 0.32 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.range.atFrame).toBe(10);
      expect(result.range.durationInFrames).toBe(8);
    }
  });

  it("rejects a non-integral second->frame conversion instead of rounding", () => {
    const converted = secondsToFrames(0.3, 25);
    expect(converted.ok).toBe(false);
    if (!converted.ok) {
      expect(converted.reason).toContain("not a whole frame");
    }
    const result = resolveFrameRange({ fps: 25, atSeconds: 0.3, durationInFrames: 8 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "atSeconds")).toBe(true);
    }
  });

  it("rejects a frame/second conflict, a missing duration and a fractional frame", () => {
    expect(resolveFrameRange({ fps: 25, atFrame: 1, atSeconds: 1, durationInFrames: 2 }).ok).toBe(false);
    expect(resolveFrameRange({ fps: 25, atFrame: 0 }).ok).toBe(false);
    expect(resolveFrameRange({ fps: 25, atFrame: 1.5, durationInFrames: 2 }).ok).toBe(false);
    expect(resolveFrameRange({ fps: 0, atFrame: 0, durationInFrames: 2 }).ok).toBe(false);
  });

  it("rejects a range that runs past the Shot", () => {
    expect(validateFrameRangeAgainstShot({ atFrame: 0, durationInFrames: 8 }, 8)).toEqual([]);
    const issues = validateFrameRangeAgainstShot({ atFrame: 4, durationInFrames: 8 }, 8);
    expect(issues.some((i) => i.path === "time")).toBe(true);
  });
});

describe("FP08 parameter-domain extension (ACR-FACTORY-FP08-001 §6 item 4)", () => {
  beforeEach(() => {
    resetPrimitiveRegistry();
  });

  it("an optional parameter may be omitted and a supplied value is range-checked", () => {
    const registered = registerPrimitives(
      asDefs([
        {
          id: "camera.move",
          version: "1.0.0",
          parameters: [
            { name: "direction", type: "enum", enumValues: ["push", "pull"] },
            { name: "durationInFrames", type: "number", unit: "frames" },
            { name: "amount", type: "number", optional: true, minimum: 0, maximum: 1 },
          ],
        },
      ]),
    );
    expect(registered.valid).toBe(true);
    expect(validatePrimitiveCall("camera.move", { direction: "push", durationInFrames: 8 }).valid).toBe(true);
    expect(validatePrimitiveCall("camera.move", { direction: "push", durationInFrames: 8, amount: 0.5 }).valid).toBe(true);
    const outOfRange = validatePrimitiveCall("camera.move", { direction: "push", durationInFrames: 8, amount: 2 });
    expect(outOfRange.valid).toBe(false);
    expect(outOfRange.issues.some((i) => i.path === "args.amount")).toBe(true);
  });

  it("refuses a default without optional, a default type mismatch and a reversed range", () => {
    const bad = registerPrimitives(
      asDefs([
        {
          id: "transition",
          version: "1.0.0",
          parameters: [
            { name: "style", type: "enum", enumValues: ["fade"], default: "fade" },
            { name: "durationInFrames", type: "number", unit: "frames", optional: true, default: "nope" },
            { name: "amount", type: "number", optional: true, minimum: 1, maximum: 0 },
          ],
        },
      ]),
    );
    expect(bad.valid).toBe(false);
    expect(bad.issues.some((i) => i.path.endsWith(".default"))).toBe(true);
    expect(bad.issues.some((i) => i.path.endsWith(".minimum"))).toBe(true);
  });
});

describe("FP08 built-in camera.move carries amount", () => {
  it("the built-in camera.move family declares amount as an optional ratio", () => {
    resetPrimitiveRegistry();
    expect(registerBuiltinPrimitives().valid).toBe(true);
    const definition = getPrimitive("camera.move");
    const amount = definition?.parameters.find((p) => p.name === "amount");
    expect(amount?.optional).toBe(true);
    expect(amount?.minimum).toBe(0);
    expect(amount?.maximum).toBe(1);
    expect(amount?.default).toBe(0.5);
  });
});
