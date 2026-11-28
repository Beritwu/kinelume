// N08-01-tool-surface-schema-freeze — node §10 tests + §11 acceptance evidence,
// as narrowed by ACR-002 / N08-01-FIX-01.
//
// Covers: (1) per-tool JSON Schema structural self-check, (2) exact count 9,
// (3) renderer-name freeze, (4) `update_shot` merge semantics, (5) S3 retrieval
// regression, (6) absence of Runtime-less capabilities and of
// `create_shot.intent`. Also records a real "invocation + result" for
// representative tools (PROOF_PROTOCOL.md §3).

import { describe, expect, it } from "vitest";

import {
  BUILTIN_RECIPE_IDS,
  FORBIDDEN_FREE_PAYLOAD_TOOL_NAMES,
  FORBIDDEN_RENDERER_NAMES,
  FORBIDDEN_RENDERER_NAME_PATTERN,
  TOOL_SURFACE_SIZE,
} from "./contract.js";
import {
  assertToolSurfaceFrozen,
  getTool,
  inspectToolSurface,
  listTools,
  TOOL_DEFINITIONS,
  TOOL_GROUPS_LISTING,
  TOOL_NAMES,
  toolNamesInGroup,
  toolsListResponse,
} from "./registry.js";
import { collectSchemaStructureErrors, validateSchema } from "./schema-validator.js";

/** Tools withheld by ACR-002 because their capability family has no V1 Runtime. */
const WITHHELD_TOOL_NAMES = [
  "animate_transform",
  "animate_text",
  "animate_ui",
  "animate_character",
  "particle_field",
  "apply_effect",
  "compose_recipe",
] as const;

describe("§10.1 / AC1 — schema structural self-check + JSON round-trip", () => {
  it("every tool inputSchema is a well-formed JSON Schema instance", () => {
    for (const tool of TOOL_DEFINITIONS) {
      expect(collectSchemaStructureErrors(tool.inputSchema), tool.name).toEqual([]);
    }
  });

  it("every tool descriptor is pure JSON data (language-neutral)", () => {
    for (const tool of TOOL_DEFINITIONS) {
      const roundTripped: unknown = JSON.parse(JSON.stringify(tool));
      expect(roundTripped, tool.name).toEqual(tool);
    }
  });

  it("every tool is model-visible via _meta.ui.visibility", () => {
    for (const tool of TOOL_DEFINITIONS) {
      expect(tool._meta.ui.visibility, tool.name).toEqual(["model", "app"]);
    }
  });
});

describe("§10.2 / AC1 / S1 — exact frozen count", () => {
  it("TOOL_SURFACE_SIZE is 9", () => {
    expect(TOOL_SURFACE_SIZE).toBe(9);
  });

  it("tools/list returns exactly 9 tools with no duplicates", () => {
    const tools = listTools();
    expect(tools).toHaveLength(9);
    expect(new Set(TOOL_NAMES).size).toBe(9);
    expect(toolsListResponse().tools).toHaveLength(9);
  });

  it("the surface is exactly the 9 V1 capabilities, in order", () => {
    expect([...TOOL_NAMES]).toEqual([
      "create_shot",
      "update_shot",
      "list_shots",
      "set_time",
      "camera_move",
      "transition",
      "find_recipe",
      "validate",
      "render",
    ]);
  });

  it("group counts are A=4, B=2, C=1, D=2", () => {
    expect(toolNamesInGroup("project-lifecycle")).toHaveLength(4);
    expect(toolNamesInGroup("motion-primitive")).toHaveLength(2);
    expect(toolNamesInGroup("knowledge-recipe")).toHaveLength(1);
    expect(toolNamesInGroup("gate-render")).toHaveLength(2);
    expect(TOOL_GROUPS_LISTING.flatMap((g) => g.tools)).toHaveLength(9);
  });

  it("withholds every capability family without a V1 Runtime (ACR-002)", () => {
    for (const withheld of WITHHELD_TOOL_NAMES) {
      expect(TOOL_NAMES, withheld).not.toContain(withheld);
      expect(getTool(withheld)).toBeUndefined();
    }
  });

  it("inspectToolSurface / assertToolSurfaceFrozen report a frozen surface", () => {
    const report = inspectToolSurface();
    expect(report).toMatchObject({
      toolCount: 9,
      expectedCount: 9,
      countOk: true,
      unique: true,
      frozen: true,
    });
    expect(report.rendererNameViolations).toEqual([]);
    expect(report.freePayloadViolations).toEqual([]);
    expect(() => assertToolSurfaceFrozen()).not.toThrow();
  });

  it("detects a count regression", () => {
    const report = inspectToolSurface(TOOL_DEFINITIONS.slice(0, 8));
    expect(report.countOk).toBe(false);
    expect(report.frozen).toBe(false);
    expect(() => assertToolSurfaceFrozen(TOOL_DEFINITIONS.slice(0, 8))).toThrow(/count=8\/9/);
  });
});

describe("§10.3 / AC2 / S2 — renderer-name freeze", () => {
  it("no tool name contains any forbidden renderer name (case-insensitive)", () => {
    for (const name of TOOL_NAMES) {
      expect(FORBIDDEN_RENDERER_NAME_PATTERN.test(name), name).toBe(false);
    }
  });

  it("the forbidden list is the frozen nine-name set", () => {
    expect([...FORBIDDEN_RENDERER_NAMES]).toEqual([
      "remotion",
      "canvas",
      "skia",
      "ffmpeg",
      "hyperframes",
      "svg",
      "three",
      "blender",
      "manim",
    ]);
  });

  it("the renderer id is only an enum VALUE on render, never a tool name", () => {
    const render = getTool("render");
    expect(render).toBeDefined();
    const inputSchema = render?.inputSchema as {
      properties: Record<string, { enum?: readonly string[] }>;
    };
    expect(inputSchema.properties.renderer?.enum).toEqual(["remotion"]);
    expect(TOOL_NAMES).not.toContain("canvas");
    expect(TOOL_NAMES).not.toContain("remotion");
  });
});

describe("§10.4 / AC3/AC4 — update_shot merge semantics (remove_shot folded in)", () => {
  const schema = (() => {
    const tool = getTool("update_shot");
    if (tool === undefined) {
      throw new Error("update_shot missing from frozen surface");
    }
    return tool.inputSchema;
  })();

  it("accepts op=patch with a patch, and op=remove without one", () => {
    expect(validateSchema(schema, { shotId: "s1", patch: { order: 1 } }).valid).toBe(true);
    expect(validateSchema(schema, { shotId: "s1", op: "patch", patch: { order: 1 } }).valid).toBe(
      true,
    );
    expect(validateSchema(schema, { shotId: "s1", op: "remove" }).valid).toBe(true);
  });

  it("rejects op=remove carrying a patch (AC4)", () => {
    const result = validateSchema(schema, { shotId: "s1", op: "remove", patch: { order: 1 } });
    expect(result.valid).toBe(false);
  });

  it("requires patch when op is absent or patch (default is patch)", () => {
    expect(validateSchema(schema, { shotId: "s1" }).valid).toBe(false);
    expect(validateSchema(schema, { shotId: "s1", op: "patch" }).valid).toBe(false);
  });

  it("there is no standalone remove_shot tool", () => {
    expect(TOOL_NAMES).not.toContain("remove_shot");
  });
});

describe("§10.5 / AC5/AC6 / S3/S4 — retrieval-only L3 and no free-payload entry", () => {
  it("group C is exactly find_recipe, and no recipe is a tool", () => {
    expect(toolNamesInGroup("knowledge-recipe")).toEqual(["find_recipe"]);
    for (const recipeId of BUILTIN_RECIPE_IDS) {
      expect(TOOL_NAMES).not.toContain(recipeId);
    }
  });

  it("no un-typed free-payload tool exists (AC5)", () => {
    for (const forbidden of FORBIDDEN_FREE_PAYLOAD_TOOL_NAMES) {
      expect(TOOL_NAMES).not.toContain(forbidden);
    }
    expect(TOOL_NAMES.some((name) => name.includes("."))).toBe(false);
  });

  it("create_shot does not advertise an intent field (ACR-002)", () => {
    const schema = getTool("create_shot")?.inputSchema as {
      properties: Record<string, unknown>;
    };
    expect(schema.properties.intent).toBeUndefined();
    expect(validateSchema(schema, { durationFrames: 60, intent: "hero" }).valid).toBe(false);
  });

  it("the surface has no Runtime-less composition tool (ACR-002)", () => {
    expect(TOOL_NAMES).not.toContain("compose_recipe");
    expect(toolNamesInGroup("knowledge-recipe")).not.toContain("compose_recipe");
  });
});

describe("representative invocation + result (PROOF_PROTOCOL.md §3)", () => {
  it("create_shot accepts {durationFrames:60} and rejects 0", () => {
    const schema = getTool("create_shot")?.inputSchema;
    expect(validateSchema(schema, { durationFrames: 60, order: 0 }).valid).toBe(true);
    expect(validateSchema(schema, { durationFrames: 0 }).valid).toBe(false);
  });

  it("camera_move rejects an illegal direction", () => {
    const schema = getTool("camera_move")?.inputSchema;
    expect(validateSchema(schema, { direction: "push", durationFrames: 30 }).valid).toBe(true);
    expect(validateSchema(schema, { direction: "zoom", durationFrames: 30 }).valid).toBe(false);
  });

  it("render requires mode in {preview,export}", () => {
    const schema = getTool("render")?.inputSchema;
    expect(validateSchema(schema, { targetRef: "shot:s1", mode: "export" }).valid).toBe(true);
    expect(validateSchema(schema, { targetRef: "shot:s1", mode: "final" }).valid).toBe(false);
  });
});
