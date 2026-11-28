// FP36-pack-manifest — public `@motion/core/pack-manifest` entry.
//
// Deliberately NOT re-exported on the `@motion/core` root surface: pack
// management is an internal / app-side operation (node document §8) and the
// module graph reaches `@motion/isolation` through the FP35 ToolHost registry, so
// the 9-tool surface stays unchanged (AI-04). Consumers import this subpath
// directly, like `@motion/core/toolhost`.
export {
  PACK_HOST_ERROR_CODES,
  PACK_IMPLEMENTATION_STATUSES,
  PACK_IMPLEMENTED_STATUSES,
  PACK_ISSUE_CODES,
  PACK_MANIFEST_SCHEMA_VERSION,
  PACK_MEMBER_KINDS,
  CapabilityPackError,
  isImplementedStatus,
} from "./contract.js";
export type {
  CapabilityPackLicence,
  CapabilityPackManifest,
  PackAssetRef,
  PackCapabilityMemberBase,
  PackCheckRef,
  PackComponentMember,
  PackHostErrorCode,
  PackImplementationStatus,
  PackIssueCode,
  PackKnowledgeRef,
  PackManifestIssue,
  PackManifestValidationResult,
  PackProducerMember,
  PackToolDeclaration,
} from "./contract.js";

export {
  canonicalPackManifestJson,
  canonicalPackMemberJson,
  computeMemberContentHash,
  computePackContentHash,
} from "./content-hash.js";

export { assertPackManifest, validatePackManifest } from "./validation.js";

export { createCapabilityPackHost } from "./host.js";
export type {
  CapabilityPackHost,
  PackCapabilityListing,
  PackHostOptions,
  PackInstallReceipt,
} from "./host.js";
