// N07-01-repair-invariant-contract — `@motion/core` repair submodule barrel.
//
// The shared Repair contract for N07-02/N07-03/N07-04 (and the SOFT-dependent
// N08): six unconditional invariants (AI-16) as TypeScript types, a
// language-neutral JSON Schema mirror (AI-05), and runtime enforcement with a
// distinguishable violation identifier.
//
// `packages/core/repair` is NOT a standalone workspace package (node §7); this
// barrel is re-exported from `@motion/core`'s main surface only. It contains no
// proposal/execution/rollback/loop logic.

export * from "./invariants.js";
export * from "./schema.js";
export * from "./validation.js";
// N07-02 default proposal generation (no execution/rollback/loop logic).
export * from "./proposal-generation.js";
// N07-03 repair execution (graded fast-lane gate + CAS publish) and rollback.
export * from "./execution.js";
export * from "./rollback.js";
// N07-04 repair-loop bound (`max_iterations`) + no-progress detection.
export * from "./loop-bounding.js";
