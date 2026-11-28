// N05-05 Atomic Export + Provenance Receipt — public `@motion/core/export-orchestration`.
//
// Consumers:
//   - N05-07 (rendering/export harness) drives the end-to-end flow.
//   - N06 (Verifier) consumes the published artifact + its provenance receipt.
//   - N08 (Gateway) triggers an export indirectly; no orchestration detail is
//     exposed across the model boundary.
export { performAtomicExport } from "./orchestrate.js";
export {
  DEFAULT_MATERIALIZATION_MAX_BYTES,
  DEFAULT_RENDER_CONCURRENCY,
  createMaterializingRenderStep,
} from "./production-render-step.js";
export type {
  MaterializingRenderStepOptions,
  RendererDocumentResolvePort,
  RendererDocumentResolveRequest,
  RenderStepArtifactLocator,
  ResolvedDocumentBytes,
} from "./production-render-step.js";
export {
  RENDER_STEP_FAILURE_CODES,
  RenderStepError,
  readStructuredErrorCode,
} from "./render-step-error.js";
export type { RenderStepFailureCode } from "./render-step-error.js";
export {
  computeCompositionId,
  getReceiptEdge,
  readExportReceipt,
  sha256OfBuffer,
  sha256OfFile,
  sha256OfText,
} from "./receipt.js";
export type {
  ExportReceiptMediaBinding,
  ExportReceiptRendererTrace,
  ExportReceiptTrace,
} from "./receipt.js";
export * from "./contract.js";
