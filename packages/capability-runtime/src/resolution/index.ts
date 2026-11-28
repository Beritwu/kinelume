// @motion/capability-runtime/resolution — public entry for Capability
// Resolution & Validation (N03-04-capability-resolution-validation).
//
// This submodule is intentionally NOT re-exported from the package root
// aggregate: consumers import it explicitly via the
// `@motion/capability-runtime/resolution` subpath (mirroring the `patterns` and
// `escape-hatch` subpath-only surfaces), which keeps the root aggregate's
// manifest/primitives exports unchanged.
//
// Downstream consumers:
//   - N03-07 (test infrastructure / end-to-end resolution path),
//   - N05 (renderer execution consumes the pre-execution resolution step),
//   - N08 (Gateway triggers resolution indirectly; it does not reach into the
//     resolver internals).
//
// Single-writer constraint (docs/construction/ARCHITECTURE.md §7-1): the only
// batch entry is `resolveBatchSerialized`, which is strictly serialized per
// Shot. No concurrent/parallel batch variant is exported.

export type {
  CapabilityInvocation,
  CapabilityResolver,
  CapabilityResolverConfig,
  CapabilityWritePort,
  ResolutionResult,
  ResolutionStatus,
  ValidationError,
} from "./contract.js";
export {
  buildResolutionManifest,
  findManifestEntry,
} from "./manifest.js";
export {
  deriveInvocationId,
  resolveCapabilityInvocation,
  resolveInvocationAgainstManifest,
} from "./resolve.js";
export { createCapabilityResolver } from "./resolver.js";
export { createSerialQueue } from "./serialize.js";
