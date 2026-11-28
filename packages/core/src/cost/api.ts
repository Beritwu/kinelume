// FP31 cost governance — the Core single-writer implementation.
//
// Implements the contract of docs/construction/architecture-changes/
// ACR-FACTORY-FP31-001.md §6 on top of migration 008-cost-governance:
//
//   intent -> estimate -> [local human approval] -> reservation (committed
//   before DISPATCHING) -> call attempt state machine -> receipt -> ledger.
//
// Single writer (AI-02): every write runs inside the shared per-connection
// serialize lock (getCommandLock) and one SQLite transaction, exactly like the
// N02-06 command API. A refusal throws before COMMIT, so no partial accounting
// row can exist. `reserveBudget` performs the atomic budget check and creates
// the reservation together with attempt #1 (state APPROVED); `beginDispatch`
// commits DISPATCHING only after re-verifying the reservation, the approval,
// the current estimate and the project's governance state.
//
// The module performs no network call and holds no provider code (that is
// FP47); it opens no socket and never sees a credential value — records carry
// the caller's alias only (ACR §6.9).
import { randomUUID } from "node:crypto";
import {
  canonicalizeCapabilityParams,
  sha256Prefixed,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { getCommandLock, type SerializeLock } from "../serialize-lock.js";
import {
  AlreadyReservedError,
  AlreadySettledError,
  ApprovalInvalidError,
  ApprovalRequiredError,
  ApprovedMaxBelowEstimateError,
  CostGovernanceError,
  CostGovernanceViolationError,
  CostProjectNotFoundError,
  CurrencyMismatchError,
  EstimateMissingError,
  EstimateSupersededError,
  InsufficientBudgetError,
  InvalidCallStateError,
  MoneyValidationError,
  PaidOperationIdentityConflictError,
  UnknownRequiresReconciliationError,
} from "./errors.js";
import { readCostGovernanceConfigFile } from "./config.js";
import { assertMoney, type Money } from "./money.js";
import type {
  ApprovalEntity,
  CallAttemptEntity,
  CallReceiptEntity,
  CostEstimateEntity,
  CostEventEntity,
  CostEventInput,
  CostGovernanceApi,
  EstimateRequestInput,
  LedgerEntryEntity,
  OperatorApprovalDecision,
  PaidCallIntentEntity,
  PriceSourceInput,
  ProjectCostSummary,
  ProjectCurrencyCosts,
  ReceiptInput,
  ReconcileDisposition,
  ReservationEntity,
} from "./contract.js";

export interface CostGovernanceApiOptions {
  readonly connection: ProjectStoreConnection;
  /** Defaults to the per-connection command lock (shared single writer). */
  readonly lock?: SerializeLock;
  /** Overridable clock for deterministic evidence; defaults to `Date#toISOString`. */
  readonly now?: () => string;
  /** Overridable id minter; defaults to `<prefix>_<uuid>`. */
  readonly mintId?: (prefix: string) => string;
}

/** Deterministic canonical request hash for a paid operation (ACR §6.6). */
export function computeCanonicalRequestHash(requestPayload: unknown): string {
  return sha256Prefixed(canonicalizeCapabilityParams(requestPayload));
}

/**
 * Deterministic provider idempotency key for a logical paid operation. Retries
 * and recovery of the same operation reuse this key; a deliberate regeneration
 * (new logicalPaidOperationId) gets a different one (ACR §6.6).
 */
export function deriveProviderIdempotencyKey(identity: {
  readonly logicalPaidOperationId: string;
  readonly canonicalRequestHash: string;
  readonly provider: string;
  readonly model: string;
}): string {
  return sha256Prefixed(canonicalizeCapabilityParams(identity));
}

function inTransaction<T>(connection: ProjectStoreConnection, body: () => T): T {
  connection.db.exec("BEGIN");
  try {
    const value = body();
    connection.db.exec("COMMIT");
    return value;
  } catch (error) {
    connection.db.exec("ROLLBACK");
    throw error;
  }
}

function requireNonEmpty(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new InvalidCallStateError(`${label} must be a non-empty string.`);
  }
  return value;
}

function requireNonNegativeSafeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new MoneyValidationError(
      `${label} must be a safe integer >= 0, got ${JSON.stringify(value)}.`,
    );
  }
  return value;
}

function requireEventString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new CostGovernanceError(
      "cost_event_invalid",
      `cost event ${label} must be a non-empty string (projectId and logicalPaidOperationId are required).`,
    );
  }
  return value;
}

function asSafeInteger(value: number, label: string): number {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyValidationError(`${label} exceeds the safe integer range.`);
  }
  return value;
}

interface IntentRow {
  readonly intent_id: string;
  readonly project_id: string;
  readonly logical_paid_operation_id: string;
  readonly canonical_request_hash: string;
  readonly provider: string;
  readonly model: string;
  readonly credential_alias: string;
  readonly provider_idempotency_key: string;
  readonly created_at: string;
}

interface EstimateRow {
  readonly estimate_id: string;
  readonly intent_id: string;
  readonly project_id: string;
  readonly price_source_kind: string;
  readonly provider: string;
  readonly model: string;
  readonly pricing_version_or_date: string;
  readonly unit_price_micros: number;
  readonly currency: string;
  readonly quantity: number;
  readonly estimated_amount_micros: number;
  readonly source_reference: string;
  readonly created_at: string;
}

interface ApprovalRow {
  readonly approval_id: string;
  readonly estimate_id: string;
  readonly intent_id: string;
  readonly project_id: string;
  readonly logical_paid_operation_id: string;
  readonly approved_max_micros: number;
  readonly currency: string;
  readonly approver_kind: string;
  readonly approver_ref: string;
  readonly channel: string;
  readonly created_at: string;
}

interface ReservationRow {
  readonly reservation_id: string;
  readonly approval_id: string;
  readonly intent_id: string;
  readonly project_id: string;
  readonly amount_micros: number;
  readonly currency: string;
  readonly state: string;
  readonly created_at: string;
  readonly closed_at: string | null;
}

interface AttemptRow {
  readonly call_attempt_id: string;
  readonly reservation_id: string;
  readonly intent_id: string;
  readonly project_id: string;
  readonly logical_paid_operation_id: string;
  readonly provider_idempotency_key: string;
  readonly attempt_number: number;
  readonly state: string;
  readonly created_at: string;
  readonly state_updated_at: string;
}

interface ReceiptRow {
  readonly receipt_id: string;
  readonly call_attempt_id: string;
  readonly project_id: string;
  readonly logical_paid_operation_id: string;
  readonly provider: string;
  readonly amount_micros: number;
  readonly currency: string;
  readonly receipt_reference: string | null;
  readonly received_at: string;
}

interface LedgerRow {
  readonly ledger_entry_id: string;
  readonly call_attempt_id: string;
  readonly receipt_id: string;
  readonly project_id: string;
  readonly logical_paid_operation_id: string;
  readonly provider: string;
  readonly amount_micros: number;
  readonly currency: string;
  readonly settled_at: string;
}

interface CostEventRow {
  readonly event_id: string;
  readonly project_id: string;
  readonly logical_paid_operation_id: string;
  readonly revision_id: string | null;
  readonly shot_id: string | null;
  readonly provider: string;
  readonly unit: string;
  readonly quantity: number;
  readonly amount_micros: number;
  readonly currency: string;
  readonly credential_alias: string;
  readonly session_id: string;
  readonly acceptance_ref: string | null;
  readonly repair_round_ref: string | null;
  readonly cache_event_ref: string | null;
  readonly escalation_ref: string | null;
  readonly occurred_at: string;
}

interface GovernanceRow {
  readonly kind: string;
  readonly note: string;
  readonly recorded_at: string;
}

function mapIntent(row: IntentRow): PaidCallIntentEntity {
  return {
    intentId: row.intent_id,
    projectId: row.project_id,
    logicalPaidOperationId: row.logical_paid_operation_id,
    canonicalRequestHash: row.canonical_request_hash,
    provider: row.provider,
    model: row.model,
    credentialAlias: row.credential_alias,
    providerIdempotencyKey: row.provider_idempotency_key,
    createdAt: row.created_at,
  };
}

function mapEstimate(row: EstimateRow): CostEstimateEntity {
  return {
    estimateId: row.estimate_id,
    intentId: row.intent_id,
    projectId: row.project_id,
    priceSourceKind: row.price_source_kind as CostEstimateEntity["priceSourceKind"],
    provider: row.provider,
    model: row.model,
    pricingVersionOrDate: row.pricing_version_or_date,
    unitPrice: { currency: row.currency, micros: row.unit_price_micros },
    quantity: row.quantity,
    estimatedAmount: { currency: row.currency, micros: row.estimated_amount_micros },
    sourceReference: row.source_reference,
    createdAt: row.created_at,
  };
}

function mapApproval(row: ApprovalRow): ApprovalEntity {
  return {
    approvalId: row.approval_id,
    estimateId: row.estimate_id,
    intentId: row.intent_id,
    projectId: row.project_id,
    logicalPaidOperationId: row.logical_paid_operation_id,
    approvedMaxAmount: { currency: row.currency, micros: row.approved_max_micros },
    approverKind: row.approver_kind as ApprovalEntity["approverKind"],
    approverRef: row.approver_ref,
    channel: row.channel as ApprovalEntity["channel"],
    createdAt: row.created_at,
  };
}

function mapReservation(row: ReservationRow): ReservationEntity {
  return {
    reservationId: row.reservation_id,
    approvalId: row.approval_id,
    intentId: row.intent_id,
    projectId: row.project_id,
    amount: { currency: row.currency, micros: row.amount_micros },
    state: row.state as ReservationEntity["state"],
    createdAt: row.created_at,
    closedAt: row.closed_at,
  };
}

function mapAttempt(row: AttemptRow): CallAttemptEntity {
  return {
    callAttemptId: row.call_attempt_id,
    reservationId: row.reservation_id,
    intentId: row.intent_id,
    projectId: row.project_id,
    logicalPaidOperationId: row.logical_paid_operation_id,
    providerIdempotencyKey: row.provider_idempotency_key,
    attemptNumber: row.attempt_number,
    state: row.state as CallAttemptEntity["state"],
    createdAt: row.created_at,
    stateUpdatedAt: row.state_updated_at,
  };
}

function mapReceipt(row: ReceiptRow): CallReceiptEntity {
  return {
    receiptId: row.receipt_id,
    callAttemptId: row.call_attempt_id,
    projectId: row.project_id,
    logicalPaidOperationId: row.logical_paid_operation_id,
    provider: row.provider,
    amount: { currency: row.currency, micros: row.amount_micros },
    receiptReference: row.receipt_reference,
    receivedAt: row.received_at,
  };
}

function mapLedger(row: LedgerRow): LedgerEntryEntity {
  return {
    ledgerEntryId: row.ledger_entry_id,
    callAttemptId: row.call_attempt_id,
    receiptId: row.receipt_id,
    projectId: row.project_id,
    logicalPaidOperationId: row.logical_paid_operation_id,
    provider: row.provider,
    amount: { currency: row.currency, micros: row.amount_micros },
    settledAt: row.settled_at,
  };
}

function mapCostEvent(row: CostEventRow): CostEventEntity {
  return {
    eventId: row.event_id,
    projectId: row.project_id,
    logicalPaidOperationId: row.logical_paid_operation_id,
    revisionId: row.revision_id,
    shotId: row.shot_id,
    provider: row.provider,
    unit: row.unit,
    quantity: row.quantity,
    amount: { currency: row.currency, micros: row.amount_micros },
    credentialAlias: row.credential_alias,
    sessionId: row.session_id,
    acceptanceRef: row.acceptance_ref,
    repairRoundRef: row.repair_round_ref,
    cacheEventRef: row.cache_event_ref,
    escalationRef: row.escalation_ref,
    occurredAt: row.occurred_at,
  };
}

/** Implements the FP31 paid-resource governance surface on one store connection. */
export function createCostGovernanceApi(options: CostGovernanceApiOptions): CostGovernanceApi {
  const { connection } = options;
  const lock = options.lock ?? getCommandLock(connection);
  const now = options.now ?? (() => new Date().toISOString());
  const mintId = options.mintId ?? ((prefix: string) => `${prefix}_${randomUUID()}`);

  function readIntentByLogical(logicalPaidOperationId: string): PaidCallIntentEntity | null {
    const row = connection.db
      .prepare("SELECT * FROM paid_call_intent WHERE logical_paid_operation_id = ?")
      .get(logicalPaidOperationId) as unknown as IntentRow | undefined;
    return row ? mapIntent(row) : null;
  }

  function readIntentById(intentId: string): PaidCallIntentEntity | null {
    const row = connection.db
      .prepare("SELECT * FROM paid_call_intent WHERE intent_id = ?")
      .get(intentId) as unknown as IntentRow | undefined;
    return row ? mapIntent(row) : null;
  }

  function readEstimate(estimateId: string): CostEstimateEntity | null {
    const row = connection.db
      .prepare("SELECT * FROM cost_estimate WHERE estimate_id = ?")
      .get(estimateId) as unknown as EstimateRow | undefined;
    return row ? mapEstimate(row) : null;
  }

  function readLatestEstimate(intentId: string): CostEstimateEntity | null {
    const row = connection.db
      .prepare("SELECT * FROM cost_estimate WHERE intent_id = ? ORDER BY rowid DESC LIMIT 1")
      .get(intentId) as unknown as EstimateRow | undefined;
    return row ? mapEstimate(row) : null;
  }

  function readApproval(approvalId: string): ApprovalEntity | null {
    const row = connection.db
      .prepare("SELECT * FROM approval WHERE approval_id = ?")
      .get(approvalId) as unknown as ApprovalRow | undefined;
    return row ? mapApproval(row) : null;
  }

  function readReservation(reservationId: string): ReservationEntity | null {
    const row = connection.db
      .prepare("SELECT * FROM reservation WHERE reservation_id = ?")
      .get(reservationId) as unknown as ReservationRow | undefined;
    return row ? mapReservation(row) : null;
  }

  function readReservationByApproval(approvalId: string): ReservationEntity | null {
    const row = connection.db
      .prepare("SELECT * FROM reservation WHERE approval_id = ?")
      .get(approvalId) as unknown as ReservationRow | undefined;
    return row ? mapReservation(row) : null;
  }

  function readCallAttempt(callAttemptId: string): CallAttemptEntity | null {
    const row = connection.db
      .prepare("SELECT * FROM call_attempt WHERE call_attempt_id = ?")
      .get(callAttemptId) as unknown as AttemptRow | undefined;
    return row ? mapAttempt(row) : null;
  }

  function readLatestAttempt(reservationId: string): CallAttemptEntity | null {
    const row = connection.db
      .prepare(
        "SELECT * FROM call_attempt WHERE reservation_id = ? ORDER BY attempt_number DESC LIMIT 1",
      )
      .get(reservationId) as unknown as AttemptRow | undefined;
    return row ? mapAttempt(row) : null;
  }

  function readLedgerByLogicalOperation(logicalPaidOperationId: string): LedgerEntryEntity | null {
    const row = connection.db
      .prepare("SELECT * FROM ledger_entry WHERE logical_paid_operation_id = ?")
      .get(logicalPaidOperationId) as unknown as LedgerRow | undefined;
    return row ? mapLedger(row) : null;
  }

  function readLatestGovernanceEvent(projectId: string): GovernanceRow | null {
    const row = connection.db
      .prepare(
        "SELECT kind, note, recorded_at FROM cost_governance_event WHERE project_id = ? " +
          "ORDER BY recorded_at DESC, rowid DESC LIMIT 1",
      )
      .get(projectId) as unknown as GovernanceRow | undefined;
    return row ?? null;
  }

  function assertProjectExists(projectId: string): void {
    const row = connection.db
      .prepare("SELECT 1 AS present FROM projects WHERE id = ?")
      .get(projectId) as unknown as { present: number } | undefined;
    if (!row) {
      throw new CostProjectNotFoundError(projectId);
    }
  }

  function assertNoActiveViolation(projectId: string): void {
    const latest = readLatestGovernanceEvent(projectId);
    if (latest && latest.kind === "OVERRUN") {
      throw new CostGovernanceViolationError(projectId, latest.note);
    }
  }

  function computeAvailableMicros(projectId: string, currency: string): number {
    // A project without a project_budget row has a budget of 0 (ACR §6.3).
    const budgetRow = connection.db
      .prepare(
        "SELECT amount_micros AS amount FROM project_budget WHERE project_id = ? AND currency = ?",
      )
      .get(projectId, currency) as unknown as { amount: number } | undefined;
    const openRow = connection.db
      .prepare(
        "SELECT COALESCE(SUM(amount_micros), 0) AS amount FROM reservation " +
          "WHERE project_id = ? AND currency = ? AND state = 'OPEN'",
      )
      .get(projectId, currency) as unknown as { amount: number };
    const settledRow = connection.db
      .prepare(
        "SELECT COALESCE(SUM(amount_micros), 0) AS amount FROM ledger_entry " +
          "WHERE project_id = ? AND currency = ?",
      )
      .get(projectId, currency) as unknown as { amount: number };
    const available = (budgetRow?.amount ?? 0) - openRow.amount - settledRow.amount;
    return asSafeInteger(available, "available budget");
  }

  function validatePriceSource(source: PriceSourceInput): PriceSourceInput {
    if (source.kind !== "PRICE_TABLE_SNAPSHOT" && source.kind !== "PROVIDER_QUOTE") {
      throw new MoneyValidationError(
        `priceSource.kind must be PRICE_TABLE_SNAPSHOT or PROVIDER_QUOTE, got ${JSON.stringify(source.kind)}.`,
      );
    }
    assertMoney(source.unitPrice, "priceSource.unitPrice");
    const quantity = requireNonNegativeSafeInteger(source.quantity, "priceSource.quantity");
    requireNonEmpty(source.pricingVersionOrDate, "priceSource.pricingVersionOrDate");
    requireNonEmpty(source.sourceReference, "priceSource.sourceReference");
    const amount = source.unitPrice.micros * quantity;
    if (!Number.isSafeInteger(amount)) {
      throw new MoneyValidationError(
        "priceSource estimated amount exceeds the safe integer range.",
      );
    }
    return source;
  }

  function samePriceSource(estimate: CostEstimateEntity, source: PriceSourceInput): boolean {
    return (
      estimate.priceSourceKind === source.kind &&
      estimate.pricingVersionOrDate === source.pricingVersionOrDate &&
      estimate.unitPrice.currency === source.unitPrice.currency &&
      estimate.unitPrice.micros === source.unitPrice.micros &&
      estimate.quantity === source.quantity &&
      estimate.sourceReference === source.sourceReference
    );
  }

  function insertEstimateWithIdentity(
    intent: PaidCallIntentEntity,
    source: PriceSourceInput,
    createdAt: string,
  ): CostEstimateEntity {
    const estimateId = mintId("estimate");
    const amount = source.unitPrice.micros * source.quantity;
    connection.db
      .prepare(
        "INSERT INTO cost_estimate (estimate_id, intent_id, project_id, price_source_kind, provider, " +
          "model, pricing_version_or_date, unit_price_micros, currency, quantity, estimated_amount_micros, " +
          "source_reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        estimateId,
        intent.intentId,
        intent.projectId,
        source.kind,
        intent.provider,
        intent.model,
        source.pricingVersionOrDate,
        source.unitPrice.micros,
        source.unitPrice.currency,
        source.quantity,
        amount,
        source.sourceReference,
        createdAt,
      );
    const stored = readEstimate(estimateId);
    if (!stored) {
      throw new InvalidCallStateError("cost estimate insert did not persist; rolling back.");
    }
    return stored;
  }

  function upsertBudgetInternal(projectId: string, budget: Money, updatedAt: string): void {
    assertProjectExists(projectId);
    connection.db
      .prepare(
        "INSERT INTO project_budget (project_id, currency, amount_micros, updated_at) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(project_id, currency) DO UPDATE SET amount_micros = excluded.amount_micros, " +
          "updated_at = excluded.updated_at",
      )
      .run(projectId, budget.currency, budget.micros, updatedAt);
  }

  function insertReceipt(
    attempt: CallAttemptEntity,
    provider: string,
    receipt: ReceiptInput,
    receivedAt: string,
  ): CallReceiptEntity {
    const receiptId = mintId("receipt");
    connection.db
      .prepare(
        "INSERT INTO call_receipt (receipt_id, call_attempt_id, project_id, logical_paid_operation_id, " +
          "provider, amount_micros, currency, receipt_reference, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        receiptId,
        attempt.callAttemptId,
        attempt.projectId,
        attempt.logicalPaidOperationId,
        provider,
        receipt.actualAmount.micros,
        receipt.actualAmount.currency,
        receipt.receiptReference ?? null,
        receivedAt,
      );
    const row = connection.db
      .prepare("SELECT * FROM call_receipt WHERE receipt_id = ?")
      .get(receiptId) as unknown as ReceiptRow | undefined;
    if (!row) {
      throw new InvalidCallStateError("call receipt insert did not persist; rolling back.");
    }
    return mapReceipt(row);
  }

  /**
   * Shared settlement for `settleReceipt` (from DISPATCHING) and
   * `reconcile(charge_confirmed)` (from UNKNOWN). Records the receipt and the
   * single ledger entry, closes the reservation (SETTLED), and records an
   * OVERRUN governance event when the actual cost exceeds the reservation.
   */
  function settleAttemptInternal(
    attempt: CallAttemptEntity,
    receipt: ReceiptInput,
    receivedAt: string,
  ): LedgerEntryEntity {
    assertMoney(receipt.actualAmount, "receipt.actualAmount");
    const reservation = readReservation(attempt.reservationId);
    if (!reservation) {
      throw new InvalidCallStateError(
        `Call attempt ${JSON.stringify(attempt.callAttemptId)} references no reservation; refusing to settle.`,
      );
    }
    if (reservation.state !== "OPEN") {
      throw new AlreadySettledError(
        `Reservation ${JSON.stringify(reservation.reservationId)} is ${reservation.state}; refusing a second settlement.`,
      );
    }
    if (receipt.actualAmount.currency !== reservation.amount.currency) {
      throw new CurrencyMismatchError(
        "settlement",
        reservation.amount.currency,
        receipt.actualAmount.currency,
      );
    }
    const existing = readLedgerByLogicalOperation(attempt.logicalPaidOperationId);
    if (existing) {
      throw new AlreadySettledError(
        `Paid operation ${JSON.stringify(attempt.logicalPaidOperationId)} already has ledger entry ` +
          `${JSON.stringify(existing.ledgerEntryId)}; the same logical operation is bought once.`,
      );
    }

    const intent = readIntentByLogical(attempt.logicalPaidOperationId);
    const provider = intent ? intent.provider : "";
    const storedReceipt = insertReceipt(attempt, provider, receipt, receivedAt);
    const ledgerEntryId = mintId("ledger");
    connection.db
      .prepare(
        "INSERT INTO ledger_entry (ledger_entry_id, call_attempt_id, receipt_id, project_id, " +
          "logical_paid_operation_id, provider, amount_micros, currency, settled_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        ledgerEntryId,
        attempt.callAttemptId,
        storedReceipt.receiptId,
        attempt.projectId,
        attempt.logicalPaidOperationId,
        provider,
        receipt.actualAmount.micros,
        receipt.actualAmount.currency,
        receivedAt,
      );
    connection.db
      .prepare("UPDATE call_attempt SET state = ?, state_updated_at = ? WHERE call_attempt_id = ?")
      .run(receipt.outcome, receivedAt, attempt.callAttemptId);
    connection.db
      .prepare("UPDATE reservation SET state = 'SETTLED', closed_at = ? WHERE reservation_id = ?")
      .run(receivedAt, reservation.reservationId);

    if (receipt.actualAmount.micros > reservation.amount.micros) {
      const overrun = receipt.actualAmount.micros - reservation.amount.micros;
      connection.db
        .prepare(
          "INSERT INTO cost_governance_event (governance_event_id, project_id, kind, call_attempt_id, " +
            "ledger_entry_id, note, recorded_at) VALUES (?, ?, 'OVERRUN', ?, ?, ?, ?)",
        )
        .run(
          mintId("governance"),
          attempt.projectId,
          attempt.callAttemptId,
          ledgerEntryId,
          `actual ${receipt.actualAmount.micros} ${receipt.actualAmount.currency} micros exceeded ` +
            `approvedMaxAmount ${reservation.amount.micros} ${reservation.amount.currency} micros by ${overrun} micros`,
          receivedAt,
        );
    }

    const row = connection.db
      .prepare("SELECT * FROM ledger_entry WHERE ledger_entry_id = ?")
      .get(ledgerEntryId) as unknown as LedgerRow | undefined;
    if (!row) {
      throw new InvalidCallStateError("ledger entry insert did not persist; rolling back.");
    }
    return mapLedger(row);
  }

  const api: CostGovernanceApi = {
    async estimatePaidRequest(input: EstimateRequestInput): Promise<CostEstimateEntity> {
      const projectId = requireNonEmpty(input.projectId, "projectId");
      const logicalPaidOperationId = requireNonEmpty(
        input.logicalPaidOperationId,
        "logicalPaidOperationId",
      );
      const provider = requireNonEmpty(input.provider, "provider");
      const model = requireNonEmpty(input.model, "model");
      const credentialAlias = requireNonEmpty(input.credentialAlias, "credentialAlias");
      const canonicalRequestHash = computeCanonicalRequestHash(input.requestPayload);
      const providerIdempotencyKey =
        input.providerIdempotencyKey ??
        deriveProviderIdempotencyKey({
          logicalPaidOperationId,
          canonicalRequestHash,
          provider,
          model,
        });
      if (input.priceSource === null) {
        throw new EstimateMissingError(logicalPaidOperationId, "logicalOperation");
      }
      const priceSource = validatePriceSource(input.priceSource);
      const createdAt = now();

      return lock.runExclusive(() =>
        inTransaction(connection, () => {
          assertProjectExists(projectId);
          const existing = readIntentByLogical(logicalPaidOperationId);
          if (existing) {
            if (
              existing.canonicalRequestHash !== canonicalRequestHash ||
              existing.provider !== provider ||
              existing.model !== model ||
              existing.providerIdempotencyKey !== providerIdempotencyKey
            ) {
              throw new PaidOperationIdentityConflictError(
                logicalPaidOperationId,
                "canonicalRequestHash/provider/model/providerIdempotencyKey differ",
              );
            }
            const latest = readLatestEstimate(existing.intentId);
            if (latest && samePriceSource(latest, priceSource)) {
              return latest;
            }
            return insertEstimateWithIdentity(existing, priceSource, createdAt);
          }

          const intentId = mintId("intent");
          connection.db
            .prepare(
              "INSERT INTO paid_call_intent (intent_id, project_id, logical_paid_operation_id, " +
                "canonical_request_hash, provider, model, credential_alias, provider_idempotency_key, created_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
              intentId,
              projectId,
              logicalPaidOperationId,
              canonicalRequestHash,
              provider,
              model,
              credentialAlias,
              providerIdempotencyKey,
              createdAt,
            );
          const intent = readIntentByLogical(logicalPaidOperationId);
          if (!intent) {
            throw new InvalidCallStateError(
              "paid-call intent insert did not persist; rolling back.",
            );
          }
          return insertEstimateWithIdentity(intent, priceSource, createdAt);
        }),
      );
    },

    async approveEstimate(
      estimateId: string,
      decision: OperatorApprovalDecision,
    ): Promise<ApprovalEntity> {
      assertMoney(decision.approvedMaxAmount, "approvedMaxAmount");
      if (decision.operatorConfirmed !== true) {
        throw new ApprovalInvalidError(
          "An approval requires an explicit local operator decision (operatorConfirmed: true); " +
            "a configuration file or an automated caller can never approve.",
        );
      }
      const approverRef = requireNonEmpty(decision.approverRef, "approverRef");
      const createdAt = now();

      return lock.runExclusive(() =>
        inTransaction(connection, () => {
          const estimate = readEstimate(estimateId);
          if (!estimate) {
            throw new EstimateMissingError(estimateId, "estimate");
          }
          if (estimate.estimatedAmount.currency !== decision.approvedMaxAmount.currency) {
            throw new CurrencyMismatchError(
              "approval",
              estimate.estimatedAmount.currency,
              decision.approvedMaxAmount.currency,
            );
          }
          const intent = readIntentById(estimate.intentId);
          if (!intent) {
            throw new InvalidCallStateError(
              `Estimate ${JSON.stringify(estimateId)} references missing intent; approving fails closed.`,
            );
          }
          const approvalId = mintId("approval");
          connection.db
            .prepare(
              "INSERT INTO approval (approval_id, estimate_id, intent_id, project_id, " +
                "logical_paid_operation_id, approved_max_micros, currency, approver_kind, approver_ref, " +
                "channel, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'local_human_operator', ?, 'local_cli', ?)",
            )
            .run(
              approvalId,
              estimate.estimateId,
              estimate.intentId,
              estimate.projectId,
              intent.logicalPaidOperationId,
              decision.approvedMaxAmount.micros,
              decision.approvedMaxAmount.currency,
              approverRef,
              createdAt,
            );
          const stored = readApproval(approvalId);
          if (!stored) {
            throw new InvalidCallStateError("approval insert did not persist; rolling back.");
          }
          return stored;
        }),
      );
    },

    reserveBudget(approvalId: string): Promise<ReservationEntity> {
      return lock.runExclusive(() =>
        inTransaction(connection, () => {
          const approval = readApproval(approvalId);
          if (!approval) {
            throw new ApprovalRequiredError(
              `No approval with id ${JSON.stringify(approvalId)} exists; the call fails closed and no socket is opened.`,
              approvalId,
            );
          }
          const estimate = readEstimate(approval.estimateId);
          if (!estimate) {
            throw new EstimateMissingError(approval.estimateId, "estimate");
          }
          if (estimate.estimatedAmount.currency !== approval.approvedMaxAmount.currency) {
            throw new CurrencyMismatchError(
              "reservation",
              estimate.estimatedAmount.currency,
              approval.approvedMaxAmount.currency,
            );
          }
          if (approval.approvedMaxAmount.micros < estimate.estimatedAmount.micros) {
            throw new ApprovedMaxBelowEstimateError(
              approval.approvedMaxAmount.micros,
              estimate.estimatedAmount.micros,
              estimate.estimatedAmount.currency,
            );
          }
          assertNoActiveViolation(approval.projectId);
          const existingReservation = readReservationByApproval(approvalId);
          if (existingReservation) {
            throw new AlreadyReservedError(approvalId, existingReservation.reservationId);
          }
          const available = computeAvailableMicros(
            approval.projectId,
            approval.approvedMaxAmount.currency,
          );
          if (available < approval.approvedMaxAmount.micros) {
            throw new InsufficientBudgetError(
              approval.projectId,
              approval.approvedMaxAmount.currency,
              available,
              approval.approvedMaxAmount.micros,
            );
          }
          const intent = readIntentByLogical(approval.logicalPaidOperationId);
          if (!intent) {
            throw new InvalidCallStateError(
              `Approval ${JSON.stringify(approvalId)} references missing intent; the reservation fails closed.`,
            );
          }

          const createdAt = now();
          const reservationId = mintId("reservation");
          connection.db
            .prepare(
              "INSERT INTO reservation (reservation_id, approval_id, intent_id, project_id, " +
                "amount_micros, currency, state, created_at, closed_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?, NULL)",
            )
            .run(
              reservationId,
              approval.approvalId,
              approval.intentId,
              approval.projectId,
              approval.approvedMaxAmount.micros,
              approval.approvedMaxAmount.currency,
              createdAt,
            );
          // Attempt #1 is created in the same transaction, so the reservation is
          // committed before any path can enter DISPATCHING.
          connection.db
            .prepare(
              "INSERT INTO call_attempt (call_attempt_id, reservation_id, intent_id, project_id, " +
                "logical_paid_operation_id, provider_idempotency_key, attempt_number, state, created_at, " +
                "state_updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 'APPROVED', ?, ?)",
            )
            .run(
              mintId("attempt"),
              reservationId,
              approval.intentId,
              approval.projectId,
              approval.logicalPaidOperationId,
              intent.providerIdempotencyKey,
              createdAt,
              createdAt,
            );

          const stored = readReservation(reservationId);
          if (!stored) {
            throw new InvalidCallStateError("reservation insert did not persist; rolling back.");
          }
          return stored;
        }),
      );
    },

    beginDispatch(reservationId: string): Promise<CallAttemptEntity> {
      return lock.runExclusive(() =>
        inTransaction(connection, () => {
          const reservation = readReservation(reservationId);
          if (!reservation) {
            throw new InvalidCallStateError(
              `No reservation with id ${JSON.stringify(reservationId)} exists; refusing to dispatch.`,
            );
          }
          if (reservation.state === "SETTLED") {
            throw new AlreadySettledError(
              `Reservation ${JSON.stringify(reservationId)} is settled; refusing a second dispatch.`,
            );
          }
          if (reservation.state !== "OPEN") {
            throw new InvalidCallStateError(
              `Reservation ${JSON.stringify(reservationId)} is ${reservation.state}; refusing to dispatch.`,
            );
          }
          const approval = readApproval(reservation.approvalId);
          if (!approval) {
            throw new ApprovalRequiredError(
              `Reservation ${JSON.stringify(reservationId)} references no approval; dispatch fails closed.`,
              reservation.approvalId,
            );
          }
          const attempt = readLatestAttempt(reservationId);
          if (!attempt) {
            throw new InvalidCallStateError(
              `Reservation ${JSON.stringify(reservationId)} has no call attempt; refusing to dispatch.`,
            );
          }
          if (attempt.state === "DISPATCHING") {
            throw new InvalidCallStateError(
              `Call attempt ${JSON.stringify(attempt.callAttemptId)} is already DISPATCHING; ` +
                `refusing a second concurrent dispatch of the same attempt.`,
            );
          }
          if (attempt.state === "SUCCEEDED") {
            throw new AlreadySettledError(
              `Call attempt ${JSON.stringify(attempt.callAttemptId)} already SUCCEEDED; nothing to dispatch.`,
            );
          }
          if (attempt.state === "UNKNOWN") {
            throw new UnknownRequiresReconciliationError(attempt.callAttemptId);
          }

          const boundEstimate = readEstimate(approval.estimateId);
          if (!boundEstimate) {
            throw new EstimateMissingError(approval.estimateId, "estimate");
          }
          const currentEstimate = readLatestEstimate(reservation.intentId);
          if (!currentEstimate) {
            throw new EstimateMissingError(attempt.logicalPaidOperationId, "logicalOperation");
          }
          if (currentEstimate.estimateId !== boundEstimate.estimateId) {
            throw new EstimateSupersededError(
              approval.approvalId,
              boundEstimate.estimateId,
              currentEstimate.estimateId,
            );
          }
          if (currentEstimate.estimatedAmount.currency !== approval.approvedMaxAmount.currency) {
            throw new CurrencyMismatchError(
              "dispatch",
              currentEstimate.estimatedAmount.currency,
              approval.approvedMaxAmount.currency,
            );
          }
          if (approval.approvedMaxAmount.micros < currentEstimate.estimatedAmount.micros) {
            throw new ApprovedMaxBelowEstimateError(
              approval.approvedMaxAmount.micros,
              currentEstimate.estimatedAmount.micros,
              currentEstimate.estimatedAmount.currency,
            );
          }
          if (attempt.state !== "APPROVED") {
            // FAILED_DEFINITE is only reachable with a closed reservation
            // (settled with known cost, or released after reconciliation); a
            // retry is an explicit reconcile(retry_authorized) on the held
            // reservation, never a plain re-dispatch.
            throw new InvalidCallStateError(
              `beginDispatch requires an APPROVED attempt; ${JSON.stringify(attempt.callAttemptId)} is ` +
                `${attempt.state}; a retry after reconciliation is an explicit reconcile(retry_authorized).`,
            );
          }
          assertNoActiveViolation(reservation.projectId);

          const dispatchedAt = now();
          connection.db
            .prepare(
              "UPDATE call_attempt SET state = 'DISPATCHING', state_updated_at = ? WHERE call_attempt_id = ?",
            )
            .run(dispatchedAt, attempt.callAttemptId);
          return { ...attempt, state: "DISPATCHING", stateUpdatedAt: dispatchedAt };
        }),
      );
    },

    markUnknown(callAttemptId: string): Promise<CallAttemptEntity> {
      return lock.runExclusive(() =>
        inTransaction(connection, () => {
          const attempt = readCallAttempt(callAttemptId);
          if (!attempt) {
            throw new InvalidCallStateError(
              `No call attempt with id ${JSON.stringify(callAttemptId)} exists.`,
            );
          }
          if (attempt.state !== "DISPATCHING") {
            throw new InvalidCallStateError(
              `markUnknown requires a DISPATCHING attempt; ${JSON.stringify(callAttemptId)} is ${attempt.state}. ` +
                `A timeout, crash or lost response after send is UNKNOWN, never FAILED (ACR section 6.7).`,
            );
          }
          const updatedAt = now();
          connection.db
            .prepare(
              "UPDATE call_attempt SET state = 'UNKNOWN', state_updated_at = ? WHERE call_attempt_id = ?",
            )
            .run(updatedAt, callAttemptId);
          return { ...attempt, state: "UNKNOWN", stateUpdatedAt: updatedAt };
        }),
      );
    },

    async settleReceipt(callAttemptId: string, receipt: ReceiptInput): Promise<LedgerEntryEntity> {
      assertMoney(receipt.actualAmount, "receipt.actualAmount");
      if (receipt.outcome !== "SUCCEEDED" && receipt.outcome !== "FAILED_DEFINITE") {
        throw new InvalidCallStateError(
          `settleReceipt outcome must be SUCCEEDED or FAILED_DEFINITE, got ${JSON.stringify(receipt.outcome)}.`,
        );
      }
      const receivedAt = receipt.receivedAt ?? now();
      return lock.runExclusive(() =>
        inTransaction(connection, () => {
          const attempt = readCallAttempt(callAttemptId);
          if (!attempt) {
            throw new InvalidCallStateError(
              `No call attempt with id ${JSON.stringify(callAttemptId)} exists.`,
            );
          }
          if (attempt.state === "UNKNOWN") {
            throw new InvalidCallStateError(
              `Call attempt ${JSON.stringify(callAttemptId)} is UNKNOWN; reconcile it before settling ` +
                `(never an automatic rebuy or silent settlement).`,
            );
          }
          if (attempt.state !== "DISPATCHING") {
            throw new InvalidCallStateError(
              `settleReceipt requires a DISPATCHING attempt; ${JSON.stringify(callAttemptId)} is ${attempt.state}.`,
            );
          }
          return settleAttemptInternal(attempt, receipt, receivedAt);
        }),
      );
    },

    reconcile(
      callAttemptId: string,
      disposition: ReconcileDisposition,
    ): Promise<LedgerEntryEntity | null> {
      return lock.runExclusive(() =>
        inTransaction(connection, () => {
          const attempt = readCallAttempt(callAttemptId);
          if (!attempt) {
            throw new InvalidCallStateError(
              `No call attempt with id ${JSON.stringify(callAttemptId)} exists.`,
            );
          }

          if (disposition.kind === "charge_confirmed") {
            if (attempt.state !== "UNKNOWN") {
              throw new InvalidCallStateError(
                `reconcile(charge_confirmed) requires an UNKNOWN attempt; ${JSON.stringify(callAttemptId)} is ${attempt.state}.`,
              );
            }
            assertMoney(disposition.actualCost, "actualCost");
            const receipt: ReceiptInput =
              disposition.receiptReference === undefined
                ? { actualAmount: disposition.actualCost, outcome: "SUCCEEDED" }
                : {
                    actualAmount: disposition.actualCost,
                    outcome: "SUCCEEDED",
                    receiptReference: disposition.receiptReference,
                  };
            return settleAttemptInternal(attempt, receipt, now());
          }

          if (disposition.kind === "no_charge_confirmed") {
            if (attempt.state !== "UNKNOWN") {
              throw new InvalidCallStateError(
                `reconcile(no_charge_confirmed) requires an UNKNOWN attempt; ${JSON.stringify(callAttemptId)} is ${attempt.state}.`,
              );
            }
            const reservation = readReservation(attempt.reservationId);
            if (!reservation) {
              throw new InvalidCallStateError(
                `Call attempt references no reservation; nothing to release.`,
              );
            }
            if (reservation.state !== "OPEN") {
              throw new InvalidCallStateError(
                `Reservation ${JSON.stringify(reservation.reservationId)} is ${reservation.state}; nothing to release.`,
              );
            }
            const resolvedAt = now();
            connection.db
              .prepare(
                "UPDATE reservation SET state = 'RELEASED', closed_at = ? WHERE reservation_id = ?",
              )
              .run(resolvedAt, reservation.reservationId);
            connection.db
              .prepare(
                "UPDATE call_attempt SET state = 'FAILED_DEFINITE', state_updated_at = ? WHERE call_attempt_id = ?",
              )
              .run(resolvedAt, attempt.callAttemptId);
            return null;
          }

          if (disposition.kind === "retry_authorized") {
            // ACR §6.7: from UNKNOWN, where the provider guarantees an
            // idempotent retry, retry with the SAME idempotency key. This is
            // the same purchase: the same reservation, approval and intent are
            // reused, and the ledger entry stays unique per logical operation.
            if (attempt.state !== "UNKNOWN") {
              throw new InvalidCallStateError(
                `reconcile(retry_authorized) requires an UNKNOWN attempt; ${JSON.stringify(callAttemptId)} is ${attempt.state}.`,
              );
            }
            const reservation = readReservation(attempt.reservationId);
            if (!reservation) {
              throw new InvalidCallStateError(
                `Call attempt references no reservation; refusing a retry.`,
              );
            }
            if (reservation.state !== "OPEN") {
              throw new InvalidCallStateError(
                `Reservation ${JSON.stringify(reservation.reservationId)} is ${reservation.state}; refusing a retry.`,
              );
            }
            assertNoActiveViolation(reservation.projectId);
            const retriedAt = now();
            connection.db
              .prepare(
                "INSERT INTO call_attempt (call_attempt_id, reservation_id, intent_id, project_id, " +
                  "logical_paid_operation_id, provider_idempotency_key, attempt_number, state, created_at, " +
                  "state_updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'APPROVED', ?, ?)",
              )
              .run(
                mintId("attempt"),
                reservation.reservationId,
                reservation.intentId,
                reservation.projectId,
                attempt.logicalPaidOperationId,
                attempt.providerIdempotencyKey,
                attempt.attemptNumber + 1,
                retriedAt,
                retriedAt,
              );
            const retry = readLatestAttempt(reservation.reservationId);
            if (!retry) {
              throw new InvalidCallStateError(
                "retry attempt insert did not persist; rolling back.",
              );
            }
            connection.db
              .prepare(
                "UPDATE call_attempt SET state = 'DISPATCHING', state_updated_at = ? WHERE call_attempt_id = ?",
              )
              .run(retriedAt, retry.callAttemptId);
            return null;
          }

          // human_disposition: an explicit human act. Appends a DISPOSITION
          // governance event, which clears an active overrun block for the
          // project, and optionally releases an UNKNOWN reservation.
          const note = requireNonEmpty(disposition.note, "human_disposition.note");
          const recordedAt = now();
          const settledEntry = readLedgerByLogicalOperation(attempt.logicalPaidOperationId);
          connection.db
            .prepare(
              "INSERT INTO cost_governance_event (governance_event_id, project_id, kind, call_attempt_id, " +
                "ledger_entry_id, note, recorded_at) VALUES (?, ?, 'DISPOSITION', ?, ?, ?, ?)",
            )
            .run(
              mintId("governance"),
              attempt.projectId,
              attempt.callAttemptId,
              settledEntry ? settledEntry.ledgerEntryId : null,
              note,
              recordedAt,
            );
          if (disposition.releasesReservation === true) {
            if (attempt.state !== "UNKNOWN") {
              throw new InvalidCallStateError(
                `human_disposition with releasesReservation requires an UNKNOWN attempt; ` +
                  `${JSON.stringify(callAttemptId)} is ${attempt.state}.`,
              );
            }
            const reservation = readReservation(attempt.reservationId);
            if (reservation && reservation.state === "OPEN") {
              connection.db
                .prepare(
                  "UPDATE reservation SET state = 'RELEASED', closed_at = ? WHERE reservation_id = ?",
                )
                .run(recordedAt, reservation.reservationId);
            }
          }
          return null;
        }),
      );
    },

    async recordCostEvent(event: CostEventInput): Promise<CostEventEntity> {
      const projectId = requireEventString(event.projectId, "projectId");
      const logicalPaidOperationId = requireEventString(
        event.logicalPaidOperationId,
        "logicalPaidOperationId",
      );
      const provider = requireEventString(event.provider, "provider");
      const unit = requireEventString(event.unit, "unit");
      const credentialAlias = requireEventString(event.credentialAlias, "credentialAlias");
      const sessionId = requireEventString(event.sessionId, "sessionId");
      const quantity = requireNonNegativeSafeInteger(event.quantity, "quantity");
      assertMoney(event.amount, "amount");
      const occurredAt = event.occurredAt ?? now();

      return lock.runExclusive(() =>
        inTransaction(connection, () => {
          assertProjectExists(projectId);
          const eventId = mintId("costEvent");
          connection.db
            .prepare(
              "INSERT INTO cost_event (event_id, project_id, logical_paid_operation_id, revision_id, shot_id, " +
                "provider, unit, quantity, amount_micros, currency, credential_alias, session_id, " +
                "acceptance_ref, repair_round_ref, cache_event_ref, escalation_ref, occurred_at) " +
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
              eventId,
              projectId,
              logicalPaidOperationId,
              event.revisionId ?? null,
              event.shotId ?? null,
              provider,
              unit,
              quantity,
              event.amount.micros,
              event.amount.currency,
              credentialAlias,
              sessionId,
              event.acceptanceRef ?? null,
              event.repairRoundRef ?? null,
              event.cacheEventRef ?? null,
              event.escalationRef ?? null,
              occurredAt,
            );
          const row = connection.db
            .prepare("SELECT * FROM cost_event WHERE event_id = ?")
            .get(eventId) as unknown as CostEventRow | undefined;
          if (!row) {
            throw new InvalidCallStateError("cost event insert did not persist; rolling back.");
          }
          return mapCostEvent(row);
        }),
      );
    },

    async setProjectBudget(projectId: string, budget: Money): Promise<void> {
      requireNonEmpty(projectId, "projectId");
      assertMoney(budget, "budget");
      const updatedAt = now();
      return lock.runExclusive(() =>
        inTransaction(connection, () => {
          upsertBudgetInternal(projectId, budget, updatedAt);
        }),
      );
    },

    async applyConfigFile(projectId: string, configPath: string): Promise<void> {
      const config = readCostGovernanceConfigFile(configPath);
      if (config.budget !== undefined) {
        const budget: Money = {
          currency: config.budget.currency,
          micros: config.budget.amountMicros,
        };
        assertMoney(budget, "config.budget");
        const updatedAt = now();
        await lock.runExclusive(() =>
          inTransaction(connection, () => {
            upsertBudgetInternal(projectId, budget, updatedAt);
          }),
        );
      }
    },

    getIntentByLogicalOperation(logicalPaidOperationId: string): PaidCallIntentEntity | null {
      return readIntentByLogical(logicalPaidOperationId);
    },

    getEstimate(estimateId: string): CostEstimateEntity | null {
      return readEstimate(estimateId);
    },

    getApproval(approvalId: string): ApprovalEntity | null {
      return readApproval(approvalId);
    },

    getReservation(reservationId: string): ReservationEntity | null {
      return readReservation(reservationId);
    },

    getCallAttempt(callAttemptId: string): CallAttemptEntity | null {
      return readCallAttempt(callAttemptId);
    },

    isPaidCallBlocked(projectId: string): boolean {
      const latest = readLatestGovernanceEvent(projectId);
      return latest !== null && latest.kind === "OVERRUN";
    },

    describeProjectCosts(projectId: string): ProjectCostSummary {
      const currencies = (
        connection.db
          .prepare(
            "SELECT currency FROM project_budget WHERE project_id = ? " +
              "UNION SELECT currency FROM reservation WHERE project_id = ? " +
              "UNION SELECT currency FROM ledger_entry WHERE project_id = ? " +
              "ORDER BY currency",
          )
          .all(projectId, projectId, projectId) as unknown as Array<{ currency: string }>
      ).map((row) => row.currency);

      const costs: ProjectCurrencyCosts[] = currencies.map((currency) => {
        const budgetRow = connection.db
          .prepare(
            "SELECT amount_micros AS amount FROM project_budget WHERE project_id = ? AND currency = ?",
          )
          .get(projectId, currency) as unknown as { amount: number } | undefined;
        const openRow = connection.db
          .prepare(
            "SELECT COALESCE(SUM(amount_micros), 0) AS amount FROM reservation " +
              "WHERE project_id = ? AND currency = ? AND state = 'OPEN'",
          )
          .get(projectId, currency) as unknown as { amount: number };
        const settledRow = connection.db
          .prepare(
            "SELECT COALESCE(SUM(amount_micros), 0) AS amount FROM ledger_entry " +
              "WHERE project_id = ? AND currency = ?",
          )
          .get(projectId, currency) as unknown as { amount: number };
        const budgetMicros = budgetRow?.amount ?? 0;
        return {
          currency,
          budgetMicros,
          openReservedMicros: openRow.amount,
          settledSpendMicros: settledRow.amount,
          availableMicros: asSafeInteger(
            budgetMicros - openRow.amount - settledRow.amount,
            "available budget",
          ),
        };
      });

      const latest = readLatestGovernanceEvent(projectId);
      const active = latest !== null && latest.kind === "OVERRUN";
      return {
        projectId,
        violation: {
          active,
          note: active && latest ? latest.note : null,
          recordedAt: active && latest ? latest.recorded_at : null,
        },
        currencies: costs,
      };
    },
  };

  return api;
}
