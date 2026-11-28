// N08-02-gateway-command-translation — §10 tests 1/2/4/5 + AC1/AC2/AC5/AC6/AC7/AC8.
//
// Pure-translation tests: one positive case per frozen tool, purity/immutability,
// renderer-name neutrality, and the "no session shallow-merge" static scan. These
// tests never construct a facade — they assert the mapping alone.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { FORBIDDEN_RENDERER_NAMES } from "../../tools/contract.js";
import { TOOL_NAMES } from "../../tools/registry.js";
import { GatewayToolError } from "../errors.js";
import type { TranslationContext } from "./contract.js";
import {
  TRANSLATOR_TOOL_NAMES,
  translateCameraMove,
  translateCreateShot,
  translateFindRecipe,
  translateListShots,
  translateRender,
  translateSetTime,
  translateTool,
  translateTransition,
  translateUpdateShot,
  translateValidate,
} from "./translators.js";

const ctx: TranslationContext = {
  projectId: "proj-1",
  headRevisionId: "rev-1",
  currentShotId: "proj-1:shot-1",
};

/** ACR-002: tools withheld/deleted from the frozen surface must have no translator. */
const WITHHELD_TOOL_NAMES = [
  "animate_transform",
  "animate_text",
  "animate_ui",
  "animate_character",
  "particle_field",
  "apply_effect",
  "compose_recipe",
] as const;

describe("§10.1 / AC1 / AC6 — one translator per frozen tool", () => {
  it("the translator registry is exactly the 9 frozen tool names, in order", () => {
    expect([...TRANSLATOR_TOOL_NAMES]).toEqual([...TOOL_NAMES]);
    expect(TRANSLATOR_TOOL_NAMES).toHaveLength(9);
  });

  it("create_shot maps field-for-field and injects no Project field", () => {
    expect(translateCreateShot({ durationFrames: 30 })).toEqual({
      tool: "create_shot",
      operation: "createShot",
      input: { durationFrames: 30 },
    });
    expect(translateCreateShot({ durationFrames: 30, order: 2 })).toEqual({
      tool: "create_shot",
      operation: "createShot",
      input: { durationFrames: 30, order: 2 },
    });
  });

  it("update_shot maps patch and remove forms (including op=remove)", () => {
    expect(translateUpdateShot({ shotId: "s1", patch: { order: 3 } })).toEqual({
      tool: "update_shot",
      operation: "updateShot",
      input: { shotId: "s1", patch: { order: 3 } },
    });
    expect(translateUpdateShot({ shotId: "s1", op: "remove" })).toEqual({
      tool: "update_shot",
      operation: "updateShot",
      input: { shotId: "s1", op: "remove" },
    });
  });

  it("list_shots maps to the facade read query with no parameters", () => {
    expect(translateListShots({})).toEqual({
      tool: "list_shots",
      operation: "listShots",
      input: {},
    });
  });

  it("set_time maps to the U-layer facade cursor (not a Core Command)", () => {
    expect(translateSetTime({ shotId: "s1", frame: 12 })).toEqual({
      tool: "set_time",
      operation: "setTime",
      input: { shotId: "s1", frame: 12 },
    });
  });

  it("camera_move injects the session shot and forwards every other field", () => {
    expect(translateCameraMove({ direction: "push", durationFrames: 15 }, ctx)).toEqual({
      tool: "camera_move",
      operation: "cameraMove",
      input: { shotId: "proj-1:shot-1", direction: "push", durationFrames: 15 },
    });
    expect(
      translateCameraMove({ direction: "pull", durationFrames: 20, amount: 0.5, easing: "easeOut" }, ctx),
    ).toEqual({
      tool: "camera_move",
      operation: "cameraMove",
      input: {
        shotId: "proj-1:shot-1",
        direction: "pull",
        durationFrames: 20,
        amount: 0.5,
        easing: "easeOut",
      },
    });
  });

  it("transition injects the session shot and forwards kind/easing", () => {
    expect(translateTransition({ kind: "fade", durationFrames: 12 }, ctx)).toEqual({
      tool: "transition",
      operation: "transition",
      input: { shotId: "proj-1:shot-1", kind: "fade", durationFrames: 12 },
    });
  });

  it("find_recipe maps the free-text query", () => {
    expect(translateFindRecipe({ query: "title" })).toEqual({
      tool: "find_recipe",
      operation: "findRecipe",
      input: { query: "title" },
    });
  });

  it("validate forwards the opaque targetRef verbatim (no gateway parsing)", () => {
    expect(translateValidate({ targetRef: "artifact:sha256:abc" })).toEqual({
      tool: "validate",
      operation: "validateTarget",
      input: { targetRef: "artifact:sha256:abc" },
    });
  });

  it("render forwards targetRef/mode and keeps renderer absent when omitted (AC2)", () => {
    const bare = translateRender({ targetRef: "shot:s1", mode: "export" });
    expect(bare).toEqual({
      tool: "render",
      operation: "renderTarget",
      input: { targetRef: "shot:s1", mode: "export" },
    });
    expect("renderer" in bare.input).toBe(false);

    expect(translateRender({ targetRef: "shot:s1", mode: "preview", renderer: "canvas" })).toEqual({
      tool: "render",
      operation: "renderTarget",
      input: { targetRef: "shot:s1", mode: "preview", renderer: "canvas" },
    });
  });

  it("translateTool dispatches every frozen name to the same mapping", () => {
    expect(translateTool("create_shot", { durationFrames: 10 }, ctx)).toEqual(
      translateCreateShot({ durationFrames: 10 }),
    );
    expect(translateTool("camera_move", { direction: "push", durationFrames: 5 }, ctx)).toEqual(
      translateCameraMove({ direction: "push", durationFrames: 5 }, ctx),
    );
  });

  it("translators inject no Project truth (no projectId/headRevisionId keys)", () => {
    const invocations = [
      translateCreateShot({ durationFrames: 10 }),
      translateUpdateShot({ shotId: "s", patch: { order: 1 } }),
      translateListShots({}),
      translateSetTime({ shotId: "s", frame: 1 }),
      translateRender({ targetRef: "shot:s", mode: "export" }),
      translateValidate({ targetRef: "shot:s" }),
      translateFindRecipe({ query: "q" }),
    ];
    for (const invocation of invocations) {
      const input = invocation.input as Record<string, unknown>;
      expect("projectId" in input, invocation.tool).toBe(false);
      expect("headRevisionId" in input, invocation.tool).toBe(false);
    }
  });

  it("camera_move/transition fail a missing-current-shot session precondition", () => {
    const noShot: TranslationContext = { projectId: "proj-1", headRevisionId: "rev-1" };
    expect(() => translateCameraMove({ direction: "push", durationFrames: 5 }, noShot)).toThrow(
      GatewayToolError,
    );
    try {
      translateTransition({ kind: "fade", durationFrames: 5 }, noShot);
      throw new Error("expected a GatewayToolError");
    } catch (error) {
      expect((error as GatewayToolError).code).toBe("no-current-shot");
    }
  });

  it("has no translator for any ACR-002 withheld/deleted tool (AC6)", () => {
    for (const name of WITHHELD_TOOL_NAMES) {
      expect(TRANSLATOR_TOOL_NAMES, name).not.toContain(name);
      expect(() => translateTool(name, {}, ctx)).toThrow(GatewayToolError);
    }
    expect(() => translateTool("motion.execute", {}, ctx)).toThrow(GatewayToolError);
  });
});

describe("§10.2 — thin-forwarding invariance (purity / no hidden state)", () => {
  it("returns a deep-equal result for the same input on repeated calls", () => {
    const input = Object.freeze({ direction: "push", durationFrames: 15 });
    const first = translateCameraMove(input, ctx);
    const second = translateCameraMove(input, ctx);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
  });

  it("does not mutate a frozen input object", () => {
    const input = Object.freeze({ durationFrames: 30 });
    expect(() => translateCreateShot(input)).not.toThrow();
    expect(input).toEqual({ durationFrames: 30 });
  });
});

describe("§10.4 — renderer-name neutrality", () => {
  it("the render translation is identical regardless of any renderer name", () => {
    const withName = translateRender({ targetRef: "shot:s", mode: "export", renderer: "canvas" });
    expect((withName.input as { renderer?: string }).renderer).toBe("canvas");
    const withoutName = translateRender({ targetRef: "shot:s", mode: "export" });
    expect("renderer" in withoutName.input).toBe(false);
  });

  it("no gateway source contains a forbidden renderer name as a literal", () => {
    for (const source of gatewaySources()) {
      for (const rendererName of FORBIDDEN_RENDERER_NAMES) {
        expect(source.text.toLowerCase().includes(rendererName), `${source.path}:${rendererName}`).toBe(
          false,
        );
      }
    }
  });
});

describe("§10.5 / AC4 — no session shallow-merge cache", () => {
  it("no gateway source holds a cross-request writable Project cache", () => {
    const forbidden = ["sessionProjects", "new Map(", "globalThis.", "process.env"];
    for (const source of gatewaySources()) {
      for (const token of forbidden) {
        expect(source.text.includes(token), `${source.path}:${token}`).toBe(false);
      }
    }
  });
});

interface GatewaySource {
  readonly path: string;
  readonly text: string;
}

/** Read the non-test gateway sources for the static scans. */
function gatewaySources(): GatewaySource[] {
  const files = [
    "errors.ts",
    "translate/contract.ts",
    "translate/translators.ts",
    "translate/invoke.ts",
    "translate/index.ts",
    "index.ts",
  ];
  return files.map((relative) => {
    const url = new URL(`../${relative}`, import.meta.url);
    return { path: relative, text: readFileSync(fileURLToPath(url), "utf8") };
  });
}
