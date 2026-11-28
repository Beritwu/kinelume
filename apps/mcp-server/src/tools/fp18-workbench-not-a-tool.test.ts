// FP18-mcp-app-workbench-ui — the frozen tool surface stays nine (default suite).
//
// Authority: ACR-FACTORY-FP18-001 §6 item 4 and the FP01 tool-surface procedure. The
// Workbench operations (getProjection/switchRevision/adjustParameter) are app-only; they
// are NOT tools. This test pins that the model-visible surface is still exactly the
// frozen nine and names none of them.
import { describe, expect, it } from "vitest";

import { WORKBENCH_OPERATION_METHODS, WORKBENCH_METHOD_SET } from "@motion/mcp-app";

import { TOOL_NAMES, listTools } from "./registry.js";

describe("FP18 — the Workbench adds no model-visible tool", () => {
  it("TOOL_NAMES is exactly nine and contains no Workbench operation name", () => {
    expect(TOOL_NAMES).toHaveLength(9);
    for (const name of TOOL_NAMES) {
      expect(WORKBENCH_METHOD_SET).not.toContain(name);
      expect(name.startsWith("ui/")).toBe(false);
    }
    expect(TOOL_NAMES).not.toContain("getProjection");
    expect(TOOL_NAMES).not.toContain("switchRevision");
    expect(TOOL_NAMES).not.toContain("adjustParameter");
  });

  it("the Workbench methods are non-tools/call ui/* methods", () => {
    expect(Object.values(WORKBENCH_OPERATION_METHODS)).toEqual([
      "ui/get-projection",
      "ui/switch-revision",
      "ui/adjust-parameter",
    ]);
    expect(listTools()).toHaveLength(9);
  });
});
