// FP31 cost governance — typed error taxonomy.
//
// Every refusal in the paid-resource flow is fail-closed and carries a stable
// `code`, so callers (FP47's gateway, the local CLI, tests) can distinguish a
// missing estimate from an insufficient budget without parsing messages
// (ACR-FACTORY-FP31-001 §6.3/§6.5: skipping a step fails closed).
//
// A refusal never writes partial accounting rows: the API opens one transaction
// per operation and rolls it back before throwing these errors.

/** Stable machine-readable refusal codes for the paid-resource flow. */
export type CostGovernanceErrorCode =
  | "money_invalid"
  | "project_not_found"
  | "estimate_missing"
  | "estimate_superseded"
  | "approval_required"
  | "approval_invalid"
  | "currency_mismatch"
  | "approved_max_below_estimate"
  | "insufficient_budget"
  | "cost_governance_violation"
  | "invalid_call_state"
  | "operation_identity_conflict"
  | "already_reserved"
  | "already_settled"
  | "unknown_requires_reconciliation"
  | "cost_event_invalid"
  | "config_invalid";

/** Base class for every refusal raised by the cost-governance contract. */
export class CostGovernanceError extends Error {
  public readonly code: CostGovernanceErrorCode;

  public constructor(code: CostGovernanceErrorCode, message: string) {
    super(message);
    this.name = "CostGovernanceError";
    this.code = code;
  }
}

/** Raised when a Money value is not `{ ISO-4217 code, integer micros >= 0 }`. */
export class MoneyValidationError extends CostGovernanceError {
  public constructor(message: string) {
    super("money_invalid", `Money validation failed: ${message}`);
    this.name = "MoneyValidationError";
  }
}

/** Raised when a paid operation references a project that does not exist. */
export class CostProjectNotFoundError extends CostGovernanceError {
  public readonly projectId: string;

  public constructor(projectId: string) {
    super("project_not_found", `No project with id ${JSON.stringify(projectId)} exists.`);
    this.name = "CostProjectNotFoundError";
    this.projectId = projectId;
  }
}

/**
 * Raised when a payable call has no cost estimate (no PRICE_TABLE_SNAPSHOT and
 * no PROVIDER_QUOTE): ACR §6.2 "with neither the estimate is missing and the
 * call fails closed".
 */
export class EstimateMissingError extends CostGovernanceError {
  public readonly logicalPaidOperationId: string | null;
  public readonly estimateId: string | null;

  public constructor(identifier: string, identifierKind: "logicalOperation" | "estimate") {
    super(
      "estimate_missing",
      identifierKind === "estimate"
        ? `No cost estimate with id ${JSON.stringify(identifier)} exists; the call fails closed.`
        : `Paid operation ${JSON.stringify(identifier)} has no cost estimate; the call fails closed.`,
    );
    this.name = "EstimateMissingError";
    this.logicalPaidOperationId = identifierKind === "logicalOperation" ? identifier : null;
    this.estimateId = identifierKind === "estimate" ? identifier : null;
  }
}

/**
 * Raised at dispatch when the approval is bound to an estimate that a newer
 * estimate for the same operation has superseded: ACR §6.3 approval-clarification
 * "dispatch requires approvedMaxAmount >= the current estimate in the same
 * currency, otherwise it fails closed and re-approval is required".
 */
export class EstimateSupersededError extends CostGovernanceError {
  public readonly approvalId: string;

  public constructor(approvalId: string, boundEstimateId: string, currentEstimateId: string) {
    super(
      "estimate_superseded",
      `Approval ${JSON.stringify(approvalId)} is bound to estimate ${JSON.stringify(boundEstimateId)} ` +
        `but the current estimate is ${JSON.stringify(currentEstimateId)}; re-approval is required.`,
    );
    this.name = "EstimateSupersededError";
    this.approvalId = approvalId;
  }
}

/** Raised when a payable call has no recorded human approval (ACR §6.4). */
export class ApprovalRequiredError extends CostGovernanceError {
  public readonly approvalId: string | null;

  public constructor(message: string, approvalId: string | null = null) {
    super("approval_required", message);
    this.name = "ApprovalRequiredError";
    this.approvalId = approvalId;
  }
}

/** Raised when an approval decision itself is malformed or not human/local. */
export class ApprovalInvalidError extends CostGovernanceError {
  public constructor(message: string) {
    super("approval_invalid", message);
    this.name = "ApprovalInvalidError";
  }
}

/** Raised when approval, estimate and reservation currencies do not agree. */
export class CurrencyMismatchError extends CostGovernanceError {
  public constructor(context: string, expected: string, actual: string) {
    super(
      "currency_mismatch",
      `${context}: currency ${JSON.stringify(actual)} does not match ${JSON.stringify(expected)}; the call fails closed.`,
    );
    this.name = "CurrencyMismatchError";
  }
}

/**
 * Raised when approvedMaxAmount is below the current estimate (same currency):
 * ACR §6.5 dispatch requires `approvedMaxAmount >= current estimate`, otherwise
 * it fails closed and re-approval is required.
 */
export class ApprovedMaxBelowEstimateError extends CostGovernanceError {
  public constructor(approvedMaxMicros: number, estimateMicros: number, currency: string) {
    super(
      "approved_max_below_estimate",
      `approvedMaxAmount ${approvedMaxMicros} ${currency} micros is below the current estimate ` +
        `${estimateMicros} ${currency} micros; the call fails closed and re-approval is required.`,
    );
    this.name = "ApprovedMaxBelowEstimateError";
  }
}

/**
 * Raised when the atomic reservation cannot be created because the available
 * budget (budget minus open reservations minus settled spend, per currency) is
 * below approvedMaxAmount: ACR §6.3(a) fails closed, no socket is opened.
 */
export class InsufficientBudgetError extends CostGovernanceError {
  public readonly projectId: string;
  public readonly currency: string;
  public readonly availableMicros: number;
  public readonly requiredMicros: number;

  public constructor(
    projectId: string,
    currency: string,
    availableMicros: number,
    requiredMicros: number,
  ) {
    super(
      "insufficient_budget",
      `Project ${JSON.stringify(projectId)} has ${availableMicros} ${currency} micros available but ` +
        `${requiredMicros} ${currency} micros are required; the reservation fails closed.`,
    );
    this.name = "InsufficientBudgetError";
    this.projectId = projectId;
    this.currency = currency;
    this.availableMicros = availableMicros;
    this.requiredMicros = requiredMicros;
  }
}

/**
 * Raised when an overrun has put the project into the cost-governance violation
 * state: ACR §6.3(d) blocks every later payable call of that project, across
 * provider and currency, until reconciliation or explicit human disposition.
 * Local zero-cost operations never call this module and are unaffected.
 */
export class CostGovernanceViolationError extends CostGovernanceError {
  public readonly projectId: string;

  public constructor(projectId: string, note: string) {
    super(
      "cost_governance_violation",
      `Project ${JSON.stringify(projectId)} is in a cost-governance violation state ` +
        `(${JSON.stringify(note)}); payable calls are blocked until reconciliation or human disposition.`,
    );
    this.name = "CostGovernanceViolationError";
    this.projectId = projectId;
  }
}

/**
 * Raised on an illegal persistent-state transition (ACR §6.7:
 * APPROVED -> DISPATCHING -> SUCCEEDED | FAILED_DEFINITE | UNKNOWN).
 */
export class InvalidCallStateError extends CostGovernanceError {
  public constructor(message: string) {
    super("invalid_call_state", message);
    this.name = "InvalidCallStateError";
  }
}

/**
 * Raised when the same logicalPaidOperationId is presented with a different
 * identity (canonicalRequestHash / provider / model / idempotency key). A
 * deliberate regeneration must use a NEW logicalPaidOperationId (ACR §6.6).
 */
export class PaidOperationIdentityConflictError extends CostGovernanceError {
  public readonly logicalPaidOperationId: string;

  public constructor(logicalPaidOperationId: string, detail: string) {
    super(
      "operation_identity_conflict",
      `Paid operation ${JSON.stringify(logicalPaidOperationId)} already exists with a different identity ` +
        `(${detail}); a deliberate regeneration must use a new logicalPaidOperationId.`,
    );
    this.name = "PaidOperationIdentityConflictError";
    this.logicalPaidOperationId = logicalPaidOperationId;
  }
}

/** Raised when an approval already has its one atomic budget reservation. */
export class AlreadyReservedError extends CostGovernanceError {
  public readonly approvalId: string;
  public readonly reservationId: string;

  public constructor(approvalId: string, reservationId: string) {
    super(
      "already_reserved",
      `Approval ${JSON.stringify(approvalId)} already holds reservation ${JSON.stringify(reservationId)}; ` +
        `a retry uses beginDispatch on the same reservation, never a second reservation.`,
    );
    this.name = "AlreadyReservedError";
    this.approvalId = approvalId;
    this.reservationId = reservationId;
  }
}

/** Raised when a logical paid operation has already settled (one charge only). */
export class AlreadySettledError extends CostGovernanceError {
  public constructor(message: string) {
    super("already_settled", message);
    this.name = "AlreadySettledError";
  }
}

/**
 * Raised when dispatch is attempted on an UNKNOWN attempt: ACR §6.7 never
 * rebuys an UNKNOWN operation automatically; reconcile or an explicit human
 * disposition first.
 */
export class UnknownRequiresReconciliationError extends CostGovernanceError {
  public readonly callAttemptId: string;

  public constructor(callAttemptId: string) {
    super(
      "unknown_requires_reconciliation",
      `Call attempt ${JSON.stringify(callAttemptId)} is UNKNOWN; it must be reconciled or explicitly ` +
        `disposed by a human. An UNKNOWN operation is never re-bought automatically.`,
    );
    this.name = "UnknownRequiresReconciliationError";
    this.callAttemptId = callAttemptId;
  }
}

/** Raised when a budget configuration file is malformed or carries unknown keys. */
export class CostConfigValidationError extends CostGovernanceError {
  public constructor(message: string) {
    super("config_invalid", `Cost governance configuration is invalid: ${message}`);
    this.name = "CostConfigValidationError";
  }
}
