// FP29-derivatives-license-binding — derivation failure taxonomy
// (ACR-FACTORY-FP29-001 §6 item 1; node document §10).
//
// Every derivation failure carries a stable machine code so a caller never has to
// scrape message text. All are fail-closed: no partial derivative is admitted and
// no provenance edge is recorded when one is thrown.
export const DERIVE_ERROR_CODES = [
  /** A structurally invalid request (missing id, workspace, or a non-object params). */
  "DERIVE_INVALID_REQUEST",
  /** The input is not a `sha256:` CAS handle (a URL/path/model string is refused here). */
  "DERIVE_INPUT_NOT_CAS_REF",
  /** `recipeId` names no frozen recipe. */
  "DERIVE_UNKNOWN_RECIPE",
  /** The parent asset is not an admitted asset of the project (missing or cross-project). */
  "DERIVE_PARENT_NOT_ADMITTED",
  /** The project has no head revision to anchor the AI-12 provenance edge. */
  "DERIVE_NO_REVISION",
  /** No runner seam was supplied. */
  "DERIVE_RUNNER_UNAVAILABLE",
  /** The runner refused (non-zero exit) or timed out. */
  "DERIVE_RUNNER_FAILED",
  /** The runner reported success but produced no output file. */
  "DERIVE_OUTPUT_MISSING",
] as const;

/** One member of {@link DERIVE_ERROR_CODES}. */
export type DerivationErrorCode = (typeof DERIVE_ERROR_CODES)[number];

/** Raised when a derivation fails closed. */
export class DerivationError extends Error {
  public readonly code: DerivationErrorCode;

  public constructor(code: DerivationErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "DerivationError";
    this.code = code;
  }
}
