// FP31 cost governance — typed contract (entities, inputs, interfaces).
//
// The semantics are fixed by docs/construction/architecture-changes/
// ACR-FACTORY-FP31-001.md §6 and the approved scope recorded there; names and
// signatures follow the node document §9 interface sketch and may be refined
// within that contract.
//
// Boundary (ACR §6.1): these records are written only by the Core single writer
// (AI-02); provenance links production lineage only and is never this ledger
// (ACR §6.1, §6.11). FP31 owns the cost/budget/approval/ledger contract and the
// cost event; it owns no acceptance, repair, cache or escalation business fact
// and creates none (ACR §6.8).
import type { Money } from "./money.js";

/** The two legal price-source kinds of ACR §6.2. */
export type PriceSourceKind = "PRICE_TABLE_SNAPSHOT" | "PROVIDER_QUOTE";

/**
 * One estimate price source. Exactly one of these must accompany a payable
 * request: a snapshot, or the provider's quote; with neither, the estimate is
 * missing and the call fails closed (ACR §6.2).
 */
export interface PriceSourceInput {
  readonly kind: PriceSourceKind;
  /** Pricing version (snapshot) or quote date (quote). */
  readonly pricingVersionOrDate: string;
  readonly unitPrice: Money;
  readonly quantity: number;
  readonly sourceReference: string;
}

/** Input for {@link CostGovernanceApi.estimatePaidRequest}. */
export interface EstimateRequestInput {
  readonly projectId: string;
  /**
   * Identity of the logical paid operation (ACR §6.6). A deliberate
   * regeneration is a NEW logicalPaidOperationId with its own estimate and
   * approval; retries reuse the existing one.
   */
  readonly logicalPaidOperationId: string;
  readonly provider: string;
  readonly model: string;
  /** The canonicalizable request payload hashed into canonicalRequestHash. */
  readonly requestPayload: unknown;
  /** Credential alias only; values never enter records (ACR §6.9). */
  readonly credentialAlias: string;
  /** `null` means the caller has neither a snapshot nor a quote. */
  readonly priceSource: PriceSourceInput | null;
  /** Optional override; derived deterministically from the identity if absent. */
  readonly providerIdempotencyKey?: string;
}

/** A persisted paid-call intent (`paid_call_intent`). */
export interface PaidCallIntentEntity {
  readonly intentId: string;
  readonly projectId: string;
  readonly logicalPaidOperationId: string;
  readonly canonicalRequestHash: string;
  readonly provider: string;
  readonly model: string;
  readonly credentialAlias: string;
  readonly providerIdempotencyKey: string;
  readonly createdAt: string;
}

/** A persisted cost estimate (`cost_estimate`). */
export interface CostEstimateEntity {
  readonly estimateId: string;
  readonly intentId: string;
  readonly projectId: string;
  readonly priceSourceKind: PriceSourceKind;
  readonly provider: string;
  readonly model: string;
  readonly pricingVersionOrDate: string;
  readonly unitPrice: Money;
  readonly quantity: number;
  readonly estimatedAmount: Money;
  readonly sourceReference: string;
  readonly createdAt: string;
}

/**
 * The local human operator's explicit decision (ACR §6.4). The estimate is the
 * default proposed maximum; the operator may approve a higher cap; the system
 * adds no implicit buffer. `operatorConfirmed` is a literal `true` so an
 * automated caller cannot construct a decision accidentally.
 */
export interface OperatorApprovalDecision {
  readonly approvedMaxAmount: Money;
  /** The local operator identity recorded on the approval row. */
  readonly approverRef: string;
  readonly operatorConfirmed: true;
}

/** A persisted human approval (`approval`). */
export interface ApprovalEntity {
  readonly approvalId: string;
  readonly estimateId: string;
  readonly intentId: string;
  readonly projectId: string;
  readonly logicalPaidOperationId: string;
  readonly approvedMaxAmount: Money;
  readonly approverKind: "local_human_operator";
  readonly approverRef: string;
  /** FP31 implements only the local CLI channel; FP18 later adds an adapter. */
  readonly channel: "local_cli";
  readonly createdAt: string;
}

/** Reservation lifecycle: OPEN holds the amount; SETTLED/RELEASED close it. */
export type ReservationState = "OPEN" | "SETTLED" | "RELEASED";

/** A persisted budget reservation (`reservation`). */
export interface ReservationEntity {
  readonly reservationId: string;
  readonly approvalId: string;
  readonly intentId: string;
  readonly projectId: string;
  readonly amount: Money;
  readonly state: ReservationState;
  readonly createdAt: string;
  readonly closedAt: string | null;
}

/** The persistent call state machine of ACR §6.7. */
export type CallState = "APPROVED" | "DISPATCHING" | "SUCCEEDED" | "FAILED_DEFINITE" | "UNKNOWN";

/** A persisted dispatch attempt (`call_attempt`). */
export interface CallAttemptEntity {
  readonly callAttemptId: string;
  readonly reservationId: string;
  readonly intentId: string;
  readonly projectId: string;
  readonly logicalPaidOperationId: string;
  readonly providerIdempotencyKey: string;
  readonly attemptNumber: number;
  readonly state: CallState;
  readonly createdAt: string;
  readonly stateUpdatedAt: string;
}

/** Settlement input from the gateway after the provider responded. */
export interface ReceiptInput {
  /** The actual cost the provider reports; recorded, never absorbed. */
  readonly actualAmount: Money;
  readonly outcome: "SUCCEEDED" | "FAILED_DEFINITE";
  /** Provider-side reference (alias/opaque id; never a credential value). */
  readonly receiptReference?: string;
  /** Overridable for deterministic evidence; defaults to now (ISO-8601). */
  readonly receivedAt?: string;
}

/** A persisted call receipt (`call_receipt`). */
export interface CallReceiptEntity {
  readonly receiptId: string;
  readonly callAttemptId: string;
  readonly projectId: string;
  readonly logicalPaidOperationId: string;
  readonly provider: string;
  readonly amount: Money;
  readonly receiptReference: string | null;
  readonly receivedAt: string;
}

/**
 * A settled ledger entry (`ledger_entry`). Exactly one entry may exist per
 * logicalPaidOperationId: "bought once" for retries and recovery (ACR §6.6).
 */
export interface LedgerEntryEntity {
  readonly ledgerEntryId: string;
  readonly callAttemptId: string;
  readonly receiptId: string;
  readonly projectId: string;
  readonly logicalPaidOperationId: string;
  readonly provider: string;
  readonly amount: Money;
  readonly settledAt: string;
}

/**
 * Resolution of an UNKNOWN attempt (ACR §6.7) or an explicit human disposition
 * of a cost-governance violation (ACR §6.3(d)).
 */
export type ReconcileDisposition =
  | {
      /** Provider reconciliation confirmed the charge; settles the operation. */
      readonly kind: "charge_confirmed";
      readonly actualCost: Money;
      readonly receiptReference?: string;
    }
  | {
      /** Provider reconciliation confirmed no charge; releases the reservation. */
      readonly kind: "no_charge_confirmed";
    }
  | {
      /**
       * The provider guarantees an idempotent retry for this operation's key
       * (ACR §6.7). Dispatches a NEW call attempt with the SAME provider
       * idempotency key on the SAME reservation — never a second reservation,
       * approval or charge. Explicit; `beginDispatch` alone never rebuys an
       * UNKNOWN operation.
       */
      readonly kind: "retry_authorized";
    }
  | {
      /**
       * An explicit human act. Records a DISPOSITION governance event (which
       * clears an active overrun block) and, for an UNKNOWN attempt when
       * `releasesReservation` is true, releases the held reservation.
       */
      readonly kind: "human_disposition";
      readonly note: string;
      readonly releasesReservation?: boolean;
    };

/** A typed cost event (ACR §6.8). projectId and logicalPaidOperationId required. */
export interface CostEventInput {
  readonly projectId: string;
  readonly logicalPaidOperationId: string;
  readonly provider: string;
  readonly unit: string;
  readonly quantity: number;
  readonly amount: Money;
  /** Credential alias only; values never enter records or logs (ACR §6.9). */
  readonly credentialAlias: string;
  /** Caller/session identity (I-8). */
  readonly sessionId: string;
  readonly revisionId?: string;
  readonly shotId?: string;
  /** Optional references owned by other nodes; FP31 creates none of them. */
  readonly acceptanceRef?: string;
  readonly repairRoundRef?: string;
  readonly cacheEventRef?: string;
  readonly escalationRef?: string;
  readonly occurredAt?: string;
}

/** A persisted cost event (`cost_event`). */
export interface CostEventEntity {
  readonly eventId: string;
  readonly projectId: string;
  readonly logicalPaidOperationId: string;
  readonly revisionId: string | null;
  readonly shotId: string | null;
  readonly provider: string;
  readonly unit: string;
  readonly quantity: number;
  readonly amount: Money;
  readonly credentialAlias: string;
  readonly sessionId: string;
  readonly acceptanceRef: string | null;
  readonly repairRoundRef: string | null;
  readonly cacheEventRef: string | null;
  readonly escalationRef: string | null;
  readonly occurredAt: string;
}

/** Derived per-currency projection of one project's paid-resource state. */
export interface ProjectCurrencyCosts {
  readonly currency: string;
  readonly budgetMicros: number;
  readonly openReservedMicros: number;
  readonly settledSpendMicros: number;
  /** budget - open reservations - settled spend (may be negative after an overrun). */
  readonly availableMicros: number;
}

/** Derived projection (`describeProjectCosts`); never an independent truth. */
export interface ProjectCostSummary {
  readonly projectId: string;
  readonly violation: {
    readonly active: boolean;
    readonly note: string | null;
    readonly recordedAt: string | null;
  };
  readonly currencies: readonly ProjectCurrencyCosts[];
}

/** The complete paid-resource governance surface (node §9). */
export interface CostGovernanceApi {
  estimatePaidRequest(input: EstimateRequestInput): Promise<CostEstimateEntity>;
  approveEstimate(estimateId: string, decision: OperatorApprovalDecision): Promise<ApprovalEntity>;
  reserveBudget(approvalId: string): Promise<ReservationEntity>;
  beginDispatch(reservationId: string): Promise<CallAttemptEntity>;
  markUnknown(callAttemptId: string): Promise<CallAttemptEntity>;
  settleReceipt(callAttemptId: string, receipt: ReceiptInput): Promise<LedgerEntryEntity>;
  reconcile(
    callAttemptId: string,
    disposition: ReconcileDisposition,
  ): Promise<LedgerEntryEntity | null>;
  recordCostEvent(event: CostEventInput): Promise<CostEventEntity>;
  setProjectBudget(projectId: string, budget: Money): Promise<void>;
  applyConfigFile(projectId: string, configPath: string): Promise<void>;
  getIntentByLogicalOperation(logicalPaidOperationId: string): PaidCallIntentEntity | null;
  getEstimate(estimateId: string): CostEstimateEntity | null;
  getApproval(approvalId: string): ApprovalEntity | null;
  getReservation(reservationId: string): ReservationEntity | null;
  getCallAttempt(callAttemptId: string): CallAttemptEntity | null;
  isPaidCallBlocked(projectId: string): boolean;
  describeProjectCosts(projectId: string): ProjectCostSummary;
}
