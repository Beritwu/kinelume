// Built-in Pattern self-check definition (N03-03-pattern-registry-composition).
//
// Node doc §6.4: at least one real Pattern definition is provided as a
// self-check sample, composing `camera.move` + `transition` into a two-step
// sequence and exercising the whitelist override points. It is a CONTRACT
// SELF-CHECK SAMPLE, not a product commitment to a final Pattern library, and
// carries no executable payload (it is declarative data only).
//
// The sample intentionally exposes only two override points
// (`0.direction`, `1.style`) — the "白名单关键项" of
// 05-capability-runtime-evaluation.md §1.1 应对 2 — and no `durationInFrames`
// override point, so the whitelist-vs-passthrough distinction is observable.
//
// Registered through the N03-01 manifest gate (`kind: "pattern"`) by
// `registerBuiltinPatterns()`; never hard-coded into effect.

import type { PatternDefinition } from "./contract.js";
import { registerPatterns } from "./registry.js";
import type { PatternRegistrationResult } from "./contract.js";

/** The v1 built-in Pattern self-check set. */
export const BUILTIN_PATTERNS: readonly PatternDefinition[] = Object.freeze([
  Object.freeze({
    id: "camera.push-transition",
    version: "1.0.0",
    steps: Object.freeze([
      Object.freeze({
        primitiveId: "camera.move",
        order: 0,
        timing: Object.freeze({ startFrame: 0, durationInFrames: 48 }),
        defaultParams: Object.freeze({
          direction: "push",
          durationInFrames: 48,
        }),
      }),
      Object.freeze({
        primitiveId: "transition",
        order: 1,
        timing: Object.freeze({ startFrame: 48, durationInFrames: 24 }),
        defaultParams: Object.freeze({
          style: "fade",
          durationInFrames: 24,
        }),
      }),
    ]),
    overridePoints: Object.freeze(["0.direction", "1.style"]),
  }),
]);

/** Register the built-in self-check Pattern set through the manifest gate. */
export function registerBuiltinPatterns(): PatternRegistrationResult {
  return registerPatterns(BUILTIN_PATTERNS);
}
