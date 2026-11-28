// N08-01 group A — `list_shots` (project/shot lifecycle).
//
// Read-only enumeration of the project's shots. Takes no parameters. Backed by
// the N02-06 read-model.

import type { ToolDescriptor } from "../contract.js";

export const listShotsTool = {
  name: "list_shots",
  description: "List the shots of the current project with their ordering and frame spans.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {},
  },
  _meta: { ui: { visibility: ["model", "app"] } },
} as const satisfies ToolDescriptor;
