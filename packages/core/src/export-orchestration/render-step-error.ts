// FP04-production-assembly-renderstep — structured render-stage failures
// (ACR-FACTORY-FP04-001 §6 item 6).
//
// A document-driven RenderStep can fail closed for two families of reasons:
//
//   1. Document resolution refused by FP02: the eight `RendererDocumentError`
//      codes pass through unchanged as the render refusal reason (they are
//      carried verbatim on {@link RenderStepError.code}).
//   2. Render-stage failures that only exist after a document was resolved:
//      materialization over quota, an unsafe materialization path, an
//      unavailable/failed adapter, or a missing produced artifact. These use
//      the dedicated {@link RenderStepFailureCode} values below.
//
// `code` is typed `string` on purpose: FP02's codes are owned by the
// project-store contract and must not be re-declared here (no coupling, no
// second vocabulary), while the render-stage codes are owned by this module.

/** Render-stage failure codes that exist only after resolution succeeded. */
export const RENDER_STEP_FAILURE_CODES = [
  /** The resolved bytes exceed the Core-owned materialization byte ceiling (I-4). */
  "materialization-over-quota",
  /** The materialization directory failed the I-3 realpath/prefix lock. */
  "materialization-unsafe",
  /** No adapter was exposed by the (matched) selection. */
  "adapter-unavailable",
  /** The selected adapter's render call failed or returned the wrong output form. */
  "adapter-failed",
  /** The adapter reported a frame that has no materialized artifact on disk. */
  "artifact-missing",
  /** Resolution failed with an error that carried no structured code. */
  "render-document-refused",
] as const;

/** One member of {@link RENDER_STEP_FAILURE_CODES}. */
export type RenderStepFailureCode = (typeof RENDER_STEP_FAILURE_CODES)[number];

/**
 * A structured, fail-closed RenderStep error.
 *
 * `code` is the machine-readable refusal reason surfaced by the export
 * orchestration: for a resolution refusal it is the FP02 document code; for a
 * render-stage failure it is one of {@link RENDER_STEP_FAILURE_CODES}.
 */
export class RenderStepError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string, options: { readonly cause?: unknown } = {}) {
    super(`[${code}] ${message}`, options.cause !== undefined ? { cause: options.cause } : {});
    this.name = "RenderStepError";
    this.code = code;
  }
}

/** The structured `code` of an unknown error, when it carries one. */
export function readStructuredErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }
  const candidate = (error as { readonly code?: unknown }).code;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
}
