// @motion/capability-runtime — package root aggregate.
//
// Registered submodules: Capability Manifest schema (N03-01), Primitive
// registry (N03-02), Engine Escape Hatch contract (N03-06); later N03 nodes add
// pattern registry, resolution and retrieval under their own subpaths.
//
// The root aggregate re-exports `manifest` and `primitives`. The Engine Escape
// Hatch contract is intentionally NOT part of the root aggregate (it is a
// default-invisible, app-only surface — see ARCHITECTURE.md §3 I-1/I-2 and N03-06);
// it is reachable only via the explicit subpath `@motion/capability-runtime/escape-hatch`.
// This also avoids a duplicate `RegistrationResult` export between the two
// registries at the root.
export * from "./manifest/index.js";
export * from "./primitives/index.js";
