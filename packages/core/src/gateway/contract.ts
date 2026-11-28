// FP47-external-model-gateway-core — typed contract.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-C-GATEWAY-001.md
// (APPROVED 2026-10-11) and node document
// docs/construction/VM-FACTORY-001/FP47-external-model-gateway-core.md §6/§9.
//
// The gateway is the single audited egress boundary for external model calls.
// It is app-side only: the render process, Chrome and component code have no
// handle to it (I-7), and no renderer/browser package may import it (the
// dependency-cruiser rule `rule-E-renderer-no-gateway` enforces this).
//
// Boundary: this module carries NO provider-specific business logic for image or
// video generation or TTS (FP32/FP34); a provider class is a resource profile
// (I-4 timeout/byte limits), never a modality. There is no model-visible URL,
// header, path or credential parameter: the request names only a registered
// provider id, a model id and a CAS payload reference, and every network detail
// (host, path, auth header) is app-side registration data.
import type { ProjectStoreConnection } from "@motion/project-store";

import type { CostGovernanceApi, CredentialAliasStore, PriceSourceInput } from "../cost/index.js";
import type { GatewayTransport } from "./transport.js";

/** Where the gateway believes it is running. Only `app` may hold the gateway. */
export type GatewayExecutionContext = "app" | "render" | "browser" | "unknown";

/**
 * A provider class is a pure resource profile (I-4 wall-clock + byte ceiling).
 * It deliberately names no modality, because image/video generation and TTS
 * semantics belong to FP32/FP34, not to the gateway core (node §8).
 */
export type ProviderClass = "low" | "standard" | "heavy";

/** The I-4 limits enforced for one provider class. */
export interface ProviderClassLimit {
  readonly timeoutMs: number;
  readonly maxRequestBytes: number;
  readonly maxResponseBytes: number;
}

/**
 * The frozen per-class limits. A response over `maxResponseBytes` is truncated
 * to an error and never stored; a call over `timeoutMs` becomes UNKNOWN (sent,
 * no response), never FAILED.
 */
export const PROVIDER_CLASS_LIMITS: Readonly<Record<ProviderClass, ProviderClassLimit>> =
  Object.freeze({
    low: Object.freeze({ timeoutMs: 10_000, maxRequestBytes: 1_000_000, maxResponseBytes: 2_000_000 }),
    standard: Object.freeze({
      timeoutMs: 30_000,
      maxRequestBytes: 8_000_000,
      maxResponseBytes: 16_000_000,
    }),
    heavy: Object.freeze({
      timeoutMs: 120_000,
      maxRequestBytes: 64_000_000,
      maxResponseBytes: 128_000_000,
    }),
  });

/** One member of the class enum (for validation). */
export const PROVIDER_CLASSES: readonly ProviderClass[] = ["low", "standard", "heavy"];

/**
 * Where the provider declares the model identity it actually served. Read only
 * from the response, never from the request (node §6.2). App-side registration
 * data, never model-visible.
 */
export interface ServedIdentityProbe {
  readonly kind: "header" | "json_pointer";
  /** Lowercase header name, or a JSON pointer such as `/model`. */
  readonly name: string;
}

/** One registered model under a provider. */
export interface ProviderModelRegistration {
  readonly modelId: string;
  /** Optional response probe for the served identity. */
  readonly servedIdentity?: ServedIdentityProbe;
}

/** The fixed auth header shape; the value is injected at call time only. */
export interface ProviderAuthConfig {
  /** Header name, e.g. `authorization`. */
  readonly header: string;
  /** Optional scheme prefix, e.g. `Bearer`. */
  readonly scheme?: string;
}

/** One app-side provider registration (identity + fixed egress target). */
export interface ProviderRegistration {
  readonly providerId: string;
  readonly enabled: boolean;
  readonly scheme: "http" | "https";
  /** Fixed host[:port]; must not carry the scheme's default port. */
  readonly host: string;
  /** Fixed request path beginning with `/`. */
  readonly path: string;
  readonly providerClass: ProviderClass;
  readonly billing: "paid" | "free";
  /** Credential alias only; the value never enters this module's records (I-14a). */
  readonly credentialAlias: string;
  /** Provider terms recorded in every receipt/provenance record. */
  readonly terms: string;
  /**
   * Optional TIGHTEN-ONLY request timeout. It may only be <= the provider
   * class's limit (I-4): a registration can shorten a timeout, never lengthen
   * one. Absent means "use the class limit".
   */
  readonly timeoutMs?: number;
  readonly auth?: ProviderAuthConfig;
  readonly models: readonly ProviderModelRegistration[];
}

/** The gateway's registry configuration: providers plus the default-deny list. */
export interface ProviderRegistryInput {
  readonly providers: readonly ProviderRegistration[];
  /** Allowed egress hosts (`host[:port]`, case-insensitive). Empty = deny all. */
  readonly egressAllowlist: readonly string[];
}

/** A validated, frozen provider registration plus its resolved limits. */
export interface RegisteredProvider {
  readonly providerId: string;
  readonly enabled: boolean;
  readonly scheme: "http" | "https";
  readonly host: string;
  readonly path: string;
  readonly providerClass: ProviderClass;
  readonly billing: "paid" | "free";
  readonly credentialAlias: string;
  readonly terms: string;
  readonly auth: ProviderAuthConfig;
  readonly models: readonly ProviderModelRegistration[];
  readonly limit: ProviderClassLimit;
  /** Effective timeout: the class limit unless tightened by the registration. */
  readonly timeoutMs: number;
}

/** FP31 context the gateway needs before it may open a socket. */
export interface GatewayBudgetContext {
  readonly projectId: string;
  readonly logicalPaidOperationId: string;
  /** Session identity (I-8), recorded on the cost event. */
  readonly sessionId: string;
  /** Required for a paid provider; the FP31 price source for the estimate. */
  readonly priceSource?: PriceSourceInput | null;
  /** Required for a paid provider; the local operator's approval id. */
  readonly approvalId?: string;
  readonly revisionId?: string;
  readonly shotId?: string;
}

/**
 * The single external-call request (node §9). It names only identity and a CAS
 * payload reference — never a URL, header, path or credential.
 */
export interface CallExternalModelRequest {
  readonly providerId: string;
  readonly modelId: string;
  /** CAS content hash of the request payload bytes (`sha256:<64 hex>`). */
  readonly payloadRef: string;
  readonly budgetContext: GatewayBudgetContext;
}

/** Outcome vocabulary of one gateway call. */
export type GatewayCallStatus = "SUCCEEDED" | "FAILED_DEFINITE" | "REFUSED" | "UNKNOWN";

/** How the served identity was determined (or that it was unclaimed). */
export type ServedIdentitySource = "response_claim" | "unclaimed_identity";

/** A structured, redacted failure returned instead of throwing. */
export interface GatewayFailure {
  readonly code: string;
  readonly message: string;
  readonly detail: Readonly<Record<string, unknown>>;
}

/** The result of {@link ExternalModelGateway.callExternalModel}. */
export interface GatewayCallResult {
  readonly status: GatewayCallStatus;
  /** Content-addressed ref of the durable gateway receipt, or null if none. */
  readonly receiptRef: string | null;
  /** Content-addressed ref of the provenance record, or null if none. */
  readonly provenanceRef: string | null;
  /** CAS ref of the stored response bytes, or null (error / not stored). */
  readonly outputRef: string | null;
  /** The model identity the response claimed, or null when unclaimed. */
  readonly servedModelIdentity: string | null;
  /** FP31 ledger entry id when the call settled, else null. */
  readonly ledgerEntryId: string | null;
  readonly failure: GatewayFailure | null;
}

/** A logger sink; the gateway only ever passes redacted text to it. */
export interface GatewayLogger {
  log(level: "debug" | "info" | "warn" | "error", message: string): void;
}

/** One input reference recorded in a provenance record. */
export interface GatewayInputRef {
  /** `payload` for the request body, `context` for a referenced CAS object. */
  readonly kind: "payload" | "context";
  readonly ref: string;
}

/** The durable receipt record (content-addressed in the project CAS). */
export interface GatewayReceiptRecord {
  readonly kind: "external_model_gateway_receipt";
  readonly version: 1;
  readonly callId: string;
  readonly projectId: string;
  readonly providerId: string;
  readonly requestedModelId: string;
  readonly identitySource: ServedIdentitySource;
  /** The identity the response claimed (recorded), or null when unclaimed. */
  readonly servedModelIdentity: string | null;
  readonly host: string;
  readonly path: string;
  readonly providerTerms: string;
  readonly credentialAlias: string;
  readonly requestHash: string;
  readonly responseHash: string | null;
  readonly bytesIn: number;
  readonly bytesOut: number;
  readonly latencyMs: number;
  readonly status: GatewayCallStatus;
  readonly fp31LedgerEntryId: string | null;
  readonly recordedAt: string;
}

/** The durable provenance record linking a call to its inputs and output (AI-12). */
export interface GatewayProvenanceRecord {
  readonly kind: "external_model_gateway_provenance";
  readonly version: 1;
  readonly callId: string;
  readonly receiptRef: string;
  readonly projectId: string;
  readonly revisionId: string | null;
  readonly shotId: string | null;
  readonly providerId: string;
  readonly servedModelIdentity: string | null;
  readonly inputs: readonly GatewayInputRef[];
  /** CAS ref of the response bytes, or null when nothing was stored. */
  readonly outputRef: string | null;
  readonly requestHash: string;
  readonly responseHash: string | null;
  readonly recordedAt: string;
}

/** The gateway surface (node §9). */
export interface ExternalModelGateway {
  callExternalModel(request: CallExternalModelRequest): Promise<GatewayCallResult>;
}

/** Configuration for {@link createExternalModelGateway}. */
export interface ExternalModelGatewayConfig {
  readonly connection: ProjectStoreConnection;
  readonly casRoot: string;
  readonly cost: CostGovernanceApi;
  readonly credentialStore: CredentialAliasStore;
  readonly registry: ProviderRegistryInput;
  readonly transport?: GatewayTransport;
  readonly logger?: GatewayLogger;
  readonly now?: () => string;
  /** Injectable execution context; defaults to {@link detectGatewayExecutionContext}. */
  readonly executionContext?: GatewayExecutionContext;
}
