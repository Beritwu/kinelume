// N08-03-ups-state-model — §10.1 classification unit tests.
//
// Asserts `classifyAction` against every row of
// `16-ui-project-state-boundary.md` §1.3 (the frozen 逐动作判定表) and against the
// R1–R7 rules of §1.2, plus the N08-01-FIX-01 tool subset mapping required by
// node §6.8.
import { describe, expect, it } from "vitest";

import { ACTION_KINDS, type ActionKind, type ActionLayer } from "./actions.js";
import { classifyAction, classifyActionDetailed, classifyKind } from "./classify.js";

interface Row {
  readonly section: string;
  readonly kinds: readonly ActionKind[];
  readonly layer: ActionLayer;
}

// One entry per §1.3 row, in table order.
const FROZEN_ROWS: readonly Row[] = [
  { section: "1 play/pause/loop", kinds: ["play", "pause", "loop"], layer: "U" },
  { section: "2 scrub/seek", kinds: ["seek"], layer: "U" },
  { section: "3 frame readout / step", kinds: ["frame-readout", "step-frame"], layer: "U" },
  { section: "4 select shot", kinds: ["select-shot"], layer: "U" },
  {
    section: "5 panel/layout/zoom/scroll/hover",
    kinds: ["toggle-panel", "change-layout", "zoom", "scroll", "hover"],
    layer: "U",
  },
  { section: "6 fullscreen/pip/theme", kinds: ["request-display-mode"], layer: "H" },
  { section: "7 slider drag (not applied)", kinds: ["slider-drag"], layer: "S" },
  { section: "8 slider release/apply", kinds: ["slider-apply"], layer: "P" },
  {
    section: "9 shot reorder/add/remove/rename",
    kinds: ["shot-reorder", "shot-add", "shot-remove", "shot-rename"],
    layer: "P",
  },
  {
    section: "10 asset mount/replace/remove",
    kinds: ["asset-mount", "asset-replace", "asset-remove"],
    layer: "P",
  },
  { section: "11 render-export trigger", kinds: ["render-export-trigger"], layer: "P" },
  { section: "12 error panel", kinds: ["show-errors"], layer: "U" },
  { section: "13 render progress", kinds: ["show-render-progress"], layer: "U" },
  { section: "14 repair feedback", kinds: ["repair-feedback"], layer: "M" },
  { section: "15 sync model context", kinds: ["sync-model-context"], layer: "M" },
  { section: "16 undo/redo", kinds: ["undo", "redo"], layer: "P" },
];

describe("N08-03 §10.1 classifyAction against the frozen §1.3 table", () => {
  for (const row of FROZEN_ROWS) {
    it(`row ${row.section} -> ${row.layer}`, () => {
      for (const kind of row.kinds) {
        expect(classifyKind(kind), `${kind} (${row.section})`).toBe(row.layer);
      }
    });
  }

  it("classifies every frozen action kind (no action is unclassifiable)", () => {
    for (const kind of ACTION_KINDS) {
      expect(["U", "S", "P", "M", "H"]).toContain(classifyKind(kind));
    }
  });

  it("§6.8 N08-01 tool subset maps to the frozen layers", () => {
    // set_time / list_shots (select/view) -> U read-only projection.
    expect(classifyKind("seek")).toBe("U");
    expect(classifyKind("select-shot")).toBe("U");
    // create_shot / update_shot / render trigger -> P (via N08-02).
    expect(classifyKind("shot-add")).toBe("P");
    expect(classifyKind("shot-remove")).toBe("P");
    expect(classifyKind("shot-rename")).toBe("P");
    expect(classifyKind("shot-reorder")).toBe("P");
    expect(classifyKind("render-export-trigger")).toBe("P");
    // B-group motion primitives: drag preview -> S, apply -> P.
    expect(classifyKind("slider-drag")).toBe("S");
    expect(classifyKind("slider-apply")).toBe("P");
  });

  it("R1 fires for a closure-neutral action (play)", () => {
    expect(classifyActionDetailed({ kind: "play" })).toMatchObject({ layer: "U", rule: "R1" });
  });

  it("R2/R3 fires for a transient closure-changing gesture (slider-drag)", () => {
    expect(classifyActionDetailed({ kind: "slider-drag" })).toMatchObject({
      layer: "S",
      rule: "R2",
    });
  });

  it("R4 fires for a validating persisted commit (slider-apply)", () => {
    expect(classifyActionDetailed({ kind: "slider-apply" })).toMatchObject({
      layer: "P",
      rule: "R4",
    });
  });

  it("R5 fires for host display mode (H) and local display (U)", () => {
    expect(classifyActionDetailed({ kind: "request-display-mode" })).toMatchObject({
      layer: "H",
      rule: "R5",
    });
    expect(classifyActionDetailed({ kind: "zoom" })).toMatchObject({ layer: "U", rule: "R5" });
  });

  it("R6 fires for the conversational channels", () => {
    expect(classifyActionDetailed({ kind: "repair-feedback" })).toMatchObject({
      layer: "M",
      rule: "R6",
    });
    expect(classifyActionDetailed({ kind: "sync-model-context" })).toMatchObject({
      layer: "M",
      rule: "R6",
    });
  });

  it("R7 annotates large-payload read-only projections", () => {
    for (const kind of ["frame-readout", "show-errors", "show-render-progress"] as const) {
      expect(classifyActionDetailed({ kind })).toMatchObject({
        layer: "U",
        projection: "structuredContent",
      });
    }
  });

  it("classifyAction accepts a full action object", () => {
    expect(
      classifyAction({ kind: "render-export-trigger", invocation: { tool: "render", input: {} } }),
    ).toBe("P");
  });
});
