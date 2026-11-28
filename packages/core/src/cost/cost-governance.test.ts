// FP31-cost-events-paid-governance — tests for the paid-resource governance
// contract (ACR-FACTORY-FP31-001 §6; node document §10/§11).
//
// Every case asserts stored state (a project-store/state node requires
// Code + Test + State evidence, PROOF_PROTOCOL.md §3). No network call is made
// and no provider code exists in this module; "dispatch" here is the Core-side
// state gate FP47 calls before it opens anything.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  insertRevision,
  openProjectStore,
  runMigrations,
  type ProjectSnapshot,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  ApprovalRequiredError,
  AlreadyReservedError,
  ApprovedMaxBelowEstimateError,
  CostGovernanceError,
  CostGovernanceViolationError,
  CurrencyMismatchError,
  EstimateMissingError,
  EstimateSupersededError,
  InsufficientBudgetError,
  InvalidCallStateError,
  UnknownRequiresReconciliationError,
  createCostGovernanceApi,
  type ApprovalEntity,
  type CostEstimateEntity,
  type CostGovernanceApi,
  type PriceSourceInput,
  type ReservationEntity,
} from "./index.js";

const PROJECT_ID = "proj-fp31";
const OPERATOR = "operator-alice";

let tempDir: string;
let connection: ProjectStoreConnection;
let api: CostGovernanceApi;

function openMigratedStore(name: string): ProjectStoreConnection {
  const opened = openProjectStore(join(tempDir, `${name}.sqlite`));
  runMigrations(opened);
  opened.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT_ID, "0.1", "{}", 42);
  return opened;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp31-"));
  connection = openMigratedStore("store");
  api = createCostGovernanceApi({ connection });
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

function countRows(table: string): number {
  const row = connection.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as unknown as {
    count: number;
  };
  return row.count;
}

function scalarState(table: string, idColumn: string, id: string): string | null {
  const row = connection.db
    .prepare(`SELECT state FROM ${table} WHERE ${idColumn} = ?`)
    .get(id) as unknown as { state: string } | undefined;
  return row ? row.state : null;
}

function priceSnapshot(
  unitMicros: number,
  options: { currency?: string; quantity?: number } = {},
): PriceSourceInput {
  return {
    kind: "PRICE_TABLE_SNAPSHOT",
    pricingVersionOrDate: "2026-10-01",
    unitPrice: { currency: options.currency ?? "USD", micros: unitMicros },
    quantity: options.quantity ?? 1,
    sourceReference: "price-table:snapshot-2026-10-01",
  };
}

async function estimateOperation(
  logicalId: string,
  unitMicros: number,
  options: {
    currency?: string;
    quantity?: number;
    provider?: string;
    model?: string;
    payload?: unknown;
  } = {},
): Promise<CostEstimateEntity> {
  return api.estimatePaidRequest({
    projectId: PROJECT_ID,
    logicalPaidOperationId: logicalId,
    provider: options.provider ?? "provider-a",
    model: options.model ?? "model-a",
    requestPayload: options.payload ?? { prompt: logicalId },
    credentialAlias: "alias-main",
    priceSource: priceSnapshot(unitMicros, {
      ...(options.currency !== undefined ? { currency: options.currency } : {}),
      ...(options.quantity !== undefined ? { quantity: options.quantity } : {}),
    }),
  });
}

async function approveOperation(
  estimate: CostEstimateEntity,
  maxMicros: number,
): Promise<ApprovalEntity> {
  return api.approveEstimate(estimate.estimateId, {
    approvedMaxAmount: { currency: estimate.estimatedAmount.currency, micros: maxMicros },
    approverRef: OPERATOR,
    operatorConfirmed: true,
  });
}

async function plan(
  logicalId: string,
  unitMicros: number,
  options: { maxMicros?: number; currency?: string } = {},
): Promise<{
  estimate: CostEstimateEntity;
  approval: ApprovalEntity;
  reservation: ReservationEntity;
}> {
  const estimate = await estimateOperation(logicalId, unitMicros, {
    ...(options.currency !== undefined ? { currency: options.currency } : {}),
  });
  const approval = await approveOperation(estimate, options.maxMicros ?? unitMicros);
  const reservation = await api.reserveBudget(approval.approvalId);
  return { estimate, approval, reservation };
}

async function rejectionCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    throw new Error("expected the call to be refused, but it resolved");
  } catch (error) {
    if (error instanceof CostGovernanceError) {
      return error.code;
    }
    throw error;
  }
}

describe("FP31 migration storage (State evidence)", () => {
  it("migration 008 creates the accounting tables after every lower-numbered migration", () => {
    expect(countRows("paid_call_intent")).toBe(0);
    for (const table of [
      "paid_call_intent",
      "cost_estimate",
      "approval",
      "reservation",
      "call_attempt",
      "call_receipt",
      "ledger_entry",
      "cost_event",
      "project_budget",
      "cost_governance_event",
    ]) {
      const row = connection.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table) as unknown as { name: string } | undefined;
      expect(row?.name).toBe(table);
    }

    const ledgerDdl = connection.db
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'ledger_entry'")
      .get() as unknown as { sql: string };
    expect(ledgerDdl.sql).toMatch(/logical_paid_operation_id TEXT NOT NULL UNIQUE/);
    expect(ledgerDdl.sql).toMatch(/currency TEXT NOT NULL CHECK/);

    // Database-level "bought once": a second ledger row for one logical
    // operation is impossible even by direct SQL.
    connection.db
      .prepare(
        "INSERT INTO paid_call_intent (intent_id, project_id, logical_paid_operation_id, " +
          "canonical_request_hash, provider, model, credential_alias, provider_idempotency_key, created_at) " +
          "VALUES ('i1', ?, 'op-sql', 'h', 'p', 'm', 'a', 'k', 't')",
      )
      .run(PROJECT_ID);
    connection.db
      .prepare(
        "INSERT INTO cost_estimate (estimate_id, intent_id, project_id, price_source_kind, provider, model, " +
          "pricing_version_or_date, unit_price_micros, currency, quantity, estimated_amount_micros, " +
          "source_reference, created_at) VALUES ('e1', 'i1', ?, 'PROVIDER_QUOTE', 'p', 'm', 'd', 1, 'USD', 1, 1, 'r', 't')",
      )
      .run(PROJECT_ID);
    connection.db
      .prepare(
        "INSERT INTO approval (approval_id, estimate_id, intent_id, project_id, logical_paid_operation_id, " +
          "approved_max_micros, currency, approver_kind, approver_ref, channel, created_at) " +
          "VALUES ('a1', 'e1', 'i1', ?, 'op-sql', 1, 'USD', 'local_human_operator', 'op', 'local_cli', 't')",
      )
      .run(PROJECT_ID);
    connection.db
      .prepare(
        "INSERT INTO reservation (reservation_id, approval_id, intent_id, project_id, amount_micros, currency, " +
          "state, created_at, closed_at) VALUES ('r1', 'a1', 'i1', ?, 1, 'USD', 'OPEN', 't', NULL)",
      )
      .run(PROJECT_ID);
    connection.db
      .prepare(
        "INSERT INTO call_attempt (call_attempt_id, reservation_id, intent_id, project_id, " +
          "logical_paid_operation_id, provider_idempotency_key, attempt_number, state, created_at, state_updated_at) " +
          "VALUES ('c1', 'r1', 'i1', ?, 'op-sql', 'k', 1, 'DISPATCHING', 't', 't')",
      )
      .run(PROJECT_ID);
    connection.db
      .prepare(
        "INSERT INTO call_receipt (receipt_id, call_attempt_id, project_id, logical_paid_operation_id, provider, " +
          "amount_micros, currency, receipt_reference, received_at) VALUES ('rc1', 'c1', ?, 'op-sql', 'p', 1, 'USD', NULL, 't')",
      )
      .run(PROJECT_ID);
    const insertLedger = connection.db.prepare(
      "INSERT INTO ledger_entry (ledger_entry_id, call_attempt_id, receipt_id, project_id, " +
        "logical_paid_operation_id, provider, amount_micros, currency, settled_at) " +
        "VALUES (?, 'c1', 'rc1', ?, 'op-sql', 'p', 1, 'USD', 't')",
    );
    insertLedger.run("l1", PROJECT_ID);
    expect(() => insertLedger.run("l2", PROJECT_ID)).toThrow(/UNIQUE|constraint/i);
  });
});

describe("FP31 missing steps fail closed", () => {
  it("a payable request without a snapshot or a quote has no estimate and fails closed", async () => {
    await expect(
      api.estimatePaidRequest({
        projectId: PROJECT_ID,
        logicalPaidOperationId: "op-no-price",
        provider: "provider-a",
        model: "model-a",
        requestPayload: { prompt: "x" },
        credentialAlias: "alias-main",
        priceSource: null,
      }),
    ).rejects.toBeInstanceOf(EstimateMissingError);

    expect(countRows("paid_call_intent")).toBe(0);
    expect(countRows("cost_estimate")).toBe(0);
    expect(countRows("approval")).toBe(0);
  });

  it("an UNKNOWN price-source kind is refused before any row is written", async () => {
    const code = await rejectionCode(
      api.estimatePaidRequest({
        projectId: PROJECT_ID,
        logicalPaidOperationId: "op-bad-kind",
        provider: "provider-a",
        model: "model-a",
        requestPayload: {},
        credentialAlias: "alias-main",
        priceSource: { ...priceSnapshot(100), kind: "GUESS" as never },
      }),
    );
    expect(code).toBe("money_invalid");
    expect(countRows("cost_estimate")).toBe(0);
  });

  it("a payable call without an approval fails closed and writes no reservation", async () => {
    await estimateOperation("op-no-approval", 100_000);
    const code = await rejectionCode(api.reserveBudget("missing-approval"));
    expect(code).toBe("approval_required");
    expect(countRows("reservation")).toBe(0);
    expect(countRows("call_attempt")).toBe(0);
  });

  it("a reservation whose bound estimate is missing fails closed (store-level guard)", async () => {
    const estimate = await estimateOperation("op-lost-estimate", 100_000);
    const approval = await approveOperation(estimate, 100_000);

    // Simulate a corrupted store: delete the referenced estimate row with the
    // FK check temporarily disabled, then re-enable it before calling the API.
    connection.db.exec("PRAGMA foreign_keys = OFF");
    connection.db
      .prepare("DELETE FROM cost_estimate WHERE estimate_id = ?")
      .run(estimate.estimateId);
    connection.db.exec("PRAGMA foreign_keys = ON");
    const foreignKeys = connection.db.prepare("PRAGMA foreign_keys").get() as unknown as {
      foreign_keys: number;
    };
    expect(foreignKeys.foreign_keys).toBe(1);

    await expect(api.reserveBudget(approval.approvalId)).rejects.toBeInstanceOf(
      EstimateMissingError,
    );
    expect(countRows("reservation")).toBe(0);
  });
});

describe("FP31 budget and atomic reservation", () => {
  it("a new project's paid budget is 0; a positive estimate is refused, a genuinely zero estimate proceeds", async () => {
    const zero = await plan("op-zero", 0, { maxMicros: 0 });
    expect(countRows("project_budget")).toBe(0);
    const dispatched = await api.beginDispatch(zero.reservation.reservationId);
    expect(dispatched.state).toBe("DISPATCHING");
    const summaryAfterZero = api.describeProjectCosts(PROJECT_ID);
    const usdZero = summaryAfterZero.currencies.find((entry) => entry.currency === "USD");
    expect(usdZero).toBeDefined();
    expect(usdZero?.budgetMicros).toBe(0);
    expect(usdZero?.openReservedMicros).toBe(0);
    expect(usdZero?.availableMicros).toBe(0);

    const estimate = await estimateOperation("op-positive", 1);
    const approval = await approveOperation(estimate, 1);
    await expect(api.reserveBudget(approval.approvalId)).rejects.toBeInstanceOf(
      InsufficientBudgetError,
    );
    expect(countRows("reservation")).toBe(1);
  });

  it("two concurrent approved calls cannot both pass the same remaining-budget check", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const estimateA = await estimateOperation("op-conc-a", 600_000);
    const approvalA = await approveOperation(estimateA, 600_000);
    const estimateB = await estimateOperation("op-conc-b", 600_000);
    const approvalB = await approveOperation(estimateB, 600_000);

    const results = await Promise.allSettled([
      api.reserveBudget(approvalA.approvalId),
      api.reserveBudget(approvalB.approvalId),
    ]);
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(InsufficientBudgetError);

    expect(countRows("reservation")).toBe(1);
    expect(countRows("call_attempt")).toBe(1);
    const summary = api.describeProjectCosts(PROJECT_ID);
    const usd = summary.currencies.find((entry) => entry.currency === "USD");
    expect(usd?.openReservedMicros).toBe(600_000);
    expect(usd?.availableMicros).toBe(400_000);
  });

  it("the reservation row is committed before DISPATCHING; no state exists otherwise", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const { reservation } = await plan("op-order", 400_000);

    // Committed state after reserveBudget: reservation first, attempt APPROVED.
    const committedReservation = api.getReservation(reservation.reservationId);
    expect(committedReservation?.state).toBe("OPEN");
    expect(scalarState("call_attempt", "reservation_id", reservation.reservationId)).toBe(
      "APPROVED",
    );
    const dispatchingBefore = connection.db
      .prepare("SELECT COUNT(*) AS count FROM call_attempt WHERE state = 'DISPATCHING'")
      .get() as unknown as { count: number };
    expect(dispatchingBefore.count).toBe(0);

    // The dispatch gate: a caller may open its socket only after beginDispatch
    // persisted DISPATCHING. (FP31 itself opens nothing; FP47 does.)
    let socketOpened = false;
    const attempt = await api.beginDispatch(reservation.reservationId);
    socketOpened = true;
    expect(socketOpened).toBe(true);
    expect(attempt.state).toBe("DISPATCHING");
    const storedAttempt = api.getCallAttempt(attempt.callAttemptId);
    expect(storedAttempt?.state).toBe("DISPATCHING");
    expect(storedAttempt?.attemptNumber).toBe(1);

    // Ordering invariant, read straight from the store: every DISPATCHING
    // attempt has an existing reservation row.
    const dangling = connection.db
      .prepare(
        "SELECT COUNT(*) AS count FROM call_attempt AS a " +
          "LEFT JOIN reservation AS r ON r.reservation_id = a.reservation_id " +
          "WHERE a.state = 'DISPATCHING' AND r.reservation_id IS NULL",
      )
      .get() as unknown as { count: number };
    expect(dangling.count).toBe(0);
  });

  it("a refused reservation leaves no attempt and the dispatch gate cannot be entered", async () => {
    const estimate = await estimateOperation("op-refused", 900_000);
    const approval = await approveOperation(estimate, 900_000);
    await expect(api.reserveBudget(approval.approvalId)).rejects.toBeInstanceOf(
      InsufficientBudgetError,
    );
    expect(countRows("reservation")).toBe(0);
    expect(countRows("call_attempt")).toBe(0);

    let socketOpened = false;
    try {
      await api.beginDispatch("no-such-reservation");
      socketOpened = true;
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidCallStateError);
    }
    expect(socketOpened).toBe(false);
  });

  it("dispatch refuses an approval below the current estimate and an approval in another currency", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 5_000_000 });
    const { estimate, approval, reservation } = await plan("op-supersede", 300_000);
    expect(approval.approvedMaxAmount.micros).toBe(300_000);

    // A re-priced (higher) estimate supersedes the approved one: the bound
    // estimate is no longer current, so dispatch fails closed for re-approval.
    const repriced = await estimateOperation("op-supersede", 500_000, {
      payload: { prompt: "op-supersede" },
    });
    expect(repriced.estimateId).not.toBe(estimate.estimateId);
    await expect(api.beginDispatch(reservation.reservationId)).rejects.toBeInstanceOf(
      EstimateSupersededError,
    );
    expect(scalarState("call_attempt", "reservation_id", reservation.reservationId)).toBe(
      "APPROVED",
    );

    // Currency mismatch between approval and current estimate fails closed.
    const other = await plan("op-currency", 200_000);
    connection.db
      .prepare("UPDATE approval SET currency = 'EUR' WHERE approval_id = ?")
      .run(other.approval.approvalId);
    await expect(api.beginDispatch(other.reservation.reservationId)).rejects.toBeInstanceOf(
      CurrencyMismatchError,
    );
  });

  it("reserve itself refuses approvedMaxAmount below the estimate", async () => {
    const estimate = await estimateOperation("op-below", 300_000);
    const approval = await approveOperation(estimate, 100_000);
    await expect(api.reserveBudget(approval.approvalId)).rejects.toBeInstanceOf(
      ApprovedMaxBelowEstimateError,
    );
    expect(countRows("reservation")).toBe(0);
  });
});

describe("FP31 settlement and ledger", () => {
  it("settlement releases approvedMaxAmount minus actual and records the ledger entry", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const { estimate, reservation } = await plan("op-settle", 300_000, { maxMicros: 500_000 });
    expect(estimate.estimatedAmount.micros).toBe(300_000);

    const before = api.describeProjectCosts(PROJECT_ID).currencies[0];
    expect(before?.openReservedMicros).toBe(500_000);
    expect(before?.availableMicros).toBe(500_000);

    const attempt = await api.beginDispatch(reservation.reservationId);
    const ledger = await api.settleReceipt(attempt.callAttemptId, {
      actualAmount: { currency: "USD", micros: 200_000 },
      outcome: "SUCCEEDED",
      receiptReference: "provider-receipt-1",
    });
    expect(ledger.amount.micros).toBe(200_000);
    expect(scalarState("call_attempt", "call_attempt_id", attempt.callAttemptId)).toBe("SUCCEEDED");
    expect(scalarState("reservation", "reservation_id", reservation.reservationId)).toBe("SETTLED");

    const after = api.describeProjectCosts(PROJECT_ID).currencies[0];
    expect(after?.openReservedMicros).toBe(0);
    expect(after?.settledSpendMicros).toBe(200_000);
    expect(after?.availableMicros).toBe(800_000);
    expect(countRows("call_receipt")).toBe(1);
    expect(countRows("ledger_entry")).toBe(1);
  });

  it("FAILED_DEFINITE with a known cost settles and releases the difference", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 500_000 });
    const { reservation } = await plan("op-failed-definite", 100_000, { maxMicros: 250_000 });
    const attempt = await api.beginDispatch(reservation.reservationId);
    await api.settleReceipt(attempt.callAttemptId, {
      actualAmount: { currency: "USD", micros: 40_000 },
      outcome: "FAILED_DEFINITE",
    });
    expect(scalarState("call_attempt", "call_attempt_id", attempt.callAttemptId)).toBe(
      "FAILED_DEFINITE",
    );
    const after = api.describeProjectCosts(PROJECT_ID).currencies[0];
    expect(after?.settledSpendMicros).toBe(40_000);
    expect(after?.availableMicros).toBe(460_000);
  });

  it("settlement is impossible twice for one logical operation (bought once)", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const { reservation } = await plan("op-once", 100_000);
    const attempt = await api.beginDispatch(reservation.reservationId);
    await api.settleReceipt(attempt.callAttemptId, {
      actualAmount: { currency: "USD", micros: 100_000 },
      outcome: "SUCCEEDED",
    });
    await expect(
      api.settleReceipt(attempt.callAttemptId, {
        actualAmount: { currency: "USD", micros: 100_000 },
        outcome: "SUCCEEDED",
      }),
    ).rejects.toBeInstanceOf(InvalidCallStateError);
    expect(countRows("ledger_entry")).toBe(1);
  });
});

describe("FP31 overrun and cost-governance violation", () => {
  it("records an overrun, blocks every later payable call across provider and currency, until disposition", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const { estimate, reservation } = await plan("op-overrun", 100_000, { maxMicros: 100_000 });
    expect(estimate.estimatedAmount.micros).toBe(100_000);
    const attempt = await api.beginDispatch(reservation.reservationId);
    const ledger = await api.settleReceipt(attempt.callAttemptId, {
      actualAmount: { currency: "USD", micros: 250_000 },
      outcome: "SUCCEEDED",
    });

    // The overrun is recorded and never absorbed: the ledger keeps the actual.
    expect(ledger.amount.micros).toBe(250_000);
    expect(api.isPaidCallBlocked(PROJECT_ID)).toBe(true);
    const governance = connection.db
      .prepare(
        "SELECT kind, note FROM cost_governance_event WHERE project_id = ? ORDER BY rowid DESC LIMIT 1",
      )
      .get(PROJECT_ID) as unknown as { kind: string; note: string };
    expect(governance.kind).toBe("OVERRUN");
    expect(governance.note).toContain("250000");

    // A later payable call of the same project is blocked even in another
    // currency/provider, while a local zero-cost operation still runs.
    await api.setProjectBudget(PROJECT_ID, { currency: "EUR", micros: 1_000_000 });
    const eurEstimate = await estimateOperation("op-eur-blocked", 10_000, { currency: "EUR" });
    const eurApproval = await approveOperation(eurEstimate, 10_000);
    await expect(api.reserveBudget(eurApproval.approvalId)).rejects.toBeInstanceOf(
      CostGovernanceViolationError,
    );

    const snapshot: ProjectSnapshot = {
      schemaVersion: "0.1",
      id: PROJECT_ID,
      composition: { width: 1920, height: 1080, fps: 30, durationInFrames: 90 },
      seed: 42,
      assets: [],
      shots: [],
    };
    expect(() => insertRevision(connection, { projectId: PROJECT_ID, snapshot })).not.toThrow();

    // An explicit human disposition resolves the violation.
    await api.reconcile(attempt.callAttemptId, {
      kind: "human_disposition",
      note: "operator accepted the overrun after reconciliation",
    });
    expect(api.isPaidCallBlocked(PROJECT_ID)).toBe(false);
    const retriedReservation = await api.reserveBudget(eurApproval.approvalId);
    expect(retriedReservation.state).toBe("OPEN");
  });
});

describe("FP31 UNKNOWN is persistent and never rebought", () => {
  it("keeps its full reservation across a process restart and refuses re-dispatch and re-reservation", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const { reservation, approval } = await plan("op-unknown", 400_000);
    const attempt = await api.beginDispatch(reservation.reservationId);
    await api.markUnknown(attempt.callAttemptId);

    // Restart: close the connection, reopen the same database file.
    const dbPath = connection.dbPath;
    connection.close();
    connection = openProjectStore(dbPath);
    api = createCostGovernanceApi({ connection });

    const reservationAfterRestart = api.getReservation(reservation.reservationId);
    expect(reservationAfterRestart?.state).toBe("OPEN");
    expect(reservationAfterRestart?.amount.micros).toBe(400_000);
    expect(api.getCallAttempt(attempt.callAttemptId)?.state).toBe("UNKNOWN");

    // Never an automatic rebuy.
    await expect(api.beginDispatch(reservation.reservationId)).rejects.toBeInstanceOf(
      UnknownRequiresReconciliationError,
    );
    await expect(api.reserveBudget(approval.approvalId)).rejects.toBeInstanceOf(
      AlreadyReservedError,
    );
    expect(countRows("reservation")).toBe(1);
    expect(countRows("call_receipt")).toBe(0);
    expect(countRows("ledger_entry")).toBe(0);

    // An explicit no-charge reconciliation releases the held reservation.
    await api.reconcile(attempt.callAttemptId, { kind: "no_charge_confirmed" });
    expect(scalarState("reservation", "reservation_id", reservation.reservationId)).toBe(
      "RELEASED",
    );
    const summary = api.describeProjectCosts(PROJECT_ID).currencies[0];
    expect(summary?.openReservedMicros).toBe(0);
    expect(summary?.availableMicros).toBe(1_000_000);
  });

  it("reconcile(charge_confirmed) settles an UNKNOWN operation with its receipt", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const { reservation } = await plan("op-unknown-charge", 300_000);
    const attempt = await api.beginDispatch(reservation.reservationId);
    await api.markUnknown(attempt.callAttemptId);

    const ledger = await api.reconcile(attempt.callAttemptId, {
      kind: "charge_confirmed",
      actualCost: { currency: "USD", micros: 300_000 },
      receiptReference: "provider-receipt-unknown",
    });
    expect(ledger?.amount.micros).toBe(300_000);
    expect(api.getCallAttempt(attempt.callAttemptId)?.state).toBe("SUCCEEDED");
    expect(scalarState("reservation", "reservation_id", reservation.reservationId)).toBe("SETTLED");
    expect(countRows("ledger_entry")).toBe(1);
  });
});

describe("FP31 identity and retry", () => {
  it("a same-operation retry reuses the idempotency key and creates no second charge", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const { reservation } = await plan("op-retry", 400_000);
    const first = await api.beginDispatch(reservation.reservationId);
    await api.markUnknown(first.callAttemptId);

    // The provider guarantees an idempotent retry: dispatch a new attempt with
    // the same key on the same reservation (never a second reservation).
    await api.reconcile(first.callAttemptId, { kind: "retry_authorized" });
    const attempts = connection.db
      .prepare("SELECT * FROM call_attempt WHERE reservation_id = ? ORDER BY attempt_number")
      .all(reservation.reservationId) as unknown as Array<{
      call_attempt_id: string;
      provider_idempotency_key: string;
      state: string;
    }>;
    expect(attempts).toHaveLength(2);
    const [attemptOne, attemptTwo] = attempts;
    expect(attemptTwo?.provider_idempotency_key).toBe(attemptOne?.provider_idempotency_key);
    expect(attemptTwo?.state).toBe("DISPATCHING");
    expect(countRows("reservation")).toBe(1);
    if (!attemptTwo) {
      throw new Error("retry attempt is missing");
    }

    await api.settleReceipt(attemptTwo.call_attempt_id, {
      actualAmount: { currency: "USD", micros: 400_000 },
      outcome: "SUCCEEDED",
    });
    expect(countRows("ledger_entry")).toBe(1);
    const ledger = connection.db
      .prepare("SELECT logical_paid_operation_id FROM ledger_entry")
      .get() as unknown as { logical_paid_operation_id: string };
    expect(ledger.logical_paid_operation_id).toBe("op-retry");
  });

  it("a deliberately regenerated operation is a new logical operation that needs its own approval", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const payload = { prompt: "identical" };
    const first = await api.estimatePaidRequest({
      projectId: PROJECT_ID,
      logicalPaidOperationId: "op-regen-1",
      provider: "provider-a",
      model: "model-a",
      requestPayload: payload,
      credentialAlias: "alias-main",
      priceSource: priceSnapshot(100_000),
    });
    const firstApproval = await approveOperation(first, 100_000);
    const firstReservation = await api.reserveBudget(firstApproval.approvalId);
    expect(firstReservation.state).toBe("OPEN");

    // Same payload, new logical operation: a new intent exists, but it has no
    // approval yet; its own approval is required before any reservation.
    const regenerated = await api.estimatePaidRequest({
      projectId: PROJECT_ID,
      logicalPaidOperationId: "op-regen-2",
      provider: "provider-a",
      model: "model-a",
      requestPayload: payload,
      credentialAlias: "alias-main",
      priceSource: priceSnapshot(100_000),
    });
    expect(regenerated.intentId).not.toBe(first.intentId);
    const approvalsForRegen = connection.db
      .prepare("SELECT COUNT(*) AS count FROM approval WHERE intent_id = ?")
      .get(regenerated.intentId) as unknown as { count: number };
    expect(approvalsForRegen.count).toBe(0);
    await expect(api.reserveBudget("no-approval-yet")).rejects.toBeInstanceOf(
      ApprovalRequiredError,
    );

    const regeneratedApproval = await approveOperation(regenerated, 100_000);
    const reservation = await api.reserveBudget(regeneratedApproval.approvalId);
    expect(reservation.state).toBe("OPEN");
    expect(countRows("paid_call_intent")).toBe(2);
  });

  it("reusing a logicalPaidOperationId with a different identity is refused", async () => {
    await estimateOperation("op-identity", 100_000, { payload: { a: 1 } });
    await expect(
      api.estimatePaidRequest({
        projectId: PROJECT_ID,
        logicalPaidOperationId: "op-identity",
        provider: "provider-a",
        model: "model-a",
        requestPayload: { a: 2 },
        credentialAlias: "alias-main",
        priceSource: priceSnapshot(100_000),
      }),
    ).rejects.toMatchObject({ code: "operation_identity_conflict" });
  });

  it("identical repeated estimation returns the stored estimate instead of accumulating rows", async () => {
    const first = await estimateOperation("op-idempotent", 100_000);
    const second = await estimateOperation("op-idempotent", 100_000);
    expect(second.estimateId).toBe(first.estimateId);
    expect(countRows("cost_estimate")).toBe(1);
    expect(countRows("paid_call_intent")).toBe(1);
  });
});

describe("FP31 persistent state machine", () => {
  it("rejects illegal transitions: unknown from APPROVED, settle from APPROVED/UNKNOWN, dispatch twice", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const { reservation } = await plan("op-states", 100_000);
    const attemptRow = connection.db
      .prepare("SELECT call_attempt_id FROM call_attempt WHERE reservation_id = ?")
      .get(reservation.reservationId) as unknown as { call_attempt_id: string };

    // UNKNOWN is only reachable from DISPATCHING.
    await expect(api.markUnknown(attemptRow.call_attempt_id)).rejects.toBeInstanceOf(
      InvalidCallStateError,
    );
    // Settlement is only reachable from DISPATCHING.
    await expect(
      api.settleReceipt(attemptRow.call_attempt_id, {
        actualAmount: { currency: "USD", micros: 100_000 },
        outcome: "SUCCEEDED",
      }),
    ).rejects.toBeInstanceOf(InvalidCallStateError);

    const dispatched = await api.beginDispatch(reservation.reservationId);
    expect(dispatched.state).toBe("DISPATCHING");
    // A second concurrent dispatch of the same attempt is refused.
    await expect(api.beginDispatch(reservation.reservationId)).rejects.toBeInstanceOf(
      InvalidCallStateError,
    );
    // Settlement of an UNKNOWN attempt must go through reconcile.
    await api.markUnknown(dispatched.callAttemptId);
    await expect(
      api.settleReceipt(dispatched.callAttemptId, {
        actualAmount: { currency: "USD", micros: 50_000 },
        outcome: "SUCCEEDED",
      }),
    ).rejects.toBeInstanceOf(InvalidCallStateError);
    await expect(
      api.reconcile(dispatched.callAttemptId, { kind: "retry_authorized" }),
    ).resolves.toBeNull();
  });

  it("a receipt in another currency than the reservation fails closed", async () => {
    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const { reservation } = await plan("op-receipt-currency", 100_000);
    const attempt = await api.beginDispatch(reservation.reservationId);
    await expect(
      api.settleReceipt(attempt.callAttemptId, {
        actualAmount: { currency: "EUR", micros: 100_000 },
        outcome: "SUCCEEDED",
      }),
    ).rejects.toBeInstanceOf(CurrencyMismatchError);
    expect(countRows("ledger_entry")).toBe(0);
  });
});

describe("FP31 cost events", () => {
  it("records typed cost events with required and optional references", async () => {
    const event = await api.recordCostEvent({
      projectId: PROJECT_ID,
      logicalPaidOperationId: "op-event",
      provider: "provider-a",
      unit: "image",
      quantity: 3,
      amount: { currency: "USD", micros: 123_456 },
      credentialAlias: "alias-main",
      sessionId: "session-1",
      revisionId: "rev-1",
      shotId: "shot-1",
      acceptanceRef: "acceptance-1",
      repairRoundRef: "repair-round-2",
      cacheEventRef: "cache-event-3",
      escalationRef: "escalation-4",
      occurredAt: "2026-10-08T00:00:00.000Z",
    });
    expect(event.eventId.startsWith("costEvent_")).toBe(true);
    expect(event.amount.micros).toBe(123_456);
    expect(event.acceptanceRef).toBe("acceptance-1");
    expect(countRows("cost_event")).toBe(1);

    // Required fields fail closed without writing anything.
    await expect(
      api.recordCostEvent({
        projectId: "",
        logicalPaidOperationId: "op-event",
        provider: "provider-a",
        unit: "image",
        quantity: 1,
        amount: { currency: "USD", micros: 1 },
        credentialAlias: "alias-main",
        sessionId: "session-1",
      }),
    ).rejects.toMatchObject({ code: "cost_event_invalid" });
    await expect(
      api.recordCostEvent({
        projectId: PROJECT_ID,
        logicalPaidOperationId: "",
        provider: "provider-a",
        unit: "image",
        quantity: 1,
        amount: { currency: "USD", micros: 1 },
        credentialAlias: "alias-main",
        sessionId: "session-1",
      }),
    ).rejects.toMatchObject({ code: "cost_event_invalid" });
    expect(countRows("cost_event")).toBe(1);
  });

  it("refuses a cost event for a project that does not exist", async () => {
    await expect(
      api.recordCostEvent({
        projectId: "no-such-project",
        logicalPaidOperationId: "op-event",
        provider: "provider-a",
        unit: "image",
        quantity: 1,
        amount: { currency: "USD", micros: 1 },
        credentialAlias: "alias-main",
        sessionId: "session-1",
      }),
    ).rejects.toMatchObject({ code: "project_not_found" });
    expect(countRows("cost_event")).toBe(0);
  });
});

describe("FP31 approval boundary", () => {
  it("an approval without the literal operator confirmation is refused", async () => {
    const estimate = await estimateOperation("op-approval-guard", 100_000);
    await expect(
      api.approveEstimate(estimate.estimateId, {
        approvedMaxAmount: { currency: "USD", micros: 100_000 },
        approverRef: OPERATOR,
        operatorConfirmed: false as never,
      }),
    ).rejects.toMatchObject({ code: "approval_invalid" });
    expect(countRows("approval")).toBe(0);
  });

  it("the approval row records the local human operator and the CLI channel only", async () => {
    const estimate = await estimateOperation("op-approval-record", 100_000);
    const approval = await approveOperation(estimate, 150_000);
    const row = connection.db
      .prepare("SELECT * FROM approval WHERE approval_id = ?")
      .get(approval.approvalId) as unknown as {
      approver_kind: string;
      channel: string;
      approver_ref: string;
      approved_max_micros: number;
    };
    expect(row.approver_kind).toBe("local_human_operator");
    expect(row.channel).toBe("local_cli");
    expect(row.approver_ref).toBe(OPERATOR);
    expect(row.approved_max_micros).toBe(150_000);
  });
});
