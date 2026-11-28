// FP47-external-model-gateway-core — gateway tests.
//
// Negative paths run against a local fake provider server on loopback (the only
// permitted network target; no real external request is ever made and no paid
// use is authorized). The positive call's accounting runs through the REAL FP31
// ledger on a real SQLite store — no FP31 behaviour is mocked. Every case
// asserts stored state or captured output (PROOF_PROTOCOL.md §3).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createCasByteStore,
  openProjectStore,
  runMigrations,
  type CasByteStore,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  createCostGovernanceApi,
  createCredentialAliasStore,
  type CostGovernanceApi,
  type CredentialAliasStore,
} from "../cost/index.js";
import {
  createExternalModelGateway,
  createGatewayRecordStore,
  detectGatewayExecutionContext,
  type ExternalModelGateway,
  type GatewayLogger,
  type GatewayTransport,
  type ProviderRegistration,
} from "./index.js";
import { startFakeProvider, type FakeProvider } from "./fake-provider.js";

const PROJECT_ID = "proj-fp47";
const CANARY = "CANARY-FAKE-credential-value-9f2c0d81";
const PAYLOAD = { prompt: "describe the frame" };

let tempDir: string;
let dbPath: string;
let casRoot: string;
let connection: ProjectStoreConnection;
let cas: CasByteStore;
let cost: CostGovernanceApi;
let credentials: CredentialAliasStore;
const openProviders: FakeProvider[] = [];

function openMigratedStore(storeDbPath: string): ProjectStoreConnection {
  const opened = openProjectStore(storeDbPath);
  runMigrations(opened);
  opened.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT_ID, "0.1", "{}", 42);
  return opened;
}

function setupFresh(): void {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp47-"));
  dbPath = join(tempDir, "store.sqlite");
  casRoot = join(tempDir, "cas");
  connection = openMigratedStore(dbPath);
  cas = createCasByteStore(connection, casRoot);
  credentials = createCredentialAliasStore();
  credentials.put("alias-main", CANARY);
  cost = createCostGovernanceApi({ connection });
}

function putPayload(value: unknown): string {
  return cas.putObject(new TextEncoder().encode(JSON.stringify(value))).contentHash;
}

function countRows(table: string): number {
  const row = connection.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as unknown as {
    count: number;
  };
  return row.count;
}

async function fake(handler: Parameters<typeof startFakeProvider>[0]): Promise<FakeProvider> {
  const provider = await startFakeProvider(handler);
  openProviders.push(provider);
  return provider;
}

function paidProvider(host: string, extra: { timeoutMs?: number } = {}): ProviderRegistration {
  return {
    providerId: "prov-a",
    enabled: true,
    scheme: "http",
    host,
    path: "/v1/generate",
    providerClass: "low",
    billing: "paid",
    credentialAlias: "alias-main",
    terms: "terms:fp47-test-v1",
    ...(extra.timeoutMs !== undefined ? { timeoutMs: extra.timeoutMs } : {}),
    models: [{ modelId: "model-a", servedIdentity: { kind: "header", name: "x-served-model" } }],
  };
}

function freeProvider(host: string): ProviderRegistration {
  return {
    providerId: "prov-free",
    enabled: true,
    scheme: "http",
    host,
    path: "/v1/review",
    providerClass: "low",
    billing: "free",
    credentialAlias: "alias-main",
    terms: "terms:fp47-free-v1",
    models: [{ modelId: "model-a", servedIdentity: { kind: "header", name: "x-served-model" } }],
  };
}

function makeGateway(
  providers: readonly ProviderRegistration[],
  egressAllowlist: readonly string[],
  options: { logger?: GatewayLogger; transport?: GatewayTransport; executionContext?: "app" } = {},
): ExternalModelGateway {
  return createExternalModelGateway({
    connection,
    casRoot,
    cost,
    credentialStore: credentials,
    registry: { providers, egressAllowlist },
    executionContext: options.executionContext ?? "app",
    ...(options.logger !== undefined ? { logger: options.logger } : {}),
    ...(options.transport !== undefined ? { transport: options.transport } : {}),
  });
}

async function fund(projectId: string, micros: number): Promise<void> {
  await cost.setProjectBudget(projectId, { currency: "USD", micros });
}

async function approve(
  logicalId: string,
  providerId: string,
  modelId: string,
  payloadRef: string,
  unitMicros = 1000,
): Promise<string> {
  const estimate = await cost.estimatePaidRequest({
    projectId: PROJECT_ID,
    logicalPaidOperationId: logicalId,
    provider: providerId,
    model: modelId,
    requestPayload: { providerId, modelId, payloadRef },
    credentialAlias: "alias-main",
    priceSource: {
      kind: "PRICE_TABLE_SNAPSHOT",
      pricingVersionOrDate: "2026-10-01",
      unitPrice: { currency: "USD", micros: unitMicros },
      quantity: 1,
      sourceReference: "price-table:fp47-test",
    },
  });
  const approval = await cost.approveEstimate(estimate.estimateId, {
    approvedMaxAmount: { currency: "USD", micros: unitMicros },
    approverRef: "operator-alice",
    operatorConfirmed: true,
  });
  return approval.approvalId;
}

beforeEach(() => {
  setupFresh();
});

afterEach(async () => {
  while (openProviders.length > 0) {
    const provider = openProviders.pop();
    if (provider) {
      await provider.close();
    }
  }
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP47 gateway — egress and identity (negative paths)", () => {
  it("refuses a host not on the egress allowlist with zero bytes sent", async () => {
    const server = await fake((_request, respond) => respond(200, {}, "{}"));
    const gateway = makeGateway([paidProvider(server.host)], ["api.allowed.example"]);
    const result = await gateway.callExternalModel({
      providerId: "prov-a",
      modelId: "model-a",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-allow", sessionId: "sess-1" },
    });

    expect(result.status).toBe("REFUSED");
    expect(result.failure?.code).toBe("egress_host_not_allowed");
    expect(result.receiptRef).toBeNull();
    expect(server.requests.length).toBe(0);
    expect(server.connectionCount()).toBe(0);
  });

  it("denies everything when the allowlist is empty (default-deny, I-14)", async () => {
    const server = await fake((_request, respond) => respond(200, {}, "{}"));
    const gateway = makeGateway([freeProvider(server.host)], []);
    const result = await gateway.callExternalModel({
      providerId: "prov-free",
      modelId: "model-a",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-empty", sessionId: "sess-1" },
    });
    expect(result.failure?.code).toBe("egress_host_not_allowed");
    expect(server.connectionCount()).toBe(0);
  });

  it("refuses an unregistered provider id", async () => {
    const server = await fake((_request, respond) => respond(200, {}, "{}"));
    const gateway = makeGateway([paidProvider(server.host)], [server.host]);
    const result = await gateway.callExternalModel({
      providerId: "unknown-provider",
      modelId: "model-a",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-x", sessionId: "sess-1" },
    });
    expect(result.status).toBe("REFUSED");
    expect(result.failure?.code).toBe("unknown_provider");
    expect(server.requests.length).toBe(0);
  });

  it("refuses a model id the provider does not register", async () => {
    const server = await fake((_request, respond) => respond(200, {}, "{}"));
    const gateway = makeGateway([paidProvider(server.host)], [server.host]);
    const result = await gateway.callExternalModel({
      providerId: "prov-a",
      modelId: "model-not-registered",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-y", sessionId: "sess-1" },
    });
    expect(result.failure?.code).toBe("unknown_model");
    expect(server.requests.length).toBe(0);
  });

  it("checks the allowlist before the paid estimate/approval steps", async () => {
    // Host disallowed AND no approval supplied: the allowlist refusal must win,
    // proving the pre-call order starts with egress (node §6.3).
    const server = await fake((_request, respond) => respond(200, {}, "{}"));
    const gateway = makeGateway([paidProvider(server.host)], ["someone.else"]);
    const result = await gateway.callExternalModel({
      providerId: "prov-a",
      modelId: "model-a",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-order", sessionId: "sess-1" },
    });
    expect(result.failure?.code).toBe("egress_host_not_allowed");
    expect(countRows("paid_call_intent")).toBe(0);
  });

  it("refuses a paid call without an approval and opens no socket", async () => {
    const server = await fake((_request, respond) => respond(200, {}, "{}"));
    await fund(PROJECT_ID, 5_000_000);
    const gateway = makeGateway([paidProvider(server.host)], [server.host]);
    const result = await gateway.callExternalModel({
      providerId: "prov-a",
      modelId: "model-a",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-noapproval", sessionId: "sess-1", priceSource: null },
    });
    expect(result.status).toBe("REFUSED");
    expect(result.failure?.code).toBe("estimate_missing");
    expect(countRows("reservation")).toBe(0);
    expect(server.connectionCount()).toBe(0);
  });

  it("refuses a paid call when an approval id is absent", async () => {
    const server = await fake((_request, respond) => respond(200, {}, "{}"));
    await fund(PROJECT_ID, 5_000_000);
    const gateway = makeGateway([paidProvider(server.host)], [server.host]);
    const payloadRef = putPayload(PAYLOAD);
    const result = await gateway.callExternalModel({
      providerId: "prov-a",
      modelId: "model-a",
      payloadRef,
      budgetContext: {
        projectId: PROJECT_ID,
        logicalPaidOperationId: "op-noid",
        sessionId: "sess-1",
        priceSource: {
          kind: "PRICE_TABLE_SNAPSHOT",
          pricingVersionOrDate: "2026-10-01",
          unitPrice: { currency: "USD", micros: 1000 },
          quantity: 1,
          sourceReference: "price-table:fp47-test",
        },
      },
    });
    expect(result.failure?.code).toBe("paid_call_not_approved");
    expect(countRows("reservation")).toBe(0);
    expect(server.connectionCount()).toBe(0);
  });

  it("refuses an over-budget paid call before any socket opens", async () => {
    const server = await fake((_request, respond) => respond(200, {}, "{}"));
    // Budget stays 0 (a new project's paid budget is 0): the atomic reservation
    // fails closed before the socket.
    const payloadRef = putPayload(PAYLOAD);
    const approvalId = await approve("op-broke", "prov-a", "model-a", payloadRef, 250_000);
    const gateway = makeGateway([paidProvider(server.host)], [server.host]);
    const result = await gateway.callExternalModel({
      providerId: "prov-a",
      modelId: "model-a",
      payloadRef,
      budgetContext: {
        projectId: PROJECT_ID,
        logicalPaidOperationId: "op-broke",
        sessionId: "sess-1",
        approvalId,
        priceSource: {
          kind: "PRICE_TABLE_SNAPSHOT",
          pricingVersionOrDate: "2026-10-01",
          unitPrice: { currency: "USD", micros: 250_000 },
          quantity: 1,
          sourceReference: "price-table:fp47-test",
        },
      },
    });
    expect(result.status).toBe("REFUSED");
    expect(result.failure?.code).toBe("insufficient_budget");
    expect(countRows("reservation")).toBe(0);
    expect(server.connectionCount()).toBe(0);
  });
});

describe("FP47 gateway — response limits (I-4)", () => {
  it("rejects an oversize response as an error and does not store it", async () => {
    const oversize = new Uint8Array(2_000_001);
    const server = await fake((_request, respond) => respond(200, {}, oversize));
    const gateway = makeGateway([freeProvider(server.host)], [server.host]);
    const result = await gateway.callExternalModel({
      providerId: "prov-free",
      modelId: "model-a",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-big", sessionId: "sess-1" },
    });

    expect(result.status).toBe("FAILED_DEFINITE");
    expect(result.failure?.code).toBe("response_too_large");
    expect(result.outputRef).toBeNull();
    expect(result.provenanceRef).toBeNull();
    // Only the request payload and the durable receipt are stored; the oversize
    // response was never persisted (no CAS object over the ceiling).
    const oversizedStored = connection.db
      .prepare("SELECT COUNT(*) AS count FROM cas_objects WHERE size_bytes > ?")
      .get(2_000_000) as unknown as { count: number };
    expect(oversizedStored.count).toBe(0);
    expect(server.requests.length).toBe(1); // the server did receive the request
  });

  it("rejects a request payload over the class request ceiling before any socket", async () => {
    const server = await fake((_request, respond) => respond(200, {}, "{}"));
    const gateway = makeGateway([freeProvider(server.host)], [server.host]);
    const huge = new Uint8Array(1_000_001); // class "low" maxRequestBytes = 1_000_000
    const payloadRef = cas.putObject(huge).contentHash;
    const result = await gateway.callExternalModel({
      providerId: "prov-free",
      modelId: "model-a",
      payloadRef,
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-huge", sessionId: "sess-1" },
    });
    expect(result.failure?.code).toBe("request_too_large");
    expect(server.connectionCount()).toBe(0);
  });

  it("times out as UNKNOWN (never FAILED) and stores no output", async () => {
    const server = await fake(() => {
      /* hang: never respond */
    });
    const gateway = makeGateway([{ ...freeProvider(server.host), timeoutMs: 250 }], [server.host]);
    const result = await gateway.callExternalModel({
      providerId: "prov-free",
      modelId: "model-a",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-slow", sessionId: "sess-1" },
    });
    expect(result.status).toBe("UNKNOWN");
    expect(result.failure?.code).toBe("transport_timeout");
    expect(result.outputRef).toBeNull();
    expect(result.provenanceRef).toBeNull();
  });
});

describe("FP47 gateway — provider identity recorded from the response (node §6.2)", () => {
  it("refuses a response that claims an unregistered model and records the CLAIM", async () => {
    const server = await fake((_request, respond) =>
      respond(200, { "x-served-model": "unregistered-served-model" }, JSON.stringify({ ok: true })),
    );
    const gateway = makeGateway([freeProvider(server.host)], [server.host]);
    const result = await gateway.callExternalModel({
      providerId: "prov-free",
      modelId: "model-a",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-claim", sessionId: "sess-1" },
    });

    expect(result.status).toBe("REFUSED");
    expect(result.failure?.code).toBe("provider_identity_mismatch");
    expect(result.servedModelIdentity).toBe("unregistered-served-model");
    expect(result.outputRef).toBeNull();
    expect(result.provenanceRef).toBeNull();
    expect(result.receiptRef).not.toBeNull();

    const receipt = createGatewayRecordStore(cas).readReceipt(result.receiptRef ?? "");
    expect(receipt.requestedModelId).toBe("model-a");
    expect(receipt.servedModelIdentity).toBe("unregistered-served-model");
    expect(receipt.identitySource).toBe("response_claim");
  });
});

describe("FP47 gateway — a permitted call (real FP31 ledger)", () => {
  it("records a receipt, provenance, output CAS ref and a linked ledger entry", async () => {
    const server = await fake((request, respond) => {
      // Echo the served identity header the registration probes for.
      respond(200, { "x-served-model": "model-a" }, JSON.stringify({ echo: request.body.length }));
    });
    await fund(PROJECT_ID, 5_000_000);
    const payloadRef = putPayload(PAYLOAD);
    const approvalId = await approve("op-ok", "prov-a", "model-a", payloadRef, 1000);
    const gateway = makeGateway([paidProvider(server.host)], [server.host]);

    const result = await gateway.callExternalModel({
      providerId: "prov-a",
      modelId: "model-a",
      payloadRef,
      budgetContext: {
        projectId: PROJECT_ID,
        logicalPaidOperationId: "op-ok",
        sessionId: "sess-1",
        approvalId,
        priceSource: {
          kind: "PRICE_TABLE_SNAPSHOT",
          pricingVersionOrDate: "2026-10-01",
          unitPrice: { currency: "USD", micros: 1000 },
          quantity: 1,
          sourceReference: "price-table:fp47-test",
        },
      },
    });

    expect(result.status).toBe("SUCCEEDED");
    expect(result.failure).toBeNull();
    expect(result.receiptRef).toMatch(/^sha256:/);
    expect(result.provenanceRef).toMatch(/^sha256:/);
    expect(result.outputRef).toMatch(/^sha256:/);
    expect(result.servedModelIdentity).toBe("model-a");
    expect(result.ledgerEntryId).toMatch(/^ledger_/);

    // The credential was injected at call time (the provider saw it)…
    expect(server.requests.length).toBe(1);
    expect(server.requests[0]?.headers["authorization"]).toBe(`Bearer ${CANARY}`);

    // …the output bytes are content-addressed and readable…
    expect(cas.readObject(result.outputRef ?? "").byteLength).toBeGreaterThan(0);

    // …the receipt is real, durable state linked to the FP31 ledger entry…
    const records = createGatewayRecordStore(cas);
    const receipt = records.readReceipt(result.receiptRef ?? "");
    expect(receipt.status).toBe("SUCCEEDED");
    expect(receipt.providerId).toBe("prov-a");
    expect(receipt.requestedModelId).toBe("model-a");
    expect(receipt.servedModelIdentity).toBe("model-a");
    expect(receipt.identitySource).toBe("response_claim");
    expect(receipt.bytesOut).toBeGreaterThan(0);
    expect(receipt.latencyMs).toBeGreaterThanOrEqual(0);
    expect(receipt.providerTerms).toBe("terms:fp47-test-v1");
    expect(receipt.credentialAlias).toBe("alias-main");
    expect(receipt.fp31LedgerEntryId).toBe(result.ledgerEntryId);

    // …and the provenance record links the call to its input and its output (AI-12).
    const provenance = records.readProvenance(result.provenanceRef ?? "");
    expect(provenance.receiptRef).toBe(result.receiptRef);
    expect(provenance.outputRef).toBe(result.outputRef);
    expect(provenance.inputs.map((entry) => entry.ref)).toContain(payloadRef);
    expect(provenance.providerId).toBe("prov-a");

    // The ledger entry really exists in the FP31 store.
    const ledger = connection.db
      .prepare("SELECT logical_paid_operation_id FROM ledger_entry WHERE ledger_entry_id = ?")
      .get(result.ledgerEntryId) as unknown as { logical_paid_operation_id: string } | undefined;
    expect(ledger?.logical_paid_operation_id).toBe("op-ok");

    // No credential VALUE is anywhere in the persisted gateway records (I-14a):
    // every CAS object holds the alias only, never the secret.
    const objects = connection.db
      .prepare("SELECT content_hash FROM cas_objects")
      .all() as unknown as Array<{ content_hash: string }>;
    for (const { content_hash } of objects) {
      expect(new TextDecoder().decode(cas.readObject(content_hash))).not.toContain(CANARY);
    }
  });

  it("keeps receipts across a process restart", async () => {
    const server = await fake((_request, respond) => respond(200, { "x-served-model": "model-a" }, "{}"));
    const payloadRef = putPayload(PAYLOAD);
    const gateway = makeGateway([freeProvider(server.host)], [server.host]);
    const first = await gateway.callExternalModel({
      providerId: "prov-free",
      modelId: "model-a",
      payloadRef,
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-restart", sessionId: "sess-1" },
    });
    expect(first.status).toBe("SUCCEEDED");

    connection.close();
    connection = openProjectStore(dbPath);
    runMigrations(connection);
    cas = createCasByteStore(connection, casRoot);

    const receipt = createGatewayRecordStore(cas).readReceipt(first.receiptRef ?? "");
    expect(receipt.status).toBe("SUCCEEDED");
    expect(receipt.providerId).toBe("prov-free");
  });
});

describe("FP47 gateway — no secrets in logs or error text (I-14a)", () => {
  it("redacts the injected credential from every captured log line", async () => {
    const lines: string[] = [];
    const logger: GatewayLogger = { log: (_level, message) => lines.push(message) };
    const server = await fake((_request, respond) => respond(200, { "x-served-model": "model-a" }, "{}"));
    const gateway = makeGateway([freeProvider(server.host)], [server.host], { logger });

    const result = await gateway.callExternalModel({
      providerId: "prov-free",
      modelId: "model-a",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-log", sessionId: "sess-1" },
    });
    expect(result.status).toBe("SUCCEEDED");
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((line) => line.includes("[REDACTED]"))).toBe(true);
    expect(lines.join("\n")).not.toContain(CANARY);
  });

  it("redacts a credential that leaks through a transport error message", async () => {
    const transport: GatewayTransport = {
      send: async () => {
        throw new Error(`upstream rejected header authorization: Bearer ${CANARY}`);
      },
    };
    const server = await fake((_request, respond) => respond(200, {}, "{}"));
    const gateway = makeGateway([freeProvider(server.host)], [server.host], { transport });

    const result = await gateway.callExternalModel({
      providerId: "prov-free",
      modelId: "model-a",
      payloadRef: putPayload(PAYLOAD),
      budgetContext: { projectId: PROJECT_ID, logicalPaidOperationId: "op-err", sessionId: "sess-1" },
    });
    expect(result.status).toBe("UNKNOWN");
    expect(result.failure?.message ?? "").not.toContain(CANARY);
    expect(result.failure?.message ?? "").toContain("[REDACTED]");
  });
});

describe("FP47 gateway — render-process boundary (I-7)", () => {
  it("refuses to hand a gateway to a render/browser execution context", () => {
    const server = { host: "127.0.0.1:1" };
    for (const context of ["render", "browser", "unknown"] as const) {
      expect(() =>
        createExternalModelGateway({
          connection,
          casRoot,
          cost,
          credentialStore: credentials,
          registry: { providers: [freeProvider(server.host)], egressAllowlist: [server.host] },
          executionContext: context,
        }),
      ).toThrowError(/unavailable in the/);
    }
  });

  it("classifies the execution context from globals and the render marker", () => {
    expect(detectGatewayExecutionContext({}, {})).toBe("app");
    expect(detectGatewayExecutionContext({ MOTION_RENDER_PROCESS: "1" }, {})).toBe("render");
    expect(
      detectGatewayExecutionContext({}, { window: {}, document: {} }),
    ).toBe("browser");
  });

  it("keeps the render/browser family structurally unable to import the gateway", () => {
    const config = readFileSync(new URL("../../../../.dependency-cruiser.cjs", import.meta.url), "utf8");
    expect(config).toContain("rule-E-render-code-no-gateway");
    expect(config).toContain("packages/core/src/gateway");
  });
});
