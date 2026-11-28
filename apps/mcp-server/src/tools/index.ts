// N08-01-tool-surface-schema-freeze — public entry for the frozen tool surface.
//
// Re-exports the contract types/vocabularies, the aggregated registry, the
// dependency-free schema validator, and the N08-05 visibility enforcement
// (policy + fail-closed source scan + app-only escape-hatch gate). N08-02
// (translation), N08-05 (visibility enforcement) and N08-06 (test harness)
// consume this module.

export * from "./contract.js";
export * from "./schema-validator.js";
export * from "./registry.js";
export * from "./visibility.js";
export * from "./escape-hatch/index.js";
