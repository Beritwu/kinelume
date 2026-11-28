// FP15-multimodal-review-image-transport — app-side opencode-go provider wiring.
//
// Authority:
//   - docs/construction/architecture-changes/ACR-FACTORY-C-MM-001.md §6 items 5
//     and 6 ("model delivery goes through FP47 only"; "any transport downscale or
//     recompression creates a new DERIVED identity"; delivery of an image to a
//     model is itself an external model call).
//   - docs/construction/VM-FACTORY-001/FP47-external-model-gateway-core.md §6
//     (registered provider id + model id, default-deny egress allowlist, fixed
//     app-side host/path/auth, credential alias only in records).
//   - The owner's explicit decision (2026-10-16): opencode-go's OpenAI-compatible
//     chat-completions endpoint with `deepseek-v4-flash` (opencode's
//     `opencode-go/deepseek-v4.1-flash`) is the DeepSeek image-review provider.
//     opencode-go is SUBSCRIPTION; a single call has no marginal cost, so the
//     provider is registered with a genuinely-zero paid estimate.
//
// SCOPE. This is APP-SIDE configuration and credential bootstrap only. It holds
// no Project truth, adds no model-visible tool (the 9-tool surface is unchanged)
// and never writes a credential value to the Project store, the CAS, a receipt,
// a log line or any model-visible payload. The credential lives only in the
// in-memory FP31 `CredentialAliasStore`; the FP47 gateway resolves it at the
// socket boundary (I-14a). With no key the provider is registered but DISABLED
// and every call fails closed with a typed, key-free error.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import {
  createExternalModelGateway,
  createNodeHttpTransport,
  type ExternalModelGateway,
  type GatewayLogger,
  type GatewayTransport,
  type GatewayTransportRequest,
  type GatewayTransportResponse,
  type ProviderRegistration,
} from "@motion/core/gateway";
import type {
  CostGovernanceApi,
  CredentialAliasStore,
  PriceSourceInput,
} from "@motion/core/cost";
import type { ProjectStoreConnection } from "@motion/project-store";

/** The registered provider id (identity, node §6.2). */
export const OPENCODE_GO_PROVIDER_ID = "opencode-go-deepseek-v4-flash";
/** The FP31 credential alias; the value never enters any record (I-14a). */
export const OPENCODE_GO_CREDENTIAL_ALIAS = "opencode-go";
/** The only egress host the registration is allowed to reach (default-deny). */
export const OPENCODE_GO_HOST = "opencode.ai";
/** The fixed app-side chat-completions path (never model-visible). */
export const OPENCODE_GO_CHAT_COMPLETIONS_PATH = "/zen/go/v1/chat/completions";
/** The served model id (measured: the response `/model` field claims it). */
export const OPENCODE_GO_MODEL_ID = "deepseek-v4-flash";
/** Default-deny egress allowlist for this provider (host only). */
export const OPENCODE_GO_EGRESS_ALLOWLIST: readonly string[] = Object.freeze([OPENCODE_GO_HOST]);
/** Provider terms recorded verbatim on every receipt. */
export const OPENCODE_GO_TERMS = "terms:opencode-go-subscription-2026-10";
/** The env var carrying the key; falls back to opencode's auth.json. */
export const OPENCODE_GO_API_KEY_ENV = "OPENCODE_GO_API_KEY";
/** Optional env var pinning the stable `x-opencode-session` routing header. */
export const OPENCODE_GO_SESSION_ENV = "OPENCODE_GO_SESSION";
/** The `user-agent` identifying this client to opencode-go. */
export const OPENCODE_GO_USER_AGENT = "motion-fp15-review-image/1.0";
/** Recorded cost source: the subscription, so the estimate is genuinely 0. */
export const OPENCODE_GO_SUBSCRIPTION_SOURCE = "subscription:opencode-go:2026-10";

/** A typed, deliberately key-free unavailability error (fail closed). */
export class OpencodeGoCredentialUnavailableError extends Error {
  public readonly code = "opencode_go_credential_unavailable";

  public constructor(message = "no opencode-go credential is available; the review-image model call fails closed.") {
    super(message);
    this.name = "OpencodeGoCredentialUnavailableError";
  }
}

/** A typed request-shaping error (never carries a credential). */
export class OpencodeGoRequestError extends Error {
  public readonly code = "opencode_go_invalid_request";

  public constructor(message: string) {
    super(message);
    this.name = "OpencodeGoRequestError";
  }
}

/** How the credential resolution ended (the value itself is never returned). */
export interface OpencodeGoCredentialResolution {
  readonly available: boolean;
  /** Where a value came from; `none` means the provider is disabled. */
  readonly source: "env" | "auth_file" | "none";
  readonly alias: string;
}

/** Options for {@link resolveOpencodeGoKey} / {@link bootstrapOpencodeGoCredential}. */
export interface OpencodeGoCredentialOptions {
  /** Environment snapshot; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Override for opencode's auth.json path (tests); defaults to the real one. */
  readonly authJsonPath?: string;
}

/** The default opencode auth.json path (`~/.local/share/opencode/auth.json`). */
export function defaultOpencodeGoAuthJsonPath(home: string = homedir()): string {
  return join(home, ".local", "share", "opencode", "auth.json");
}

/** The key of the `opencode-go` account inside opencode's auth.json. */
interface OpencodeAuthJson {
  readonly [account: string]: { readonly key?: unknown } | undefined;
}

/**
 * Resolves the opencode-go key WITHOUT recording it: environment first, then
 * opencode's auth.json `opencode-go.key`. Returns `null` when unavailable. Never
 * throws on a missing/malformed file (the caller fails closed).
 */
export function resolveOpencodeGoKey(
  options: OpencodeGoCredentialOptions = {},
): { readonly key: string; readonly source: "env" | "auth_file" } | null {
  const env = options.env ?? process.env;
  const fromEnv = env[OPENCODE_GO_API_KEY_ENV];
  if (typeof fromEnv === "string" && fromEnv.trim().length > 0) {
    return { key: fromEnv.trim(), source: "env" };
  }
  const path = options.authJsonPath ?? defaultOpencodeGoAuthJsonPath();
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as OpencodeAuthJson;
    const key = parsed["opencode-go"]?.key;
    if (typeof key === "string" && key.trim().length > 0) {
      return { key: key.trim(), source: "auth_file" };
    }
  } catch {
    // Missing/unreadable/malformed auth.json is simply "unavailable"; the value
    // (and the path's contents) never leaves this function.
  }
  return null;
}

/**
 * Puts the resolved key into the app-side credential store under
 * {@link OPENCODE_GO_CREDENTIAL_ALIAS}. The value stays in memory only; the
 * returned resolution carries the alias and the source, never the value.
 */
export function bootstrapOpencodeGoCredential(
  store: CredentialAliasStore,
  options: OpencodeGoCredentialOptions = {},
): OpencodeGoCredentialResolution {
  const resolved = resolveOpencodeGoKey(options);
  if (resolved === null) {
    return { available: false, source: "none", alias: OPENCODE_GO_CREDENTIAL_ALIAS };
  }
  store.put(OPENCODE_GO_CREDENTIAL_ALIAS, resolved.key);
  return { available: true, source: resolved.source, alias: OPENCODE_GO_CREDENTIAL_ALIAS };
}

/**
 * The app-side provider registration. `enabled` is false when no credential is
 * available, so the gateway refuses with `provider_disabled` (fail closed)
 * before any socket and without any key-related content in the error.
 *
 * `providerClass: "heavy"` matches the measured capacity of an image-review
 * provider whose request body carries base64 images (I-4: 64 MB request /
 * 128 MB response / 120 s). It is a resource profile, never a modality; the FP15
 * review caps bound the actual review payload far below these ceilings. The
 * response `/model` field is probed for the served identity.
 */
export function opencodeGoProviderRegistration(enabled: boolean): ProviderRegistration {
  return {
    providerId: OPENCODE_GO_PROVIDER_ID,
    enabled,
    scheme: "https",
    host: OPENCODE_GO_HOST,
    path: OPENCODE_GO_CHAT_COMPLETIONS_PATH,
    providerClass: "heavy",
    billing: "paid",
    credentialAlias: OPENCODE_GO_CREDENTIAL_ALIAS,
    terms: OPENCODE_GO_TERMS,
    auth: { header: "authorization", scheme: "Bearer" },
    models: [
      {
        modelId: OPENCODE_GO_MODEL_ID,
        servedIdentity: { kind: "json_pointer", name: "/model" },
      },
    ],
  };
}

/** The full registry input (providers + default-deny allowlist) for this host. */
export function opencodeGoRegistryInput(enabled: boolean): {
  readonly providers: readonly ProviderRegistration[];
  readonly egressAllowlist: readonly string[];
} {
  return {
    providers: [opencodeGoProviderRegistration(enabled)],
    egressAllowlist: OPENCODE_GO_EGRESS_ALLOWLIST,
  };
}

// ---------------------------------------------------------------------------
// Request / response shaping (OpenAI chat-completions compatible)
// ---------------------------------------------------------------------------

/** One image delivered by the FP15 transport: base64 bytes plus its MIME type. */
export interface OpencodeGoImagePart {
  readonly mimeType: string;
  /** Standard base64 (no data-URI prefix). */
  readonly data: string;
}

/** One OpenAI chat-completions content part. */
export interface OpencodeGoTextPart {
  readonly type: "text";
  readonly text: string;
}
export interface OpencodeGoImageUrlPart {
  readonly type: "image_url";
  readonly image_url: {
    readonly url: string;
    readonly detail?: "low" | "high" | "original" | "auto";
  };
}
export type OpencodeGoContentPart = OpencodeGoTextPart | OpencodeGoImageUrlPart;

/**
 * Builds the OpenAI chat-completions request BODY for one review-image call.
 *
 * Images are carried as `image_url` parts whose URL is a `data:<mime>;base64,`
 * URI (the DeepSeek-supported inline form), never a path, a URL to fetch or a
 * `resource_link`. The bytes are exactly the FP15-transport-delivered ones.
 * A non-empty image list is required: a review call with no image is a bug, not
 * a text call.
 */
export function buildOpencodeGoReviewRequestBody(input: {
  readonly prompt: string;
  readonly images: readonly OpencodeGoImagePart[];
  readonly modelId?: string;
  readonly detail?: "low" | "high" | "original" | "auto";
}): Uint8Array {
  if (typeof input.prompt !== "string" || input.prompt.length === 0) {
    throw new OpencodeGoRequestError("a review-image call requires a non-empty prompt.");
  }
  if (!Array.isArray(input.images) || input.images.length === 0) {
    throw new OpencodeGoRequestError(
      "a review-image call requires at least one delivered image; text-only calls are out of scope here.",
    );
  }
  const content: OpencodeGoContentPart[] = [{ type: "text", text: input.prompt }];
  for (const image of input.images) {
    if (typeof image.data !== "string" || image.data.length === 0) {
      throw new OpencodeGoRequestError("an image part carries no bytes.");
    }
    const part: OpencodeGoImageUrlPart = {
      type: "image_url",
      image_url: {
        url: `data:${image.mimeType};base64,${image.data}`,
        ...(input.detail !== undefined ? { detail: input.detail } : {}),
      },
    };
    content.push(part);
  }
  const body = {
    model: input.modelId ?? OPENCODE_GO_MODEL_ID,
    stream: false,
    messages: [{ role: "user", content }],
  };
  return new TextEncoder().encode(JSON.stringify(body));
}

/** One parsed OpenAI chat-completions response (only the fields we read). */
export interface OpencodeGoChatCompletion {
  readonly model: string | null;
  readonly content: string | null;
  readonly finishReason: string | null;
  readonly usage: Readonly<Record<string, unknown>> | null;
}

/**
 * Parses the assistant text from a chat-completions response body. Returns null
 * content when the shape is unrecognised; the caller asserts non-empty content.
 */
export function parseOpencodeGoChatCompletion(bytes: Uint8Array): OpencodeGoChatCompletion {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return { model: null, content: null, finishReason: null, usage: null };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { model: null, content: null, finishReason: null, usage: null };
  }
  const record = parsed as Record<string, unknown>;
  const model = typeof record["model"] === "string" ? record["model"] : null;
  const usage =
    typeof record["usage"] === "object" && record["usage"] !== null
      ? (record["usage"] as Record<string, unknown>)
      : null;
  const choices = record["choices"];
  if (!Array.isArray(choices) || choices.length === 0) {
    return { model, content: null, finishReason: null, usage };
  }
  const first = choices[0];
  if (typeof first !== "object" || first === null) {
    return { model, content: null, finishReason: null, usage };
  }
  const finishReason =
    typeof (first as Record<string, unknown>)["finish_reason"] === "string"
      ? ((first as Record<string, unknown>)["finish_reason"] as string)
      : null;
  const message = (first as Record<string, unknown>)["message"];
  const content =
    typeof message === "object" &&
    message !== null &&
    typeof (message as Record<string, unknown>)["content"] === "string"
      ? ((message as Record<string, unknown>)["content"] as string)
      : null;
  return { model, content, finishReason, usage };
}

// ---------------------------------------------------------------------------
// The gateway handle (transport with the routing header)
// ---------------------------------------------------------------------------

/**
 * A transport that adds opencode-go's required stable session + user-agent
 * headers. The FP47 gateway still decides the URL (allowlist + registration),
 * the size ceiling, the timeout and the credential; this wrapper only completes
 * the provider's routing contract, exactly as the auth header is added there.
 */
export function createSessionHeaderTransport(
  sessionId: string,
  base: GatewayTransport = createNodeHttpTransport(),
): GatewayTransport {
  return {
    send(request: GatewayTransportRequest): Promise<GatewayTransportResponse> {
      return base.send({
        ...request,
        headers: {
          ...request.headers,
          "x-opencode-session": sessionId,
          "user-agent": OPENCODE_GO_USER_AGENT,
        },
      });
    },
  };
}

/** Resolve the stable session id: env override, else a fresh one per process. */
export function resolveSessionId(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const fromEnv = env[OPENCODE_GO_SESSION_ENV];
  if (typeof fromEnv === "string" && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }
  return randomUUID();
}

/** Configuration for {@link createOpencodeGoGateway}. */
export interface OpencodeGoGatewayConfig {
  readonly connection: ProjectStoreConnection;
  readonly casRoot: string;
  readonly cost: CostGovernanceApi;
  readonly credentialStore: CredentialAliasStore;
  readonly logger?: GatewayLogger;
  readonly sessionId?: string;
  /** Injectable transport (tests); defaults to the session-header HTTP transport. */
  readonly transport?: GatewayTransport;
  /** Credential source override (tests); defaults to env then the real auth.json. */
  readonly credentialOptions?: OpencodeGoCredentialOptions;
}

/** The assembled opencode-go handle. */
export interface OpencodeGoGatewayHandle {
  readonly gateway: ExternalModelGateway;
  /** Whether a credential was available at assembly (else the provider is disabled). */
  readonly credentialAvailable: boolean;
  readonly credentialSource: OpencodeGoCredentialResolution["source"];
  readonly sessionId: string;
  /** Throws the typed, key-free error when no credential is available. */
  assertAvailable(): void;
}

/**
 * Assembles the app-side opencode-go gateway: bootstrap the credential, register
 * the provider (disabled when no key) and build the FP47 gateway. The provider
 * is always registered; absence of a key only disables it (fail closed), never
 * throws a key-related error at construction.
 */
export function createOpencodeGoGateway(config: OpencodeGoGatewayConfig): OpencodeGoGatewayHandle {
  const credential = bootstrapOpencodeGoCredential(config.credentialStore, config.credentialOptions ?? {});
  const sessionId = config.sessionId ?? resolveSessionId();
  const transport = config.transport ?? createSessionHeaderTransport(sessionId);
  const gateway = createExternalModelGateway({
    connection: config.connection,
    casRoot: config.casRoot,
    cost: config.cost,
    credentialStore: config.credentialStore,
    registry: opencodeGoRegistryInput(credential.available),
    transport,
    executionContext: "app",
    ...(config.logger !== undefined ? { logger: config.logger } : {}),
  });
  return {
    gateway,
    credentialAvailable: credential.available,
    credentialSource: credential.source,
    sessionId,
    assertAvailable(): void {
      if (!credential.available) {
        throw new OpencodeGoCredentialUnavailableError();
      }
    },
  };
}

/**
 * The genuinely-zero paid estimate for one subscription call. The unit price is
 * 0 micros and the source is the subscription, so the FP31 gate admits it with a
 * project budget of 0 WITHOUT any approval-free backdoor: the estimate is
 * recorded, the approval is explicit (approved max 0) and the ledger/recording
 * path is the ordinary one.
 */
export function opencodeGoSubscriptionPriceSource(): PriceSourceInput {
  return {
    kind: "PRICE_TABLE_SNAPSHOT",
    pricingVersionOrDate: "2026-10-16",
    unitPrice: { currency: "USD", micros: 0 },
    quantity: 1,
    sourceReference: OPENCODE_GO_SUBSCRIPTION_SOURCE,
  };
}

/** The approval an operator grants for one 0-micros subscription call. */
export const OPENCODE_GO_SUBSCRIPTION_APPROVER = "local-operator:opencode-go-subscription";

/** The explicit local approval prepared for one 0-micros subscription call. */
export interface OpencodeGoSubscriptionApproval {
  readonly approvalId: string;
  readonly estimateId: string;
  readonly priceSource: PriceSourceInput;
}

/**
 * Prepares the ordinary FP31 estimate + explicit local approval for one
 * subscription call. The estimate amount is genuinely 0 (unit price 0 micros), so
 * `reserveBudget` succeeds with a project budget of 0 and NO approval-free
 * backdoor is introduced: the estimate, the operator approval (max 0), the
 * reservation, the ledger entry and the cost event are all the ordinary ones.
 *
 * `payloadRef` and the canonical `requestPayload` MUST match what the gateway
 * will use ({providerId, modelId, payloadRef}) so the approval binds the same
 * estimate the gateway re-derives (FP47 §6.3).
 */
export async function prepareOpencodeGoSubscriptionApproval(
  cost: CostGovernanceApi,
  input: {
    readonly projectId: string;
    readonly logicalPaidOperationId: string;
    readonly payloadRef: string;
    readonly approverRef?: string;
  },
): Promise<OpencodeGoSubscriptionApproval> {
  const priceSource = opencodeGoSubscriptionPriceSource();
  const estimate = await cost.estimatePaidRequest({
    projectId: input.projectId,
    logicalPaidOperationId: input.logicalPaidOperationId,
    provider: OPENCODE_GO_PROVIDER_ID,
    model: OPENCODE_GO_MODEL_ID,
    requestPayload: {
      providerId: OPENCODE_GO_PROVIDER_ID,
      modelId: OPENCODE_GO_MODEL_ID,
      payloadRef: input.payloadRef,
    },
    credentialAlias: OPENCODE_GO_CREDENTIAL_ALIAS,
    priceSource,
  });
  const approval = await cost.approveEstimate(estimate.estimateId, {
    approvedMaxAmount: { currency: "USD", micros: 0 },
    approverRef: input.approverRef ?? OPENCODE_GO_SUBSCRIPTION_APPROVER,
    operatorConfirmed: true,
  });
  return { approvalId: approval.approvalId, estimateId: estimate.estimateId, priceSource };
}
