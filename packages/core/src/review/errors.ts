// FP17-independent-review-channel — Core review-channel error vocabulary.
//
// Every refusal is fail-closed and carries a machine-readable `code`. A review
// never silently degrades: an isolated-context violation, an unbound finding, a
// stale base revision, a non-derived image, an attempted fail-closed routing or
// a repair-invariant refusal all surface as a typed `ReviewChannelError`.
export type ReviewChannelErrorCode =
  | "review-context-not-independent"
  | "bundle-not-found"
  | "invalid-review-bundle"
  | "invalid-visual-finding"
  | "finding-bundle-mismatch"
  | "baseline-revision-missing"
  | "stale-revision"
  | "evidence-ineligible"
  | "fail-closed-forbidden"
  | "routed-check-not-advisory"
  | "repair-target-missing"
  | "invalid-iteration-policy"
  | "repair-refused";

/** Raised when a review operation fails closed. */
export class ReviewChannelError extends Error {
  readonly code: ReviewChannelErrorCode;

  constructor(code: ReviewChannelErrorCode, message: string) {
    super(message);
    this.name = "ReviewChannelError";
    this.code = code;
  }
}
