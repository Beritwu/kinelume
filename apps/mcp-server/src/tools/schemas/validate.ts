// N08-01 group D — `validate` (gate/render).
//
// The single deterministic verifier entry point (`15` §5.1 D, `07` §3.1 point 5).
// It validates a target reference and returns N06-01 check-registry entries; it
// does not scatter into micro-rule tools (AC5; S4). The result contract is the
// AI-14 six-field entry `{id, layer-tag, measurement, gate, confidence,
// evidence-ref}` — `clean` is never approval.

import type { ToolDescriptor } from "../contract.js";

export const validateTool = {
  name: "validate",
  description:
    "Run the deterministic verifier against a target reference (shot, project revision, or export artifact) and return check-registry entries with raw confidence. `entries` is the complete list; `results` holds the D-check rows and agrees with it on every shared check id; `verdict` and `blockedBy` are judged after all measurements. A clean check is not an approval.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["targetRef"],
    properties: {
      targetRef: { type: "string", minLength: 1 },
    },
  },
  _meta: { ui: { visibility: ["model", "app"] } },
} as const satisfies ToolDescriptor;
