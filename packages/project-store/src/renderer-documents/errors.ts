// FP02-document-cas-resolver-registry — structured fail-closed error taxonomy
// (ACR-FACTORY-FP02-001 §6.7; node document §6 item 6).
//
// Every failure of admission, binding checks and resolution carries exactly one
// of these distinct codes. No consumer receives bytes on any of them.
export type RendererDocumentErrorCode =
  /** The ref names stored bytes that are not an admitted renderer document (or whose bytes are gone). */
  | "not-found"
  /** The bytes on disk no longer hash to the ref they are addressed by (tampering). */
  | "hash-mismatch"
  /** The ref is admitted for a different project, or only a different project has an admission for it. */
  | "wrong-project"
  /** The binding/admission identity disagrees (rendererId, document kind or version). */
  | "wrong-kind-or-version"
  /** No resolver is registered for the admission's (rendererId, kind); unknown kinds are never executable. */
  | "unregistered-kind"
  /** Path, size or archive policy violation on the materialization path (I-3/I-4/I-10). */
  | "unsafe"
  /** A declaration without admitted bytes (legacy synthetic refs and other never-admitted hashes). */
  | "legacy-document"
  /** A membership row exists without a backing admission record: it was not created by admission. */
  | "membership-not-from-admission";

export interface RendererDocumentErrorContext {
  readonly ref?: string;
  readonly projectId?: string;
  readonly rendererId?: string;
  readonly kind?: string;
  readonly version?: string;
}

/** Raised when a renderer-document operation fails closed. */
export class RendererDocumentError extends Error {
  public readonly code: RendererDocumentErrorCode;
  public readonly ref: string | null;
  public readonly projectId: string | null;

  public constructor(
    code: RendererDocumentErrorCode,
    message: string,
    context: RendererDocumentErrorContext = {},
  ) {
    super(`[${code}] ${message}`);
    this.name = "RendererDocumentError";
    this.code = code;
    this.ref = context.ref ?? null;
    this.projectId = context.projectId ?? null;
  }
}
