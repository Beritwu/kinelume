// N08-01 group D — `render` (gate/render).
//
// Renderer neutrality in one line: the renderer is an OPTIONAL enum parameter on
// one tool, never a tool name (`15` §5.1/§5.2; ARCHITECTURE.md §7-3). When
// `renderer` is omitted, Core's deterministic selection decides (N05-03) — the
// model does not carry renderer-selection burden. The enum values mirror the
// N05-03 `CORE_RENDERER_IDS` (v1 CORE: the two implemented renderers).

import { CORE_RENDERER_IDS, type ToolDescriptor } from "../contract.js";

export const renderTool = {
  name: "render",
  description:
    'Render a target reference. targetRef accepts "shot:<shotId>" (for mode="preview" or mode="export") or "project:<projectId>" (with mode="export" to assemble and export all project shots into one MP4 with procedural SFX and durable archive receipt). mode=export atomically publishes a delivery artifact and a provenance receipt; mode=preview produces cheap in-process preview frames only. The renderer is decided deterministically by Core; an optional renderer override is accepted only for the v1 CORE set.',
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["targetRef", "mode"],
    properties: {
      targetRef: {
        type: "string",
        minLength: 1,
        description: '"shot:<shotId>" or (with mode="export") "project:<projectId>".',
      },
      mode: { type: "string", enum: ["preview", "export"] },
      renderer: { type: "string", enum: [...CORE_RENDERER_IDS] },
    },
  },
  _meta: { ui: { visibility: ["model", "app"] } },
} as const satisfies ToolDescriptor;
