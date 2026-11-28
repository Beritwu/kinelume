// FP30-untrusted-ingest-isolation — isolation error taxonomy (node document §9;
// ACR-FACTORY-FP30-001 §6 item 1).
//
// The three codes the node fixes are ISOLATION_REQUIRED, SANDBOX_LIMIT and
// SANDBOX_NETWORK_DENIED; the remaining codes classify the adjacent failures
// (unknown job kind, invalid params, invalid manifest, unavailable mechanism,
// failed job, invalid output) without inventing a second parallel taxonomy. Every
// failure is fail-closed: nothing is executed and no output re-enters the project.

export type IsolationErrorCode =
  // The fixed three (node document §9):
  | "ISOLATION_REQUIRED"
  | "SANDBOX_LIMIT"
  | "SANDBOX_NETWORK_DENIED"
  // Adjacent classification:
  | "ISOLATION_UNKNOWN_KIND"
  | "ISOLATION_INVALID_JOB"
  | "ISOLATION_MANIFEST_INVALID"
  | "ISOLATION_MECHANISM_UNAVAILABLE"
  | "ISOLATION_JOB_FAILED"
  | "ISOLATION_OUTPUT_INVALID"
  // FP30-FIX-01: a host-configured decoder runtime root was rejected (not
  // absolute, missing, a symlink/junction, a drive root or system directory, or
  // overlapping the sandbox staging tree). Fail closed; nothing runs.
  | "ISOLATION_RUNTIME_ROOT_INVALID";

/**
 * FP29-FIX-01 (ACR-FACTORY-FP29-FIX-01-001 §6 item 2, 3, 10): the distinct reason
 * carried by an `ISOLATION_REQUIRED` failure of the ACL lifecycle. A phase that
 * exceeds its own budget, or an ACL operation that fails, is always a typed
 * failure with one of these reasons and never a success.
 */
export type IsolationReasonCode =
  // The grant phase of a `run` exceeded its own budget; nothing was launched.
  | "ACL_GRANT_TIMEOUT"
  // The startup sweep exceeded its own budget.
  | "ACL_SWEEP_TIMEOUT"
  // The `dispose()` revoke exceeded its own budget.
  | "ACL_DISPOSE_TIMEOUT"
  // An ACL operation failed (non-zero icacls exit) outside a timeout.
  | "ACL_OPERATION_FAILED"
  // The host backstop around the whole helper run fired.
  | "HELPER_BACKSTOP_TIMEOUT"
  // The write-ahead grant record could not be written, so no grant was attempted.
  | "GRANT_RECORD_UNWRITABLE";

/** Raised when the isolation gate fails closed. */
export class IsolationError extends Error {
  public readonly code: IsolationErrorCode;
  /** The ACL-lifecycle reason, or `null` when the failure has no such reason. */
  public readonly reason: IsolationReasonCode | null;

  public constructor(code: IsolationErrorCode, message: string, reason?: IsolationReasonCode) {
    super(message);
    this.name = "IsolationError";
    this.code = code;
    this.reason = reason ?? null;
  }
}
