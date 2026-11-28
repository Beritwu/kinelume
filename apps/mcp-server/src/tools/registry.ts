// N08-01-tool-surface-schema-freeze — authoritative frozen tool registry.
//
// This is the single source of truth for the model-visible tool surface. The
// `tools/list` JSON-RPC response (served by the gateway, N08-02) is exactly
// `listTools()`. N08-02 reads `name`/`inputSchema`; N08-06 uses
// `inspectToolSurface`/`assertToolSurfaceFrozen` as its test oracle.
//
// Invariants enforced here (ARCHITECTURE.md §6 S1–S4, as narrowed by ACR-002):
//   S1 exact count 9 (V1 capabilities with a real Runtime);
//   S2 no tool name contains a Renderer name, action variant, or recipe name;
//   S4 no un-typed free-payload entry point.

import {
  FORBIDDEN_FREE_PAYLOAD_TOOL_NAMES,
  FORBIDDEN_RENDERER_NAME_PATTERN,
  TOOL_SURFACE_SIZE,
  type ToolDescriptor,
  type ToolGroup,
} from "./contract.js";
import { cameraMoveTool } from "./schemas/camera-move.js";
import { createShotTool } from "./schemas/create-shot.js";
import { findRecipeTool } from "./schemas/find-recipe.js";
import { listShotsTool } from "./schemas/list-shots.js";
import { renderTool } from "./schemas/render.js";
import { setTimeTool } from "./schemas/set-time.js";
import { transitionTool } from "./schemas/transition.js";
import { updateShotTool } from "./schemas/update-shot.js";
import { validateTool } from "./schemas/validate.js";

/** A capability-family group and its tools (`15` §5.1 groups A–D). */
export interface ToolGroupListing {
  readonly group: ToolGroup;
  readonly tools: readonly ToolDescriptor[];
}

/**
 * The frozen surface grouped A–D (narrowed by ACR-002 / N08-01-FIX-01 to the 9
 * V1 capabilities with a real Runtime). Group A has 4 tools because
 * `remove_shot` is merged into `update_shot`; the B group keeps only
 * `camera_move`/`transition` and the C group only `find_recipe`.
 */
export const TOOL_GROUPS_LISTING: readonly ToolGroupListing[] = [
  {
    group: "project-lifecycle",
    tools: [createShotTool, updateShotTool, listShotsTool, setTimeTool],
  },
  {
    group: "motion-primitive",
    tools: [cameraMoveTool, transitionTool],
  },
  {
    group: "knowledge-recipe",
    tools: [findRecipeTool],
  },
  {
    group: "gate-render",
    tools: [validateTool, renderTool],
  },
];

/** The 9 tools in group order A → B → C → D. */
export const TOOL_DEFINITIONS: readonly ToolDescriptor[] = TOOL_GROUPS_LISTING.flatMap(
  (listing) => listing.tools,
);

/** Tool names in the same order as {@link TOOL_DEFINITIONS}. */
export const TOOL_NAMES: readonly string[] = TOOL_DEFINITIONS.map((tool) => tool.name);

/**
 * The exact `tools/list` payload. Returns a defensive copy of the array (the
 * descriptors themselves are frozen literals) so a consumer cannot mutate the
 * shared surface.
 */
export function listTools(): readonly ToolDescriptor[] {
  return [...TOOL_DEFINITIONS];
}

/** `tools/list` response envelope (`{ tools: [...] }`). */
export function toolsListResponse(): { readonly tools: readonly ToolDescriptor[] } {
  return { tools: listTools() };
}

/** Structured result of the S1/S2/S4 freeze check. */
export interface ToolSurfaceFreezeReport {
  readonly toolCount: number;
  readonly expectedCount: number;
  readonly countOk: boolean;
  readonly unique: boolean;
  readonly duplicateNames: readonly string[];
  readonly rendererNameViolations: readonly string[];
  readonly freePayloadViolations: readonly string[];
  readonly frozen: boolean;
}

/**
 * Machine-readable freeze check over `defs` (default: the frozen surface). It
 * never throws, so N08-06 can embed the report in its own assertions.
 */
export function inspectToolSurface(
  defs: readonly ToolDescriptor[] = TOOL_DEFINITIONS,
): ToolSurfaceFreezeReport {
  const names = defs.map((tool) => tool.name);
  const seen = new Set<string>();
  const duplicateNames = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      duplicateNames.add(name);
    }
    seen.add(name);
  }

  const rendererNameViolations = names.filter((name) => FORBIDDEN_RENDERER_NAME_PATTERN.test(name));
  const freePayloadViolations = names.filter((name) =>
    (FORBIDDEN_FREE_PAYLOAD_TOOL_NAMES as readonly string[]).includes(name),
  );

  const countOk = defs.length === TOOL_SURFACE_SIZE;
  const unique = duplicateNames.size === 0;

  return {
    toolCount: defs.length,
    expectedCount: TOOL_SURFACE_SIZE,
    countOk,
    unique,
    duplicateNames: [...duplicateNames],
    rendererNameViolations,
    freePayloadViolations,
    frozen:
      countOk &&
      unique &&
      rendererNameViolations.length === 0 &&
      freePayloadViolations.length === 0,
  };
}

/** Throw a precise error when the frozen surface invariants are violated. */
export function assertToolSurfaceFrozen(
  defs: readonly ToolDescriptor[] = TOOL_DEFINITIONS,
): ToolSurfaceFreezeReport {
  const report = inspectToolSurface(defs);
  if (!report.frozen) {
    throw new Error(
      `Tool surface freeze violated: count=${report.toolCount}/${report.expectedCount}, ` +
        `duplicates=[${report.duplicateNames.join(", ")}], ` +
        `rendererNames=[${report.rendererNameViolations.join(", ")}], ` +
        `freePayload=[${report.freePayloadViolations.join(", ")}]`,
    );
  }
  return report;
}

/** Look up one tool by exact name, or `undefined`. */
export function getTool(name: string): ToolDescriptor | undefined {
  return TOOL_DEFINITIONS.find((tool) => tool.name === name);
}

/** Names of the tools in one capability-family group. */
export function toolNamesInGroup(group: ToolGroup): readonly string[] {
  const listing = TOOL_GROUPS_LISTING.find((entry) => entry.group === group);
  return listing === undefined ? [] : listing.tools.map((tool) => tool.name);
}
