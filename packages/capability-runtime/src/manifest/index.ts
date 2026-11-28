// @motion/capability-runtime/manifest — public entry for the Capability
// Manifest Contract (N03-01-capability-manifest-schema).
//
// N03-02 (Primitive registry) and N03-03 (Pattern registry) must call
// `loadManifest` + `validateManifestAtStartup` at startup (node doc §9).
export type {
  CapabilityImplementationStatus,
  CapabilityKind,
  CapabilityManifest,
  CapabilityManifestEntry,
  ManifestValidationIssue,
  ManifestValidationResult,
} from "./contract.js";
export {
  CAPABILITY_IMPLEMENTATION_STATUSES,
  CAPABILITY_KINDS,
} from "./contract.js";
export { BUILTIN_MANIFEST, loadManifest } from "./builtin-manifest.js";
export {
  WIRED_CAPABILITY_IDS,
  defaultImplementationStatus,
} from "./implementation-status.js";
export type {
  ProductionCapabilityAdmission,
  ProductionCapabilityPolicy,
  RefusedCapability,
} from "./production-admission.js";
export { admitProductionCapabilities } from "./production-admission.js";
export { validateManifestAtStartup } from "./validation.js";
