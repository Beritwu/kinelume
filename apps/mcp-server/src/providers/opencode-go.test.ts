// FP15 (real-model step) — app-side opencode-go wiring unit tests.
//
// NO network and NO real key: every test either uses an injected credential
// source (a fake env / a throwaway auth.json under a temp dir), or a fake
// transport. The gateway itself is exercised on real SQLite + CAS so the
// registration/egress/estimate-0 behavior is proven, not mocked.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
} from "@motion/core/cost";
import type { GatewayTransport } from "@motion/core/gateway";
import {
  OPENCODE_GO_CREDENTIAL_ALIAS,
  OPENCODE_GO_HOST,
  OPENCODE_GO_MODEL_ID,
  OPENCODE_GO_PROVIDER_ID,
  OpencodeGoCredentialUnavailableError,
  OpencodeGoRequestError,
  bootstrapOpencodeGoCredential,
  buildOpencodeGoReviewRequestBody,
  createOpencodeGoGateway,
  createSessionHeaderTransport,
  defaultOpencodeGoAuthJsonPath,
  opencodeGoProviderRegistration,
  opencodeGoRegistryInput,
  opencodeGoSubscriptionPriceSource,
  parseOpencodeGoChatCompletion,
  prepareOpencodeGoSubscriptionApproval,
  resolveOpencodeGoKey,
  resolveSessionId,
} from "./opencode-go.js";

const CANARY = "CANARY-opencode-go-key-3f7b21";
const PROJECT = "proj-fp15-prov";

let tempDir: string;
let connection: ProjectStoreConnection;
let casRoot: string;
let cas: CasByteStore;
let cost: CostGovernanceApi;
let credentials: CredentialAliasStore;

function seed(): void {
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT, "0.1", "{}", 1);
  cas = createCasByteStore(connection, casRoot);
  cost = createCostGovernanceApi({ connection });
  credentials = createCredentialAliasStore();
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp15-prov-"));
  casRoot = join(tempDir, "cas");
  seed();
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    /* already closed */
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("opencode-go credential bootstrap (value never recorded)", () => {
  it("prefers the environment variable and reports the source as env", () => {
    const store = createCredentialAliasStore();
    const resolution = bootstrapOpencodeGoCredential(store, { env: { OPENCODE_GO_API_KEY: CANARY } });
    expect(resolution.available).toBe(true);
    expect(resolution.source).toBe("env");
    expect(resolution.alias).toBe(OPENCODE_GO_CREDENTIAL_ALIAS);
    expect(store.resolve(OPENCODE_GO_CREDENTIAL_ALIAS)).toBe(CANARY);
    // The resolution object itself never carries the value.
    expect(JSON.stringify(resolution)).not.toContain(CANARY);
  });

  it("falls back to opencode's auth.json opencode-go.key", () => {
    const authPath = join(tempDir, "auth.json");
    writeFileSync(authPath, JSON.stringify({ "opencode-go": { type: "api", key: CANARY } }), "utf8");
    const store = createCredentialAliasStore();
    const resolution = bootstrapOpencodeGoCredential(store, { env: {}, authJsonPath: authPath });
    expect(resolution).toMatchObject({ available: true, source: "auth_file" });
    expect(store.resolve(OPENCODE_GO_CREDENTIAL_ALIAS)).toBe(CANARY);
  });

  it("resolves to an unavailable resolution with no key (never throws a key error)", () => {
    const authPath = join(tempDir, "missing.json");
    const store = createCredentialAliasStore();
    const resolution = bootstrapOpencodeGoCredential(store, { env: {}, authJsonPath: authPath });
    expect(resolution).toEqual({ available: false, source: "none", alias: OPENCODE_GO_CREDENTIAL_ALIAS });
    expect(store.listAliases()).toEqual([]);
    expect(resolveOpencodeGoKey({ env: {}, authJsonPath: authPath })).toBeNull();
  });

  it("derives the default auth.json path from the home directory", () => {
    expect(defaultOpencodeGoAuthJsonPath("C:/home/x")).toBe(
      join("C:/home/x", ".local", "share", "opencode", "auth.json"),
    );
  });
});

describe("opencode-go provider registration", () => {
  it("registers the fixed identity with a default-deny allowlist of exactly opencode.ai", () => {
    const input = opencodeGoRegistryInput(true);
    expect(input.egressAllowlist).toEqual([OPENCODE_GO_HOST]);
    const provider = input.providers[0]!;
    expect(provider).toMatchObject({
      providerId: OPENCODE_GO_PROVIDER_ID,
      enabled: true,
      scheme: "https",
      host: OPENCODE_GO_HOST,
      path: "/zen/go/v1/chat/completions",
      providerClass: "heavy",
      billing: "paid",
      credentialAlias: OPENCODE_GO_CREDENTIAL_ALIAS,
      auth: { header: "authorization", scheme: "Bearer" },
    });
    expect(provider.models).toEqual([
      { modelId: OPENCODE_GO_MODEL_ID, servedIdentity: { kind: "json_pointer", name: "/model" } },
    ]);
  });

  it("registers the provider but DISABLED when no credential is available", () => {
    expect(opencodeGoProviderRegistration(false).enabled).toBe(false);
  });
});

describe("opencode-go request/response shaping", () => {
  it("builds an OpenAI chat-completions body carrying the image as a data URI", () => {
    const body = buildOpencodeGoReviewRequestBody({
      prompt: "describe",
      images: [{ mimeType: "image/png", data: "QUJD" }],
    });
    const parsed = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
    expect(parsed["model"]).toBe(OPENCODE_GO_MODEL_ID);
    expect(parsed["stream"]).toBe(false);
    const messages = parsed["messages"] as Array<{ role: string; content: Array<Record<string, unknown>> }>;
    expect(messages[0]!.role).toBe("user");
    expect(messages[0]!.content[0]).toEqual({ type: "text", text: "describe" });
    expect(messages[0]!.content[1]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,QUJD" },
    });
  });

  it("refuses a request with no image or no prompt (never a silent text call)", () => {
    expect(() => buildOpencodeGoReviewRequestBody({ prompt: "x", images: [] })).toThrowError(OpencodeGoRequestError);
    expect(() =>
      buildOpencodeGoReviewRequestBody({ prompt: "", images: [{ mimeType: "image/png", data: "QQ==" }] }),
    ).toThrowError(OpencodeGoRequestError);
  });

  it("parses the assistant text and served model from a chat-completions response", () => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        model: OPENCODE_GO_MODEL_ID,
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "a red square" } }],
        usage: { total_tokens: 12 },
      }),
    );
    expect(parseOpencodeGoChatCompletion(bytes)).toEqual({
      model: OPENCODE_GO_MODEL_ID,
      content: "a red square",
      finishReason: "stop",
      usage: { total_tokens: 12 },
    });
  });

  it("returns null content for an unparseable response", () => {
    expect(parseOpencodeGoChatCompletion(new TextEncoder().encode("not json")).content).toBeNull();
  });

  it("adds the required session header on the session transport", async () => {
    let seen: Record<string, string> = {};
    const transport = createSessionHeaderTransport("sess-abc", {
      send: async (request) => {
        seen = { ...request.headers };
        return { status: 200, headers: {}, body: new Uint8Array() };
      },
    });
    await transport.send({
      url: "https://x/",
      method: "POST",
      headers: { authorization: "Bearer k" },
      body: new Uint8Array(),
      timeoutMs: 1,
      maxResponseBytes: 1,
    });
    expect(seen["x-opencode-session"]).toBe("sess-abc");
    expect(seen["authorization"]).toBe("Bearer k");
    expect(seen["user-agent"]).toContain("motion-fp15");
  });

  it("resolves a stable session id from the environment when provided", () => {
    expect(resolveSessionId({ OPENCODE_GO_SESSION: "fixed-1" })).toBe("fixed-1");
    expect(resolveSessionId({})).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("opencode-go gateway — subscription call passes the FP31 gate with budget 0", () => {
  it("a 0-micros estimate is admitted with no budget set and lands a real ledger + cost event", async () => {
    const seenBodies: Uint8Array[] = [];
    const transport: GatewayTransport = {
      send: async (request) => {
        seenBodies.push(request.body);
        return {
          status: 200,
          headers: {},
          body: new TextEncoder().encode(
            JSON.stringify({
              model: OPENCODE_GO_MODEL_ID,
              choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
              usage: { total_tokens: 3 },
            }),
          ),
        };
      },
    };
    const handle = createOpencodeGoGateway({
      connection,
      casRoot,
      cost,
      credentialStore: credentials,
      transport,
      credentialOptions: { env: { OPENCODE_GO_API_KEY: CANARY } },
    });
    expect(handle.credentialAvailable).toBe(true);
    expect(handle.credentialSource).toBe("env");
    handle.assertAvailable();

    expect(opencodeGoSubscriptionPriceSource().unitPrice.micros).toBe(0);
    const payloadRef = cas.putObject(new TextEncoder().encode(JSON.stringify({ hello: "review" }))).contentHash;
    const approval = await prepareOpencodeGoSubscriptionApproval(cost, {
      projectId: PROJECT,
      logicalPaidOperationId: "sub-op-1",
      payloadRef,
    });
    const result = await handle.gateway.callExternalModel({
      providerId: OPENCODE_GO_PROVIDER_ID,
      modelId: OPENCODE_GO_MODEL_ID,
      payloadRef,
      budgetContext: {
        projectId: PROJECT,
        logicalPaidOperationId: "sub-op-1",
        sessionId: "sess-1",
        approvalId: approval.approvalId,
        priceSource: approval.priceSource,
      },
    });
    expect(result.status).toBe("SUCCEEDED");
    expect(result.receiptRef).toMatch(/^sha256:/);
    expect(result.provenanceRef).toMatch(/^sha256:/);
    expect(result.outputRef).toMatch(/^sha256:/);
    expect(result.servedModelIdentity).toBe(OPENCODE_GO_MODEL_ID);
    expect(result.ledgerEntryId).toMatch(/^ledger_/);
    expect(seenBodies.length).toBe(1);

    // A 0-micros cost event was recorded (subscription), and no credential value
    // is anywhere in the persisted CAS objects.
    const event = connection.db
      .prepare("SELECT amount_micros, credential_alias FROM cost_event WHERE logical_paid_operation_id = ?")
      .get("sub-op-1") as unknown as { amount_micros: number; credential_alias: string };
    expect(event.amount_micros).toBe(0);
    expect(event.credential_alias).toBe(OPENCODE_GO_CREDENTIAL_ALIAS);
    const objects = connection.db.prepare("SELECT content_hash FROM cas_objects").all() as unknown as Array<{
      content_hash: string;
    }>;
    for (const { content_hash } of objects) {
      expect(new TextDecoder().decode(cas.readObject(content_hash))).not.toContain(CANARY);
    }
  });

  it("fail-closed: no credential disables the provider and the typed error is key-free", async () => {
    const emptyStore = createCredentialAliasStore();
    const handle = createOpencodeGoGateway({
      connection,
      casRoot,
      cost,
      credentialStore: emptyStore,
      transport: { send: async () => ({ status: 200, headers: {}, body: new Uint8Array() }) },
      credentialOptions: { env: {}, authJsonPath: join(tempDir, "absent.json") },
    });
    expect(handle.credentialAvailable).toBe(false);
    expect(handle.credentialSource).toBe("none");
    expect(() => handle.assertAvailable()).toThrowError(OpencodeGoCredentialUnavailableError);
    try {
      handle.assertAvailable();
    } catch (error) {
      expect((error as OpencodeGoCredentialUnavailableError).code).toBe("opencode_go_credential_unavailable");
      expect(String(error)).not.toMatch(/key|secret|token|bearer/i);
    }

    const payloadRef = cas.putObject(new TextEncoder().encode("{}")).contentHash;
    const result = await handle.gateway.callExternalModel({
      providerId: OPENCODE_GO_PROVIDER_ID,
      modelId: OPENCODE_GO_MODEL_ID,
      payloadRef,
      budgetContext: { projectId: PROJECT, logicalPaidOperationId: "op", sessionId: "s" },
    });
    expect(result.status).toBe("REFUSED");
    expect(result.failure?.code).toBe("provider_disabled");
  });
});
