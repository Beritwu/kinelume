// N08-01 group B — `transition` (motion primitive).
//
// Inter-shot transition family. The transition kind is a closed enum (mirrors
// the N03-02 built-in `transition` Primitive `style` vocabulary); easing is
// optional and closed.

import { EASING_TYPES, type ToolDescriptor } from "../contract.js";

export const transitionTool = {
  name: "transition",
  description:
    "Create a transition into or out of a shot; the kind and easing are closed enum values over a frame-domain duration.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "durationFrames"],
    properties: {
      kind: { type: "string", enum: ["fade", "slide", "wipe", "dissolve"] },
      durationFrames: { type: "integer", minimum: 1 },
      easing: { type: "string", enum: [...EASING_TYPES] },
    },
  },
  _meta: { ui: { visibility: ["model", "app"] } },
} as const satisfies ToolDescriptor;
