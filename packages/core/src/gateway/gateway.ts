// FP47-external-model-gateway-core — the gateway implementation.
//
// One audited egress boundary (ACR-FACTORY-C-GATEWAY-001 §6; node §6). The
// pre-call order is fixed and every step fails closed:
//
//   1. execution-context guard (I-7)
//   2. provider identity: registered provider id + model id (node §6.2)
//   3. provider enabled + egress allowlist, host only (I-14) — before any socket
//   4. payload resolved from CAS and request-size checked (I-4)
//   5. credential injected at call time from the FP31 store (I-14a)
//   6. for a paid provider: FP31 estimate -> approval -> atomic reservation
//      (budget check) -> DISPATCHING, all before the socket (node §6.3)
//   7. the network call, with the provider class's timeout and byte ceiling
//   8. served identity read from the RESPONSE, never from the request (node §6.2)
//   9. response stored in CAS under the ceiling, FP31 settlement + cost event,
//      then the durable receipt and provenance records (node §6.4/§6.5)
//
// The module holds no provider-specific business logic (FP32/FP34 own that) and
// no credential value ever leaves the request header: records and every log or
// error line carry only the credential alias or a redacted message.
import { randomUUID } from "node:crypto";

import {
  canonicalizeCapabilityParams,
  computeContentHash,
  createCasByteStore,
  sha256Prefixed,
  type CasByteStore,
} from "@motion/project-store";

import type { ApprovalEntity, CostGovernanceApi, CredentialAliasStore } from "../cost/index.js";
import type {
  CallExternalModelRequest,
  ExternalModelGateway,
  ExternalModelGatewayConfig,
  GatewayBudgetContext,
  GatewayCallResult,
  GatewayCallStatus,
  GatewayExecutionContext,
  GatewayFailure,
  GatewayInputRef,
  GatewayLogger,
  GatewayProvenanceRecord,
  GatewayReceiptRecord,
  ProviderModelRegistration,
  RegisteredProvider,
  ServedIdentitySource,
} from "./contract.js";
import { GatewayError, GatewayUnavailableError, hasStringCode, type GatewayErrorCode } from "./errors.js";
import { detectGatewayExecutionContext, isAppGatewayContext } from "./execution-context.js";
import { createProviderRegistry, type ProviderRegistry } from "./provider-registry.js";
import { createRedactor, type Redactor } from "./redaction.js";
import { createGatewayRecordStore, type GatewayRecordStore } from "./receipt-store.js";
import { createNodeHttpTransport, type GatewayTransportResponse } from "./transport.js";

const SILENT_LOGGER: GatewayLogger = { log: () => undefined };

type LogLevel = "debug" | "info" | "warn" | "error";

/** Per-call state: the redactor is built once the credential value is known. */
interface CallState {
  readonly redactor: Redactor;
}

function failureOf(error: GatewayError, servedModelIdentity: string | null = null): GatewayCallResult {
  return {
    status: "REFUSED",
    receiptRef: null,
    provenanceRef: null,
    outputRef: null,
    servedModelIdentity,
    ledgerEntryId: null,
    failure: error.toFailure(),
  };
}

function rawFailure(
  code: GatewayErrorCode | string,
  message: string,
  detail: Readonly<Record<string, unknown>> = {},
): GatewayFailure {
  return { code, message, detail };
}

/** Reads the served identity from the response, per the registration's probe. */
function readServedIdentity(
  response: GatewayTransportResponse,
  probe: ProviderModelRegistration["servedIdentity"],
): string | null {
  if (probe === undefined) {
    return null;
  }
  if (probe.kind === "header") {
    return response.headers[probe.name.toLowerCase()] ?? null;
  }
  try {
    let cursor: unknown = JSON.parse(new TextDecoder().decode(response.body));
    for (const rawSegment of probe.name.split("/").slice(1)) {
      const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
      if (typeof cursor !== "object" || cursor === null) {
        return null;
      }
      cursor = (cursor as Record<string, unknown>)[segment];
    }
    return typeof cursor === "string" ? cursor : null;
  } catch {
    return null;
  }
}

function isSuccessStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

function isRedirectStatus(status: number): boolean {
  return status >= 300 && status < 400;
}

/** Builds the fixed egress URL from app-side registration data (never model input). */
function providerUrl(provider: RegisteredProvider): string {
  return `${provider.scheme}://${provider.host}${provider.path}`;
}

/** The canonical request descriptor hashed into the receipt (node §6.4). */
function requestDescriptor(provider: RegisteredProvider, request: CallExternalModelRequest): string {
  return canonicalizeCapabilityParams({
    providerId: provider.providerId,
    modelId: request.modelId,
    payloadRef: request.payloadRef,
    host: provider.host,
    path: provider.path,
  });
}

function mapCostError(error: unknown, state: CallState): GatewayFailure {
  if (error instanceof GatewayError) {
    return error.toFailure();
  }
  if (hasStringCode(error)) {
    return rawFailure(error.code, state.redactor.redact(error.message));
  }
  return rawFailure("internal_error", state.redactor.redact(String(error)));
}

/**
 * Creates the app-side external model gateway. Throws
 * {@link GatewayUnavailableError} when the current execution context is not the
 * app-side host (I-7): the render process, Chrome and component code can never
 * obtain a handle.
 */
export function createExternalModelGateway(
  config: ExternalModelGatewayConfig,
): ExternalModelGateway {
  const context: GatewayExecutionContext =
    config.executionContext ?? detectGatewayExecutionContext();
  if (!isAppGatewayContext(context)) {
    throw new GatewayUnavailableError(context);
  }

  const registry: ProviderRegistry = createProviderRegistry(config.registry);
  const cas: CasByteStore = createCasByteStore(config.connection, config.casRoot);
  const recordStore: GatewayRecordStore = createGatewayRecordStore(cas);
  const cost: CostGovernanceApi = config.cost;
  const credentialStore: CredentialAliasStore = config.credentialStore;
  const transport = config.transport ?? createNodeHttpTransport();
  const logger = config.logger ?? SILENT_LOGGER;
  const now = config.now ?? (() => new Date().toISOString());

  function logLine(state: CallState, level: LogLevel, message: string): void {
    logger.log(level, state.redactor.redact(message));
  }

  interface ReceiptInput {
    readonly provider: RegisteredProvider;
    readonly request: CallExternalModelRequest;
    readonly requestHash: string;
    readonly responseHash: string | null;
    readonly bytesIn: number;
    readonly bytesOut: number;
    readonly latencyMs: number;
    readonly status: GatewayCallStatus;
    readonly servedModelIdentity: string | null;
    readonly identitySource: ServedIdentitySource;
    readonly ledgerEntryId: string | null;
  }

  function writeReceipt(state: CallState, input: ReceiptInput): string {
    const record: GatewayReceiptRecord = {
      kind: "external_model_gateway_receipt",
      version: 1,
      callId: `call_${randomUUID()}`,
      projectId: input.request.budgetContext.projectId,
      providerId: input.provider.providerId,
      requestedModelId: input.request.modelId,
      identitySource: input.identitySource,
      servedModelIdentity: input.servedModelIdentity,
      host: input.provider.host,
      path: input.provider.path,
      providerTerms: input.provider.terms,
      credentialAlias: input.provider.credentialAlias,
      requestHash: input.requestHash,
      responseHash: input.responseHash,
      bytesIn: input.bytesIn,
      bytesOut: input.bytesOut,
      latencyMs: input.latencyMs,
      status: input.status,
      fp31LedgerEntryId: input.ledgerEntryId,
      recordedAt: now(),
    };
    const ref = recordStore.putReceipt(record);
    logLine(state, "info", `gateway receipt ${ref} provider=${input.provider.providerId} status=${input.status}`);
    return ref;
  }

  function writeProvenance(
    state: CallState,
    input: {
      readonly provider: RegisteredProvider;
      readonly request: CallExternalModelRequest;
      readonly receiptRef: string;
      readonly outputRef: string;
      readonly requestHash: string;
      readonly responseHash: string;
      readonly servedModelIdentity: string | null;
    },
  ): string {
    const inputs: readonly GatewayInputRef[] = [{ kind: "payload", ref: input.request.payloadRef }];
    const record: GatewayProvenanceRecord = {
      kind: "external_model_gateway_provenance",
      version: 1,
      callId: `call_${randomUUID()}`,
      receiptRef: input.receiptRef,
      projectId: input.request.budgetContext.projectId,
      revisionId: input.request.budgetContext.revisionId ?? null,
      shotId: input.request.budgetContext.shotId ?? null,
      providerId: input.provider.providerId,
      servedModelIdentity: input.servedModelIdentity,
      inputs,
      outputRef: input.outputRef,
      requestHash: input.requestHash,
      responseHash: input.responseHash,
      recordedAt: now(),
    };
    const ref = recordStore.putProvenance(record);
    logLine(state, "info", `gateway provenance ${ref} outputRef=${input.outputRef}`);
    return ref;
  }

  async function settlePaidFailure(
    state: CallState,
    callAttemptId: string | null,
    outcome: "FAILED_DEFINITE" | "UNKNOWN",
    currency: string,
  ): Promise<string | null> {
    if (callAttemptId === null) {
      return null;
    }
    try {
      if (outcome === "UNKNOWN") {
        await cost.markUnknown(callAttemptId);
        return null;
      }
      const ledger = await cost.settleReceipt(callAttemptId, {
        actualAmount: { currency, micros: 0 },
        outcome: "FAILED_DEFINITE",
      });
      return ledger.ledgerEntryId;
    } catch (error) {
      logLine(state, "warn", `FP31 settlement of a failed call did not complete: ${String(error)}`);
      return null;
    }
  }

  return {
    async callExternalModel(request: CallExternalModelRequest): Promise<GatewayCallResult> {
      // 1. Execution-context guard (defence in depth; the factory already refused).
      if (!isAppGatewayContext(context)) {
        return failureOf(new GatewayUnavailableError(context));
      }

      const providerId = request.providerId;
      const modelId = request.modelId;
      if (typeof providerId !== "string" || providerId.trim() === "") {
        return failureOf(new GatewayError("unknown_provider", "providerId must be a non-empty string."));
      }
      if (typeof modelId !== "string" || modelId.trim() === "") {
        return failureOf(new GatewayError("unknown_model", "modelId must be a non-empty string."));
      }

      // 2. Provider identity — refused before anything else.
      const provider = registry.getProvider(providerId);
      if (provider === undefined) {
        return failureOf(
          new GatewayError("unknown_provider", `no provider ${JSON.stringify(providerId)} is registered.`, { providerId }),
        );
      }
      const model = registry.getModel(providerId, modelId);
      if (model === undefined) {
        return failureOf(
          new GatewayError("unknown_model", `provider ${JSON.stringify(providerId)} does not register model ${JSON.stringify(modelId)}.`, { providerId, modelId }),
        );
      }

      // 3. Provider enabled + default-deny egress allowlist (zero bytes so far).
      if (!provider.enabled) {
        return failureOf(new GatewayError("provider_disabled", `provider ${JSON.stringify(providerId)} is not enabled.`, { providerId }));
      }
      if (!registry.isHostAllowed(provider.host)) {
        return failureOf(
          new GatewayError("egress_host_not_allowed", `host ${JSON.stringify(provider.host)} is not on the egress allowlist (default-deny).`, { host: provider.host }),
        );
      }

      // 4. Payload from CAS + request-size ceiling (I-4).
      let payloadBytes: Uint8Array;
      try {
        payloadBytes = cas.readObject(request.payloadRef);
      } catch (error) {
        return failureOf(
          new GatewayError("payload_missing", `request payload ${JSON.stringify(request.payloadRef)} is not in the CAS: ${String(error)}`),
        );
      }
      if (payloadBytes.byteLength > provider.limit.maxRequestBytes) {
        return failureOf(
          new GatewayError("request_too_large", `request payload ${payloadBytes.byteLength} bytes exceeds the ${provider.limit.maxRequestBytes} byte ceiling for class ${provider.providerClass}.`, { bytesIn: payloadBytes.byteLength }),
        );
      }

      // 5. Credential injected at call time (never recorded, never logged raw).
      const secret = credentialStore.resolve(provider.credentialAlias);
      if (secret === undefined) {
        return failureOf(
          new GatewayError("gateway_config_invalid", `credential alias ${JSON.stringify(provider.credentialAlias)} has no value in the app-side store.`, { credentialAlias: provider.credentialAlias }),
        );
      }
      const state: CallState = { redactor: createRedactor([secret]) };

      const requestHash = sha256Prefixed(requestDescriptor(provider, request));

      // 6. FP31 pre-call order for a paid provider: estimate -> approval -> atomic
      //    reservation (budget check) -> DISPATCHING, all before the socket.
      let callAttemptId: string | null = null;
      let settlementCurrency = "USD";
      let estimateMicros = 0;
      let logicalPaidOperationId: string | null = null;
      if (provider.billing === "paid") {
        const budget: GatewayBudgetContext = request.budgetContext;
        logicalPaidOperationId = budget.logicalPaidOperationId;
        if (budget.priceSource === undefined || budget.priceSource === null) {
          return failureOf(new GatewayError("estimate_missing", "a paid call requires a price source (estimate fails closed).", { providerId }));
        }
        if (typeof budget.approvalId !== "string" || budget.approvalId.trim() === "") {
          return failureOf(new GatewayError("paid_call_not_approved", "a paid call requires an explicit local operator approval id.", { providerId }));
        }
        try {
          const estimate = await cost.estimatePaidRequest({
            projectId: budget.projectId,
            logicalPaidOperationId: budget.logicalPaidOperationId,
            provider: provider.providerId,
            model: modelId,
            requestPayload: { providerId: provider.providerId, modelId, payloadRef: request.payloadRef },
            credentialAlias: provider.credentialAlias,
            priceSource: budget.priceSource,
          });
          const approval: ApprovalEntity | null = cost.getApproval(budget.approvalId);
          if (approval === null) {
            return failureOf(new GatewayError("paid_call_not_approved", `no approval ${JSON.stringify(budget.approvalId)} exists; the call fails closed.`, { approvalId: budget.approvalId }));
          }
          if (approval.estimateId !== estimate.estimateId) {
            return failureOf(
              new GatewayError("paid_call_not_approved", `approval ${JSON.stringify(budget.approvalId)} is bound to a different estimate; re-approval is required.`, { approvalId: budget.approvalId }),
            );
          }
          settlementCurrency = approval.approvedMaxAmount.currency;
          estimateMicros = estimate.estimatedAmount.micros;
          const reservation = await cost.reserveBudget(budget.approvalId);
          const attempt = await cost.beginDispatch(reservation.reservationId);
          callAttemptId = attempt.callAttemptId;
        } catch (error) {
          const failure = mapCostError(error, state);
          logLine(state, "warn", `paid pre-call refused: ${failure.message}`);
          return { status: "REFUSED", receiptRef: null, provenanceRef: null, outputRef: null, servedModelIdentity: null, ledgerEntryId: null, failure };
        }
      }

      // 7. The network call.
      const url = providerUrl(provider);
      const headers: Record<string, string> = {
        "content-type": "application/json",
        connection: "close",
        [provider.auth.header]:
          provider.auth.scheme === undefined ? secret : `${provider.auth.scheme} ${secret}`,
      };
      // The credential is interpolated into this diagnostic line ON PURPOSE so
      // that redaction (I-14a) is exercised on a real secret: `logLine` passes
      // the whole message through the call's redactor before the sink sees it.
      logLine(state, "info", `gateway call provider=${provider.providerId} model=${modelId} host=${provider.host} bytesIn=${payloadBytes.byteLength} auth=${secret}`);

      const startedAt = Date.now();
      let response: GatewayTransportResponse;
      try {
        response = await transport.send({
          url,
          method: "POST",
          headers,
          body: payloadBytes,
          timeoutMs: provider.timeoutMs,
          maxResponseBytes: provider.limit.maxResponseBytes,
        });
      } catch (error) {
        const latencyMs = Date.now() - startedAt;
        const mapped = error instanceof GatewayError
          ? new GatewayError(error.code, state.redactor.redact(error.message), error.detail)
          : hasStringCode(error)
            ? new GatewayError(error.code, state.redactor.redact(error.message))
            : new GatewayError("transport_network", state.redactor.redact(`transport error: ${String(error)}`));
        const unknown = mapped.code === "transport_timeout" || mapped.code === "transport_network";
        const ledgerEntryId = await settlePaidFailure(
          state,
          callAttemptId,
          unknown ? "UNKNOWN" : "FAILED_DEFINITE",
          settlementCurrency,
        );
        const status: GatewayCallStatus = unknown ? "UNKNOWN" : "FAILED_DEFINITE";
        const receiptRef = writeReceipt(state, {
          provider,
          request,
          requestHash,
          responseHash: null,
          bytesIn: payloadBytes.byteLength,
          bytesOut: 0,
          latencyMs,
          status,
          servedModelIdentity: null,
          identitySource: "unclaimed_identity",
          ledgerEntryId,
        });
        return {
          status,
          receiptRef,
          provenanceRef: null,
          outputRef: null,
          servedModelIdentity: null,
          ledgerEntryId,
          failure: mapped.toFailure(),
        };
      }

      const latencyMs = Date.now() - startedAt;

      // 8. Identity is read from the response, never the request (node §6.2).
      const servedModelIdentity = readServedIdentity(response, model.servedIdentity);
      const identitySource: ServedIdentitySource =
        servedModelIdentity === null ? "unclaimed_identity" : "response_claim";
      const responseHash = computeContentHash(response.body);
      const common = {
        provider,
        request,
        requestHash,
        bytesIn: payloadBytes.byteLength,
        bytesOut: response.body.byteLength,
        latencyMs,
        servedModelIdentity,
        identitySource,
      } as const;

      if (isRedirectStatus(response.status)) {
        const ledgerEntryId = await settlePaidFailure(state, callAttemptId, "FAILED_DEFINITE", settlementCurrency);
        const receiptRef = writeReceipt(state, { ...common, responseHash, status: "FAILED_DEFINITE", ledgerEntryId });
        return {
          status: "FAILED_DEFINITE",
          receiptRef,
          provenanceRef: null,
          outputRef: null,
          servedModelIdentity,
          ledgerEntryId,
          failure: rawFailure("transport_redirect", `provider returned a redirect (${response.status}); redirects are never followed (I-6).`, { status: response.status }),
        };
      }

      if (!isSuccessStatus(response.status)) {
        const ledgerEntryId = await settlePaidFailure(state, callAttemptId, "FAILED_DEFINITE", settlementCurrency);
        const receiptRef = writeReceipt(state, { ...common, responseHash, status: "FAILED_DEFINITE", ledgerEntryId });
        return {
          status: "FAILED_DEFINITE",
          receiptRef,
          provenanceRef: null,
          outputRef: null,
          servedModelIdentity,
          ledgerEntryId,
          failure: rawFailure("provider_error", `provider returned HTTP ${response.status}.`, { status: response.status }),
        };
      }

      // A response that claims a model identity this provider does not register is
      // refused, and the CLAIMED identity is what gets recorded (never the asked
      // model): the response is untrusted about its own identity.
      if (servedModelIdentity !== null && registry.getModel(provider.providerId, servedModelIdentity) === undefined) {
        const ledgerEntryId = await settlePaidFailure(state, callAttemptId, "FAILED_DEFINITE", settlementCurrency);
        const receiptRef = writeReceipt(state, { ...common, responseHash, status: "REFUSED", ledgerEntryId });
        return {
          status: "REFUSED",
          receiptRef,
          provenanceRef: null,
          outputRef: null,
          servedModelIdentity,
          ledgerEntryId,
          failure: rawFailure(
            "provider_identity_mismatch",
            `provider ${JSON.stringify(provider.providerId)} claimed to serve ${JSON.stringify(servedModelIdentity)}, which is not a registered model; the call is refused and the claimed identity is recorded.`,
            { requestedModelId: modelId, servedModelIdentity },
          ),
        };
      }

      // 9. Success: store the response bytes under the ceiling, settle FP31,
      //    record the cost event, then the durable receipt + provenance records.
      const outputRef = cas.putObject(response.body).contentHash;
      let ledgerEntryId: string | null = null;
      if (provider.billing === "paid" && callAttemptId !== null) {
        try {
          const ledger = await cost.settleReceipt(callAttemptId, {
            actualAmount: { currency: settlementCurrency, micros: estimateMicros },
            outcome: "SUCCEEDED",
            receiptReference: responseHash,
          });
          ledgerEntryId = ledger.ledgerEntryId;
        } catch (error) {
          logLine(state, "warn", `FP31 success settlement did not complete: ${String(error)}`);
        }
      }
      if (provider.billing === "paid" && logicalPaidOperationId !== null) {
        try {
          await cost.recordCostEvent({
            projectId: request.budgetContext.projectId,
            logicalPaidOperationId,
            provider: provider.providerId,
            unit: "call",
            quantity: 1,
            amount: { currency: settlementCurrency, micros: ledgerEntryId === null ? 0 : estimateMicros },
            credentialAlias: provider.credentialAlias,
            sessionId: request.budgetContext.sessionId,
            ...(request.budgetContext.revisionId !== undefined ? { revisionId: request.budgetContext.revisionId } : {}),
            ...(request.budgetContext.shotId !== undefined ? { shotId: request.budgetContext.shotId } : {}),
            occurredAt: now(),
          });
        } catch (error) {
          logLine(state, "warn", `cost event was not recorded: ${String(error)}`);
        }
      }

      const receiptRef = writeReceipt(state, { ...common, responseHash, status: "SUCCEEDED", ledgerEntryId });
      const provenanceRef = writeProvenance(state, {
        provider,
        request,
        receiptRef,
        outputRef,
        requestHash,
        responseHash,
        servedModelIdentity,
      });
      return { status: "SUCCEEDED", receiptRef, provenanceRef, outputRef, servedModelIdentity, ledgerEntryId, failure: null };
    },
  };
}
