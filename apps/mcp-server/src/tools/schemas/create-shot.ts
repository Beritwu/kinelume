// N08-01 group A — `create_shot` (project/shot lifecycle).
//
// Maps to N02-06 ProjectCommandApi.createShot. `durationFrames` is the
// frame-domain minimum (mirrors `shot.schema.json` `time.durationInFrames >= 1`);
// `order` is an optional placement hint. Renderer binding is decided by Core,
// never named here (S2).
//
// ACR-002 / N08-01-FIX-01: the optional `intent` field was removed. The
// canonical `Shot` has no place to store a natural-language intent
// (`shot.schema.json` is `additionalProperties:false`), and a field that is seen
// and then discarded must not be advertised as a capability. `CreativeIntent` /
// `intentRef` wait for a canonical contract after 66/66.

import type { ToolDescriptor } from "../contract.js";

export const createShotTool = {
  name: "create_shot",
  description:
    "Create a new shot in the current project. Frame-domain duration only; the renderer binding is decided by Core.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["durationFrames"],
    properties: {
      durationFrames: { type: "integer", minimum: 1 },
      order: { type: "integer", minimum: 0 },
    },
  },
  _meta: { ui: { visibility: ["model", "app"] } },
} as const satisfies ToolDescriptor;
