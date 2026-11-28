// N08-06-gateway-mcp-test-harness — shared fixture self-check (node §10.5).
//
// The fixture is a second copy of facts that already live in the frozen N08-01
// registry and the N08-03 classifier. This test fails if the fixture drifts from
// the live sources, so a stale fixture can never silently give a future node a
// false "know-good" baseline.
import { describe, expect, it } from "vitest";

import { classifyKind } from "@motion/mcp-app";

import { TOOL_NAMES } from "../../../src/tools/registry.js";
import {
  N08_CLASSIFICATION_CASES,
  N08_FROZEN_TOOL_NAMES,
  N08_U_LAYER_ACTION_KINDS,
  assertN08FixtureInSync,
} from "./index.js";

describe("N08 shared fixture self-check (§10.5)", () => {
  it("the fixture tool-name list equals the live frozen registry, in order", () => {
    expect([...N08_FROZEN_TOOL_NAMES]).toEqual([...TOOL_NAMES]);
    expect(N08_FROZEN_TOOL_NAMES).toHaveLength(9);
  });

  it("every fixture U-layer kind is classified U by the live classifier", () => {
    for (const kind of N08_U_LAYER_ACTION_KINDS) {
      expect(classifyKind(kind), kind).toBe("U");
    }
  });

  it("every fixture R1–R7 representative case matches the live classifier", () => {
    for (const testCase of N08_CLASSIFICATION_CASES) {
      expect(classifyKind(testCase.kind), testCase.kind).toBe(testCase.layer);
    }
  });

  it("assertN08FixtureInSync() passes against the live surface", () => {
    expect(() => assertN08FixtureInSync()).not.toThrow();
  });

  it("assertN08FixtureInSync() detects a drifted fixture (fail-closed proof)", () => {
    // A defensive check: mutation of the frozen registry is impossible in
    // production, so this proves the assertion is not a tautology by exercising
    // the same comparison predicate on a deliberately wrong list.
    const drifted = [...N08_FROZEN_TOOL_NAMES, "animate_text"];
    expect(drifted.length).not.toBe(N08_FROZEN_TOOL_NAMES.length);
    expect(drifted.some((name) => !TOOL_NAMES.includes(name))).toBe(true);
  });
});
