// FP08-capability-measurable-semantics — tool-surface / registry consistency
// (ACR-FACTORY-FP08-001 §6 item 2, MF002-10; node §10).
//
// The tool-surface enum and parameter set for each wired family MUST equal the
// registry-resolvable set (or an explicit mapping states each member's target);
// this suite enforces equality in both directions and fails on any unmapped
// member. It also proves the negative the node requires: a member the registry
// does not have (the removed `track`) is rejected AT THE TOOL BOUNDARY, not deep
// in the adapter.
import { listPrimitiveIds, registerBuiltinPrimitives } from "@motion/capability-runtime/primitives";
import { beforeAll, describe, expect, it } from "vitest";

import {
  CAPABILITY_TOOL_BINDINGS,
  checkCapabilityConsistency,
  checkFamilyBindingConsistency,
} from "./capability-consistency.js";
import type { ToolDescriptor } from "./contract.js";
import { getTool, listTools } from "./registry.js";
import { validateSchema } from "./schema-validator.js";

beforeAll(() => {
  if (listPrimitiveIds().length === 0) {
    registerBuiltinPrimitives();
  }
});

function cameraMoveSchema(): Record<string, unknown> {
  const tool = getTool("camera_move");
  if (tool === undefined) throw new Error("camera_move tool missing");
  return tool.inputSchema as Record<string, unknown>;
}

function properties(schema: Record<string, unknown>): Record<string, unknown> {
  return schema["properties"] as Record<string, unknown>;
}

/** A copy of a tool with `direction`'s enum replaced (for the negative tests). */
function withDirectionEnum(tool: ToolDescriptor, values: readonly string[]): ToolDescriptor {
  const schema = tool.inputSchema as Record<string, unknown>;
  const props = properties(schema);
  return {
    ...tool,
    inputSchema: {
      ...schema,
      properties: {
        ...props,
        direction: { ...(props["direction"] as Record<string, unknown>), enum: [...values] },
      },
    },
  };
}

/** A copy of a tool with an extra, unmapped input parameter (negative test). */
function withExtraParam(tool: ToolDescriptor, name: string): ToolDescriptor {
  const schema = tool.inputSchema as Record<string, unknown>;
  const props = properties(schema);
  return {
    ...tool,
    inputSchema: { ...schema, properties: { ...props, [name]: { type: "number" } } },
  };
}

describe("FP08 tool-surface / registry consistency", () => {
  it("the tool surface equals the registry-resolvable set in both directions", () => {
    expect(checkCapabilityConsistency()).toEqual([]);
  });

  it("camera_move.direction equals camera.move's registry enum and no longer carries `track`", () => {
    const direction = properties(cameraMoveSchema())["direction"] as { enum: readonly string[] };
    expect(direction.enum).toEqual(["push", "pull", "orbit", "dolly", "follow"]);
    expect(direction.enum).not.toContain("track");
  });

  it("camera_move.amount is a registered, closed-range ratio (0..1)", () => {
    const amount = properties(cameraMoveSchema())["amount"] as {
      minimum?: number;
      maximum?: number;
    };
    expect(amount.minimum).toBe(0);
    expect(amount.maximum).toBe(1);
  });

  it("negative: a schema-valid-but-unsupported member is rejected at the tool boundary", () => {
    // `track` is no longer in the schema, so a call naming it fails the tool's
    // own input validation (the gateway `invalid-arguments` boundary) BEFORE any
    // adapter/capability dispatch — it is not a latent deep failure.
    expect(validateSchema(cameraMoveSchema(), { direction: "track", durationFrames: 8 }).valid).toBe(
      false,
    );
    expect(validateSchema(cameraMoveSchema(), { direction: "push", durationFrames: 8 }).valid).toBe(
      true,
    );
  });

  it("negative: re-adding `track` to the tool enum breaks the consistency check", () => {
    const defs = listTools().map((tool) =>
      tool.name === "camera_move" ? withDirectionEnum(tool, ["push", "pull", "orbit", "dolly", "follow", "track"]) : tool,
    );
    const mismatches = checkCapabilityConsistency(defs, CAPABILITY_TOOL_BINDINGS);
    expect(mismatches.some((m) => m.includes("track"))).toBe(true);
  });

  it("negative: an unmapped tool parameter breaks the consistency check", () => {
    const defs = listTools().map((tool) =>
      tool.name === "camera_move" ? withExtraParam(tool, "wobble") : tool,
    );
    const mismatches = checkCapabilityConsistency(defs, CAPABILITY_TOOL_BINDINGS);
    expect(mismatches.some((m) => m.includes("wobble"))).toBe(true);
  });

  it("negative: a registry parameter with no tool source breaks the consistency check", () => {
    // Drop the `amount` mapping: the registry now has a member the tool cannot source.
    const binding = CAPABILITY_TOOL_BINDINGS.find((b) => b.capabilityId === "camera.move");
    if (binding === undefined) throw new Error("camera.move binding missing");
    const reduced = { ...binding, params: binding.params.filter((p) => p.toolParam !== "amount") };
    const mismatches = checkFamilyBindingConsistency(reduced, listTools());
    expect(mismatches.some((m) => m.includes("amount"))).toBe(true);
  });
});
