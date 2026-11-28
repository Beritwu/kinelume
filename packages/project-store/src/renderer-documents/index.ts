// FP02-document-cas-resolver-registry — public surface
// (ACR-FACTORY-FP02-001 §6; node document §9 Interfaces).
//
// Admission: `putRendererDocument` (via `createRendererDocumentStore`) creates
// the canonical object if absent, the project membership, and returns the
// `sha256:` ref. Resolution: `resolveRendererDocument` is the only dereference
// path and returns a Core-controlled read-only materialization of verified
// bytes, or a `RendererDocumentError` whose `code` is one of:
//
//   not-found | hash-mismatch | wrong-project | wrong-kind-or-version |
//   unregistered-kind | unsafe | legacy-document | membership-not-from-admission
//
// The write-time Shot-binding guard `assertRendererDocumentAdmitted` is the
// DB-only check `updateShotCommand` runs before persisting a renderer patch.
export { RendererDocumentError } from "./errors.js";
export type {
  RendererDocumentErrorCode,
  RendererDocumentErrorContext,
} from "./errors.js";
export { createRendererDocumentRegistry } from "./registry.js";
export type {
  RendererDocumentKindRegistration,
  RendererDocumentRegistry,
  RendererDocumentValidationContext,
  RendererDocumentValidator,
} from "./registry.js";
export {
  MAX_RENDERER_DOCUMENT_BYTES,
  assertEscapeHatchDocumentAdmitted,
  assertRendererDocumentAdmitted,
  assertTrustedDocumentSource,
  createRendererDocumentStore,
} from "./store.js";
export type {
  AssertEscapeHatchDocumentAdmittedInput,
  AssertRendererDocumentAdmittedInput,
  PutRendererDocumentInput,
  RendererDocumentAdmission,
  RendererDocumentStore,
  RendererDocumentStoreOptions,
  ResolveRendererDocumentRequest,
  ResolvedRendererDocument,
} from "./store.js";
