// FP31-cost-events-paid-governance — configuration and credential boundaries.
//
// ACR-FACTORY-FP31-001 §6.4: a configuration file can never be the approval of
// a specific paid request. §6.9: credentials live only in an app-side store
// outside Project state, CAS and logs; records carry an alias only.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  ApprovalRequiredError,
  CostConfigValidationError,
  createCostGovernanceApi,
  createCredentialAliasStore,
  readCostGovernanceConfigFile,
  runCostCli,
  type CostGovernanceApi,
} from "./index.js";

const PROJECT_ID = "proj-fp31-boundary";

// A deliberately fake canary: not a real credential, present only so the grep
// assertions below can prove that no value ever reaches records or logs.
const CREDENTIAL_CANARY = "CANARY-FAKE-credential-value-9f2c0d81";

const COST_TABLES = [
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
] as const;

let tempDir: string;
let connection: ProjectStoreConnection;
let api: CostGovernanceApi;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp31-boundary-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT_ID, "0.1", "{}", 42);
  api = createCostGovernanceApi({ connection });
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

function writeConfig(name: string, contents: unknown): string {
  const path = join(tempDir, name);
  writeFileSync(path, JSON.stringify(contents, null, 2), "utf8");
  return path;
}

function dumpCostTables(): string {
  const parts: string[] = [];
  for (const table of COST_TABLES) {
    const rows = connection.db.prepare(`SELECT * FROM ${table}`).all();
    parts.push(`${table}: ${JSON.stringify(rows)}`);
  }
  return parts.join("\n");
}

describe("FP31 configuration boundary", () => {
  it("a config file may set the budget but never yields an approval", async () => {
    const configPath = writeConfig("cost.json", {
      budget: { currency: "USD", amountMicros: 500_000 },
    });
    await api.applyConfigFile(PROJECT_ID, configPath);

    const summary = api.describeProjectCosts(PROJECT_ID);
    const usd = summary.currencies.find((entry) => entry.currency === "USD");
    expect(usd?.budgetMicros).toBe(500_000);
    expect(api.isPaidCallBlocked(PROJECT_ID)).toBe(false);

    // Still no approval exists: a payable call fails closed.
    const approvalCount = connection.db
      .prepare("SELECT COUNT(*) AS count FROM approval")
      .get() as unknown as { count: number };
    expect(approvalCount.count).toBe(0);

    const estimate = await api.estimatePaidRequest({
      projectId: PROJECT_ID,
      logicalPaidOperationId: "op-config-only",
      provider: "provider-a",
      model: "model-a",
      requestPayload: { prompt: "config-only" },
      credentialAlias: "alias-main",
      priceSource: {
        kind: "PRICE_TABLE_SNAPSHOT",
        pricingVersionOrDate: "2026-10-01",
        unitPrice: { currency: "USD", micros: 100_000 },
        quantity: 1,
        sourceReference: "price-table:snapshot-2026-10-01",
      },
    });
    await expect(
      api.approveEstimate("never-created", {
        approvedMaxAmount: { currency: "USD", micros: 100_000 },
        approverRef: "operator-alice",
        operatorConfirmed: true,
      }),
    ).rejects.toMatchObject({ code: "estimate_missing" });
    await expect(api.reserveBudget("still-no-approval")).rejects.toBeInstanceOf(
      ApprovalRequiredError,
    );
    expect(estimate.estimatedAmount.micros).toBe(100_000);
  });

  it("a config file trying to carry an approval is rejected fail-closed", async () => {
    const withApproval = writeConfig("approval.json", {
      budget: { currency: "USD", amountMicros: 1 },
      approval: { estimateId: "e1", approvedMaxAmount: { currency: "USD", micros: 999_999 } },
    });
    expect(() => readCostGovernanceConfigFile(withApproval)).toThrow(CostConfigValidationError);
    await expect(api.applyConfigFile(PROJECT_ID, withApproval)).rejects.toBeInstanceOf(
      CostConfigValidationError,
    );
    expect(connection.db.prepare("SELECT COUNT(*) AS count FROM approval").get()).toEqual({
      count: 0,
    });

    const withMax = writeConfig("max.json", {
      approvedMaxAmount: { currency: "USD", micros: 10 },
    });
    expect(() => readCostGovernanceConfigFile(withMax)).toThrow(/unknown key/);
  });

  it("accepts provider-enabled and policy as typed gateway configuration only", () => {
    const configPath = writeConfig("gateway.json", {
      providerEnabled: true,
      policy: { maxConcurrent: 2 },
    });
    const config = readCostGovernanceConfigFile(configPath);
    expect(config.providerEnabled).toBe(true);
    expect(config.policy).toEqual({ maxConcurrent: 2 });
    expect(config.budget).toBeUndefined();
  });

  it("rejects malformed configuration values", () => {
    expect(() => readCostGovernanceConfigFile(join(tempDir, "missing.json"))).toThrow(
      CostConfigValidationError,
    );
    const badCurrency = writeConfig("bad-currency.json", {
      budget: { currency: "usd", amountMicros: 1 },
    });
    expect(() => readCostGovernanceConfigFile(badCurrency)).toThrow(/ISO-4217/);
    const badAmount = writeConfig("bad-amount.json", {
      budget: { currency: "USD", amountMicros: 1.5 },
    });
    expect(() => readCostGovernanceConfigFile(badAmount)).toThrow(/safe integer/);
  });
});

describe("FP31 credential boundary", () => {
  it("the credential store is app-side: values resolve in memory, records and logs only carry the alias", async () => {
    const credentials = createCredentialAliasStore();
    credentials.put("alias-main", CREDENTIAL_CANARY);
    expect(credentials.resolve("alias-main")).toBe(CREDENTIAL_CANARY);
    expect(credentials.listAliases()).toEqual(["alias-main"]);

    await api.setProjectBudget(PROJECT_ID, { currency: "USD", micros: 1_000_000 });
    const estimate = await api.estimatePaidRequest({
      projectId: PROJECT_ID,
      logicalPaidOperationId: "op-credential",
      provider: "provider-a",
      model: "model-a",
      requestPayload: { prompt: "credential boundary" },
      credentialAlias: "alias-main",
      priceSource: {
        kind: "PROVIDER_QUOTE",
        pricingVersionOrDate: "2026-10-08",
        unitPrice: { currency: "USD", micros: 100_000 },
        quantity: 1,
        sourceReference: "vendor-quote:q-1",
      },
    });
    const approval = await api.approveEstimate(estimate.estimateId, {
      approvedMaxAmount: { currency: "USD", micros: 100_000 },
      approverRef: "operator-alice",
      operatorConfirmed: true,
    });
    const reservation = await api.reserveBudget(approval.approvalId);
    const attempt = await api.beginDispatch(reservation.reservationId);
    const ledger = await api.settleReceipt(attempt.callAttemptId, {
      actualAmount: { currency: "USD", micros: 100_000 },
      outcome: "SUCCEEDED",
      receiptReference: "provider-receipt-credential",
    });
    const event = await api.recordCostEvent({
      projectId: PROJECT_ID,
      logicalPaidOperationId: "op-credential",
      provider: "provider-a",
      unit: "request",
      quantity: 1,
      amount: { currency: "USD", micros: 100_000 },
      credentialAlias: "alias-main",
      sessionId: "session-credential",
    });

    // Records carry the alias, never the value.
    expect(estimate.intentId.length).toBeGreaterThan(0);
    const intent = api.getIntentByLogicalOperation("op-credential");
    expect(intent?.credentialAlias).toBe("alias-main");
    expect(event.credentialAlias).toBe("alias-main");
    expect(JSON.stringify(intent)).not.toContain(CREDENTIAL_CANARY);
    expect(JSON.stringify(ledger)).not.toContain(CREDENTIAL_CANARY);

    // Stored records: grep every cost table.
    const dump = dumpCostTables();
    expect(dump).toContain("alias-main");
    expect(dump).not.toContain(CREDENTIAL_CANARY);

    // Captured CLI logs for the operator channel: same absence.
    const logs: string[] = [];
    const io = {
      stdout: (line: string) => logs.push(line),
      stderr: (line: string) => logs.push(line),
    };
    const dbPath = connection.dbPath;
    const showExit = await runCostCli(["budget", "show", "--db", dbPath, "--project", PROJECT_ID], {
      connection,
      io,
    });
    expect(showExit).toBe(0);
    const approveExit = await runCostCli(
      [
        "approve",
        "--db",
        dbPath,
        "--estimate",
        "no-such-estimate",
        "--max-micros",
        "1",
        "--currency",
        "USD",
      ],
      { connection, io, operatorRef: "operator-alice" },
    );
    expect(approveExit).toBe(1);
    expect(logs.join("\n")).not.toContain(CREDENTIAL_CANARY);
  });
});
