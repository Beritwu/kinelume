// N02-04 CAS-lite content addressing — public surface (node document §9).
//
// Re-exports the two frozen computation functions (`computeCasPath`,
// `computeDerivedCacheKey`), the capability-params / revision-reference helpers,
// and the CAS hash validators. No function here looks up, stores, or skips a
// derived artifact (ARCHITECTURE.md §8 DEFER).
export { CAS_HASH_PATTERN, assertCasHash, isCasHash, sha256Prefixed } from "./hash.js";
export { CAS_CATEGORIES, computeCanonicalCasPath, computeCasPath } from "./paths.js";
export type { CasCategory } from "./paths.js";
// FP02-document-cas-resolver-registry (ACR-FACTORY-FP02-001 §6.2): the CAS byte
// store. `computeCasPath` above is a derived view/alias only; the physical
// object lives at `computeCanonicalCasPath(hash)`.
export {
  CasByteStoreError,
  MAX_CAS_OBJECT_BYTES,
  computeContentHash,
  createCasByteStore,
} from "./byte-store.js";
export type { CasByteStore, CasByteStoreErrorCode, CasObjectRecord } from "./byte-store.js";
export { canonicalizeCapabilityParams, computeCapabilityParamsHash } from "./capability-params.js";
export { computeProjectRevisionRef } from "./project-revision-ref.js";
export { canonicalizeDerivedCacheKey, computeDerivedCacheKey } from "./derived-cache-key.js";
export type { DerivedCacheKeyInput, DerivedRenderedInputs } from "./derived-cache-key.js";
// N09-09 closure — I-10 asset admission + I-11 derived-cache lifecycle policy.
export {
  AssetAdmissionError,
  MAX_ASSET_BYTES,
  assertAssetAdmissible,
  isWellFormedContentHash,
  sniffMediaType,
} from "./asset-admission.js";
export type { AssetAdmissionErrorCode, AssetAdmissionInput } from "./asset-admission.js";
export {
  DEFAULT_DERIVED_CACHE_TTL_MS,
  isDerivedCacheEntryExpired,
  selectExpiredDerivedCacheEntries,
  selectLiveDerivedCacheEntries,
} from "./derived-cache-lifecycle.js";
export type { DerivedCacheEntry } from "./derived-cache-lifecycle.js";
export { CAS_HOLDER_CLASSIFICATION } from "./holder-classification.js";
export type {
  CasColumnClassification,
  CasHolderClass,
  CasRefEncoding,
} from "./holder-classification.js";
export { isCanonicalMotionSceneBytes } from "./scene-recognizer.js";
export {
  CasGcError,
  DEFAULT_CAS_GC_GRACE_MS,
  collectUnreachableCas,
  computeCasReachability,
  runCasDryRun,
} from "./reachability-gc.js";
export type {
  CasCollectReport,
  CasGcErrorCode,
  CasObjectDisposition,
  CasObjectDispositionKind,
  CasReachabilityReport,
  CollectUnreachableCasOptions,
  ComputeCasReachabilityOptions,
  HostCasDryRunOptions,
  UnclassifiedColumn,
} from "./reachability-gc.js";
