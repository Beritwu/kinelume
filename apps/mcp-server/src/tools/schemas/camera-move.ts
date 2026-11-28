// N08-01 group B — `camera_move` (motion primitive).
//
// The canonical "one family, not one tool per action" example (`15` §5.1; the
// draft's `direction` enum). Direction values follow the node §6 table, which is
// the authoritative tool-surface contract (`track` included there).
//
// FP08-capability-measurable-semantics (ACR-FACTORY-FP08-001 §6 item 2, through
// the FP01 tool-surface change procedure): `track` was REMOVED from the
// `direction` enum — the registry `camera.move` family never had it, so a
// schema-valid `track` call died deep in the adapter. The tool-surface enum now
// EQUALS the registry-resolvable enum, enforced by the consistency test
// (`capability-consistency.test.ts`). `amount` is now a registered closed-range
// ratio (0..1), so it is accepted here and validated by the registry, not
// refused by the facade.

import { EASING_TYPES, type ToolDescriptor } from "../contract.js";

export const cameraMoveTool = {
  name: "camera_move",
  description:
    "Apply a camera movement family to the current shot; the movement direction is a closed enum value, not a separate tool.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["direction", "durationFrames"],
    properties: {
      direction: {
        type: "string",
        enum: ["push", "pull", "orbit", "dolly", "follow"],
      },
      amount: { type: "number", minimum: 0, maximum: 1 },
      easing: { type: "string", enum: [...EASING_TYPES] },
      durationFrames: { type: "integer", minimum: 1 },
    },
  },
  _meta: { ui: { visibility: ["model", "app"] } },
} as const satisfies ToolDescriptor;

