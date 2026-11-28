// FP48-production-component-wiring — effect-seam params canonicalization.
//
// Authority: ACR-FACTORY-FP48-001 §6 item 3; FP48 node §6 item 3, §10 item 4.
//
// The same invocation params supplied with a different JSON key order must
// resolve to the SAME normalized effect (and therefore the same pixels, the same
// composition-cache key and the same canonical params hash).
import { describe, expect, it } from "vitest";

import { CONTENT_COMPONENT_IDS } from "../frame-component/index.js";
import { createEffectModuleRegistry } from "./registry.js";
import { normalizeInvocation, resolveCapabilityEffects } from "./resolve.js";
import type { EffectModule } from "./contract.js";

/** A stand-in module that wires the six content families for `remotion`. */
const CONTENT_MODULE: EffectModule = {
  id: "test-content-module",
  bindingId: "remotion",
  capabilityIds: CONTENT_COMPONENT_IDS,
  materialize: (effects) => ({
    inputProps: { motionCapabilityEffects: effects.map((e) => ({ ...e })) },
  }),
};

describe("FP48 params canonicalization (key order is not semantic)", () => {
  it("normalizeInvocation canonicalizes a nested params key order", () => {
    const a = normalizeInvocation({
      capabilityId: "content.chart",
      version: "1",
      params: { width: 600, chartType: "bar", series: [{ name: "s", values: [1, 2] }], axis: { xLabel: "x", yLabel: "y" } },
    });
    const b = normalizeInvocation({
      capabilityId: "content.chart",
      version: "1",
      params: { axis: { yLabel: "y", xLabel: "x" }, series: [{ values: [1, 2], name: "s" }], chartType: "bar", width: 600 },
    });
    expect(JSON.stringify(a.params)).toBe(JSON.stringify(b.params));
  });

  it("two key orders produce the same canonical params hash and the same input props", () => {
    const registry = createEffectModuleRegistry([CONTENT_MODULE]);
    const base = {
      capabilityId: "content.code",
      version: "1",
      params: { width: 320, source: "a", language: "python" },
    };
    const reordered = {
      capabilityId: "content.code",
      version: "1",
      params: { language: "python", width: 320, source: "a" },
    };
    const one = resolveCapabilityEffects({ invocations: [base], bindingId: "remotion", registry });
    const two = resolveCapabilityEffects({ invocations: [reordered], bindingId: "remotion", registry });
    expect(one.capabilityParamsHashes).toEqual(two.capabilityParamsHashes);
    expect(one.inputProps).toEqual(two.inputProps);
  });
});
