// N08-01 group A — `set_time` (project/shot lifecycle).
//
// Moves the authoritative current-frame cursor for a shot. Frame-domain only
// (ARCHITECTURE.md §2.2 AI-06); no wall-clock time is ever accepted.

import type { ToolDescriptor } from "../contract.js";

export const setTimeTool = {
  name: "set_time",
  description: "Set the current frame cursor for a shot. Frame-domain only.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["shotId", "frame"],
    properties: {
      shotId: { type: "string", minLength: 1 },
      frame: { type: "integer", minimum: 0 },
    },
  },
  _meta: { ui: { visibility: ["model", "app"] } },
} as const satisfies ToolDescriptor;
