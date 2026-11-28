// FP47-external-model-gateway-core — public `@motion/core/gateway` entry.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-C-GATEWAY-001.md
// (APPROVED 2026-10-11). This is the app-side egress boundary; it is
// deliberately NOT re-exported from the `@motion/core` root surface, so a
// renderer/browser package that imports `@motion/core` never receives a gateway
// handle. The dependency-cruiser rule `rule-E-renderer-no-gateway` additionally
// forbids any renderer/browser package from importing this subpath (I-7).
export { createExternalModelGateway } from "./gateway.js";
export {
  PROVIDER_CLASS_LIMITS,
  PROVIDER_CLASSES,
} from "./contract.js";
export type {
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
  ProviderAuthConfig,
  ProviderClass,
  ProviderClassLimit,
  ProviderModelRegistration,
  ProviderRegistration,
  ProviderRegistryInput,
  RegisteredProvider,
  ServedIdentityProbe,
  ServedIdentitySource,
} from "./contract.js";
export {
  GatewayConfigError,
  GatewayError,
  GatewayUnavailableError,
  type GatewayErrorCode,
} from "./errors.js";
export {
  EXECUTION_CONTEXT_ENV_MARKER,
  RENDER_PROCESS_ENV_MARKER,
  detectGatewayExecutionContext,
  isAppGatewayContext,
} from "./execution-context.js";
export { createProviderRegistry } from "./provider-registry.js";
export type { ProviderRegistry } from "./provider-registry.js";
export { REDACTED, createRedactor, redactSecrets } from "./redaction.js";
export type { Redactor } from "./redaction.js";
export { createGatewayRecordStore } from "./receipt-store.js";
export type { GatewayRecordStore } from "./receipt-store.js";
export { createNodeHttpTransport } from "./transport.js";
export type {
  GatewayTransport,
  GatewayTransportRequest,
  GatewayTransportResponse,
} from "./transport.js";
