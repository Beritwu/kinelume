// N09-03-ipc-network-loopback-auth — I-5 security seam for the gateway.
export {
  assertAuthenticatedGatewayCall,
  assertSecureGatewayBinding,
  BIND_ALL_HOSTS,
  DEFAULT_GATEWAY_BINDING,
  GATEWAY_AUTH_TOKEN_ENV,
  GATEWAY_CORS_ENV,
  GATEWAY_HOST_ENV,
  GATEWAY_TRANSPORT_ENV,
  LOOPBACK_HOSTS,
  resolveGatewayBinding,
} from "./network-binding.js";
export type { GatewayBinding, GatewayTransport } from "./network-binding.js";
// N09-07-identity-enforcement-sessions — I-8 identity enforcement seam.
export {
  RESERVED_IDENTITY_KEYS,
  assertExplicitGatewayIdentity,
  assertExplicitIdentity,
  isReservedIdentity,
  normalizeIdentity,
} from "./identity-enforcement.js";
export type { IdentityField } from "./identity-enforcement.js";

// FP01-session-identity-tool-surface-procedure — ACR-FACTORY-FP01-001 §6.1
// pre-dispatch session binding admission (project existence + claimed-head
// equality, with `project-not-found`/`stale-revision` mapping).
export { assertSessionBinding } from "./session-binding.js";
export type { SessionHeadReader } from "./session-binding.js";

// N09-08-default-secure-switches-audit — I-14 default-secure switch inventory + audit.
export {
  SECURITY_SWITCH_DEFAULTS,
  UNSAFE_SWITCH_NAME_PATTERNS,
  auditSecuritySwitchDefaults,
  scanUnsafeSwitchNaming,
} from "./default-secure-switches.js";
export type {
  DefaultSwitchAuditResult,
  SecuritySwitchDefault,
} from "./default-secure-switches.js";
