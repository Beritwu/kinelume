// N08-06-gateway-mcp-test-harness — shared "know-good" test fixture.
//
// One reusable module that concentrates the N08 major node's frozen acceptance
// facts so future nodes (N09 security audit, N10 integration closure) can assert
// the same invariants without re-inventing equivalent checks (node §6.2/§9).
//
// Authority:
//   - docs/construction/N08-mcp-app-gateway/README.md "Completion Condition".
//   - docs/construction/N08-mcp-app-gateway/N08-06-gateway-mcp-test-harness.md
//     §6.2/§9/§10.5.
//   - docs/construction/architecture-changes/ACR-002.md (APPROVED WITH REVISED
//     RESOLUTION): the frozen surface is the 9 V1 capabilities.
//
// This module is test infrastructure only. It imports the frozen N08-01..05
// public surfaces read-only and defines no product behavior. The literal
// `N08_FROZEN_TOOL_NAMES` / `N08_U_LAYER_ACTION_KINDS` lists are the fixture's
// own copy of the authoritative facts: `n08-shared.test.ts` asserts they stay in
// sync with the live registry/classifier (the anti-drift self-check of §10.5).
import { type ActionKind, type ActionLayer, classifyKind } from "@motion/mcp-app";

import {
  APP_ONLY_ESCAPE_HATCH_ENTRIES,
  FORBIDDEN_FREE_PAYLOAD_TOOL_NAMES,
  FORBIDDEN_RENDERER_NAME_PATTERN,
  TOOL_SURFACE_SIZE,
  assertNoAppOnlyEscapeHatches,
  assertToolSurfaceFrozen,
  assertVisibilityEnforced,
  inspectToolSurface,
  modelVisibleTools,
  type ToolDescriptor,
  type ToolSurfaceFreezeReport,
  type VisibilityReport,
} from "../../../src/tools/index.js";

/**
 * The canonical N08-01-FIX-01 frozen tool surface (9 V1 capabilities, in group
 * order A→B→C→D). Mirrors `apps/mcp-server/src/tools/registry.ts` `TOOL_NAMES`.
 */
export const N08_FROZEN_TOOL_NAMES = [
  "create_shot",
  "update_shot",
  "list_shots",
  "set_time",
  "camera_move",
  "transition",
  "find_recipe",
  "validate",
  "render",
] as const;

/** Upper bound from `AI-04`/§6 S1 (`<= ~16`), never a required exact count. */
export const N08_TOOL_SURFACE_UPPER_BOUND = 16;

/**
 * The U-layer UI action kinds (N08-03, `16-ui-project-state-boundary.md` R-U1).
 * A View-local state change; none of these may ever produce a Project revision
 * (ARCHITECTURE.md `AI-02`; node §6.1 third group). Derived facts are asserted
 * against `classifyKind` in the self-check test rather than hard-coded twice.
 */
export const N08_U_LAYER_ACTION_KINDS = [
  "play",
  "pause",
  "loop",
  "seek",
  "frame-readout",
  "step-frame",
  "select-shot",
  "toggle-panel",
  "change-layout",
  "zoom",
  "scroll",
  "hover",
  "show-errors",
  "show-render-progress",
] as const satisfies readonly ActionKind[];

/** Representative R1–R7 decision cases (node §6.2 / §10.5). */
export interface N08ClassificationCase {
  readonly kind: ActionKind;
  readonly layer: ActionLayer;
  readonly rule: "R1" | "R2" | "R4" | "R5" | "R6";
}

export const N08_CLASSIFICATION_CASES: readonly N08ClassificationCase[] = [
  { kind: "play", layer: "U", rule: "R1" },
  { kind: "select-shot", layer: "U", rule: "R1" },
  { kind: "zoom", layer: "U", rule: "R5" },
  { kind: "request-display-mode", layer: "H", rule: "R5" },
  { kind: "slider-drag", layer: "S", rule: "R2" },
  { kind: "shot-add", layer: "P", rule: "R4" },
  { kind: "undo", layer: "P", rule: "R2" },
  { kind: "repair-feedback", layer: "M", rule: "R6" },
];

/** The frozen, model-visible (non-dangerous) tool descriptors. */
export function n08ModelVisibleTools(): readonly ToolDescriptor[] {
  return modelVisibleTools();
}

/**
 * Assert the S1/S2/S4 tool-surface freeze (`inspectToolSurface`). Throws a
 * precise error on any count/duplicate/renderer-name/free-payload violation.
 */
export function assertN08ToolSurfaceFrozen(
  defs?: readonly ToolDescriptor[],
): ToolSurfaceFreezeReport {
  return defs === undefined ? assertToolSurfaceFrozen() : assertToolSurfaceFrozen(defs);
}

/** Inspect the freeze without throwing (for embedding the report in assertions). */
export function inspectN08ToolSurface(defs?: readonly ToolDescriptor[]): ToolSurfaceFreezeReport {
  return defs === undefined ? inspectToolSurface() : inspectToolSurface(defs);
}

/**
 * Assert the N08-05 model-visibility policy: the model-visible surface is exactly
 * the frozen 9, holds no dangerous capability, and every escape hatch is absent.
 */
export function assertN08ModelVisibility(): VisibilityReport {
  const report = assertVisibilityEnforced();
  assertNoAppOnlyEscapeHatches();
  return report;
}

/**
 * The self-consistency check (node §10.5): the fixture's literal copies must
 * match the live frozen registry and the live classifier.
 */
export function assertN08FixtureInSync(): void {
  const liveNames = n08ModelVisibleTools().map((tool) => tool.name);
  if (liveNames.length !== N08_FROZEN_TOOL_NAMES.length) {
    throw new Error(
      `N08 fixture out of sync: fixture has ${N08_FROZEN_TOOL_NAMES.length} tools, live surface has ${liveNames.length}`,
    );
  }
  for (const name of N08_FROZEN_TOOL_NAMES) {
    if (!liveNames.includes(name)) {
      throw new Error(`N08 fixture out of sync: ${JSON.stringify(name)} is not model-visible`);
    }
  }
  for (const kind of N08_U_LAYER_ACTION_KINDS) {
    if (classifyKind(kind) !== "U") {
      throw new Error(`N08 fixture out of sync: ${JSON.stringify(kind)} is not classified U`);
    }
  }
  for (const testCase of N08_CLASSIFICATION_CASES) {
    const actual = classifyKind(testCase.kind);
    if (actual !== testCase.layer) {
      throw new Error(
        `N08 fixture out of sync: ${testCase.kind} classified ${actual}, fixture expects ${testCase.layer}`,
      );
    }
  }
}

// Re-export the frozen vocabularies consumers of this fixture commonly need, so
// a future node imports the fixture rather than reaching into the app internals.
export {
  APP_ONLY_ESCAPE_HATCH_ENTRIES,
  FORBIDDEN_FREE_PAYLOAD_TOOL_NAMES,
  FORBIDDEN_RENDERER_NAME_PATTERN,
  TOOL_SURFACE_SIZE,
};
