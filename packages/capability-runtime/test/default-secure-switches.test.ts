// N09-08-default-secure-switches-audit — I-14 default-value audit for
// @motion/capability-runtime (engine escape-hatch visibility).
//
// Node doc docs/construction/N09-security-hardening/N09-08-default-secure-switches-audit.md
// §10 Test 1: the escape-hatch registry is default-invisible (empty) and any
// registered entry is app-only. This file adds no switch (node §8).

import { describe, expect, it } from "vitest";

import {
  BUILTIN_ESCAPE_HATCHES,
  ESCAPE_HATCH_VISIBILITY,
  listEscapeHatches,
} from "../src/escape-hatch/index.js";

describe("I-1 — the engine escape-hatch registry defaults to empty/invisible", () => {
  it("no escape hatch is visible until an explicit validated registration", () => {
    expect(listEscapeHatches()).toEqual([]);
    expect(listEscapeHatches()).toHaveLength(0);
  });

  it("the builtin declaration is not auto-registered (single registration entry)", () => {
    const visible = listEscapeHatches().map((hatch) => hatch.operation);
    for (const builtin of BUILTIN_ESCAPE_HATCHES) {
      expect(visible).not.toContain(builtin.operation);
    }
  });

  it("every escape-hatch visibility is the app-only value (never model-visible)", () => {
    expect(ESCAPE_HATCH_VISIBILITY).toBe("app");
    for (const builtin of BUILTIN_ESCAPE_HATCHES) {
      expect(builtin.visibility).toBe("app");
    }
  });
});
