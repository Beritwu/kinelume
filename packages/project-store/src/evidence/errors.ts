// FP14-frame-materialization-resolver — fail-closed error taxonomy.
//
// Two DISTINCT types with DISTINCT vocabularies, so the resolver's contract
// stays exactly the four classes the ACR approves.
//
// ACR-FACTORY-FP14-001 §2 (Observed blocker) and the approval condition: the
// read-time resolver classifies every failure as exactly one of
// `missing | tampered | expired | ineligible`. It deliberately does NOT use the
// 7-code research taxonomy (12-acr-impact.md ACR-VL-02) and does NOT fall back
// to the current head. `missing` also covers "exists, but only for another
// project" so the resolver never leaks existence across projects (ACR §6.2).
export type EvidenceResolveErrorCode = "missing" | "tampered" | "expired" | "ineligible";

export interface EvidenceResolveErrorContext {
  readonly ref?: string;
  readonly projectId?: string;
}

/** Raised by `resolveEvidence`; `code` is always one of the four classes. */
export class EvidenceResolveError extends Error {
  public readonly code: EvidenceResolveErrorCode;
  public readonly ref: string | null;
  public readonly projectId: string | null;

  public constructor(
    code: EvidenceResolveErrorCode,
    message: string,
    context: EvidenceResolveErrorContext = {},
  ) {
    super(`[${code}] ${message}`);
    this.name = "EvidenceResolveError";
    this.code = code;
    this.ref = context.ref ?? null;
    this.projectId = context.projectId ?? null;
  }
}

// Write-time failures are a SEPARATE vocabulary (they are not read-time
// classifications): an over-quota write, an unsafe byte-store path, a malformed
// input, an unknown project, or a second, conflicting admission of the same
// bytes. Keeping them off the resolver type is what lets the resolver keep
// exactly four classes (the approval condition).
export type EvidenceStoreErrorCode =
  | "quota-exceeded"
  | "unsafe"
  | "invalid-input"
  | "wrong-project"
  | "conflicting-admission";

/** Raised by `putEvidence` (and the provenance/index writers) on failure. */
export class EvidenceStoreError extends Error {
  public readonly code: EvidenceStoreErrorCode;

  public constructor(code: EvidenceStoreErrorCode, message: string) {
    super(`[${code}] ${message}`);
    this.name = "EvidenceStoreError";
    this.code = code;
  }
}
