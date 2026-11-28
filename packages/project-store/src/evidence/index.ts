// FP14-frame-materialization-resolver — public surface
// (ACR-FACTORY-FP14-001 §6; node document FP14 §9 Interfaces).
//
// Admission: `putEvidence` (via `createEvidenceStore`) writes the canonical CAS
// object, the project-scoped evidence entry + binding, the frame-index row and
// the evidence provenance edges, and returns the `sha256:` ref. Resolution:
// `resolveEvidence` is the only dereference path and returns a Core-controlled
// read-only materialization of verified bytes, or an `EvidenceResolveError`
// whose `code` is EXACTLY one of:
//
//   missing | tampered | expired | ineligible
//
// Write-time failures carry the separate `EvidenceStoreError` vocabulary. The
// frame index is a derived projection (`rebuildFrameIndex`), and the TTL/GC
// policy is `selectExpiredEvidenceEntries` / `gcEvidence`.
export { EVIDENCE_KINDS, isEvidenceKind } from "./kinds.js";
export type { EvidenceKind } from "./kinds.js";
export { EvidenceResolveError, EvidenceStoreError } from "./errors.js";
export type {
  EvidenceResolveErrorCode,
  EvidenceResolveErrorContext,
  EvidenceStoreErrorCode,
} from "./errors.js";
export { assertEvidenceBinding, bindingView } from "./binding.js";
export type { EvidenceBinding } from "./binding.js";
export {
  MAX_EVIDENCE_BYTES,
  createEvidenceStore,
  listEvidenceEntries,
  readEvidenceEntry,
} from "./store.js";
export type {
  EvidenceRecord,
  EvidenceResolvePurpose,
  EvidenceStore,
  EvidenceStoreOptions,
  PutEvidenceInput,
  RetainEvidenceInput,
  RetainedEvidenceRecord,
  ResolveEvidenceRequest,
  ResolvedEvidence,
} from "./store.js";
export { getEvidenceProvenance, recordEvidenceProvenance } from "./provenance.js";
export type { EvidenceProvenanceInput } from "./provenance.js";
export { countFrameIndexRows, lookupFrameEvidence, rebuildFrameIndex } from "./frame-index.js";
export type { FrameIndexKey } from "./frame-index.js";
export {
  DEFAULT_EVIDENCE_TTL_MS,
  gcEvidence,
  isEvidenceEntryExpired,
  selectExpiredEvidenceEntries,
} from "./lifecycle.js";
export type { ExpiredEvidenceEntry } from "./lifecycle.js";
