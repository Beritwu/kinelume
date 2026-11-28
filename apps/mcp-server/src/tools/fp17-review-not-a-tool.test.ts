// FP17-independent-review-channel — the review channel is NOT a model-visible tool.
//
// Node §6/§8 and ACR-FACTORY-FP17-001 §6 item 4: `submitVisualFinding` is an
// internal Core operation; the frozen 9-tool surface is unchanged and no tool
// named for the review channel exists. This test pins that: the surface is
// exactly the frozen 9 tools and none of them is a review/finding tool.
import { describe, expect, it } from "vitest";

import { TOOL_SURFACE_SIZE } from "./contract.js";
import { TOOL_NAMES, listTools } from "./registry.js";

describe("FP17 — the review channel adds no model-visible tool", () => {
  it("keeps the frozen 9-tool surface", () => {
    expect(listTools()).toHaveLength(TOOL_SURFACE_SIZE);
    expect(TOOL_NAMES).toHaveLength(9);
  });

  it("exposes no review/finding tool name", () => {
    for (const name of TOOL_NAMES) {
      expect(name).not.toMatch(/review|finding|visual_finding|submit_visual/i);
    }
    expect(TOOL_NAMES).not.toContain("submitVisualFinding");
    expect(TOOL_NAMES).not.toContain("submit_visual_finding");
    expect(TOOL_NAMES).not.toContain("review_shot");
  });
});
