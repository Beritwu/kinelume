// Built-in Primitive self-check definitions (N03-02-primitive-registry).
//
// Node doc §6.4: at least two real minimal Primitive definitions are provided to
// prove the family + typed-enum convergence pattern is implementable. They are
// CONTRACT SELF-CHECK SAMPLES, not a product commitment to a final Primitive
// list, and carry no renderer execution logic (that is N04/N05).
//
//   - `camera.move`: one family with an action enum
//     `direction ∈ {push,pull,orbit,dolly,follow}` (05-capability-runtime-
//     evaluation.md §1.1 应对1 evidence) + `durationInFrames` (unit frames).
//   - `transition`: `style` enum + `durationInFrames` (unit frames).
//
// Both are registered through the N03-01 manifest gate by
// `registerBuiltinPrimitives()`; they are never hard-coded into effect.

import type { PrimitiveDefinition } from "./contract.js";
import { registerPrimitives } from "./registry.js";
import type { RegistrationResult } from "./contract.js";

/** The v1 built-in Primitive self-check set. */
export const BUILTIN_PRIMITIVES: readonly PrimitiveDefinition[] = Object.freeze([
  Object.freeze({
    id: "camera.move",
    version: "1.0.0",
    parameters: Object.freeze([
      Object.freeze({
        name: "direction",
        type: "enum" as const,
        enumValues: Object.freeze([
          "push",
          "pull",
          "orbit",
          "dolly",
          "follow",
        ]),
      }),
      Object.freeze({
        name: "durationInFrames",
        type: "number" as const,
        unit: "frames",
      }),
      // ACR-FACTORY-FP08-001 §6 item 4 (MF002-14): the push/pull assertion needs
      // a magnitude, so `amount` is a closed-range optional ratio (default 0.5).
      // Before FP08 `amount` was a schema-valid tool parameter the registry did
      // not know; it is now a registered, validated member.
      Object.freeze({
        name: "amount",
        type: "number" as const,
        unit: "ratio",
        optional: true,
        default: 0.5,
        minimum: 0,
        maximum: 1,
      }),
    ]),
  }),
  Object.freeze({
    id: "transition",
    version: "1.0.0",
    parameters: Object.freeze([
      Object.freeze({
        name: "style",
        type: "enum" as const,
        enumValues: Object.freeze(["fade", "slide", "wipe", "dissolve"]),
      }),
      Object.freeze({
        name: "durationInFrames",
        type: "number" as const,
        unit: "frames",
      }),
    ]),
  }),
]);

/** Register the built-in self-check Primitive set through the manifest gate. */
export function registerBuiltinPrimitives(): RegistrationResult {
  return registerPrimitives(BUILTIN_PRIMITIVES);
}
