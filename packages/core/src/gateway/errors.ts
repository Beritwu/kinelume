// FP47-external-model-gateway-core — typed error taxonomy.
//
// Every refusal is fail-closed and carries a stable `code`, so callers and tests
// distinguish "host not allowlisted" from "budget exhausted" from "response too
// large" without parsing text (node §6/§10). A message is always routed through
// the call's redactor before it is attached to a failure (I-14a: no credential
// value in any error text).
import type { GatewayFailure } from "./contract.js";

/**
 * Stable failure codes produced by the gateway itself. FP31 refusal codes
 * (`insufficient_budget`, `approval_required`, `estimate_missing`, ...) pass
 * through unchanged, so `GatewayError#code` is a plain string.
 */
export type GatewayErrorCode =
  | "gateway_unavailable_in_render_context"
  | "gateway_config_invalid"
  | "unknown_provider"
  | "unknown_model"
  | "provider_disabled"
  | "egress_host_not_allowed"
  | "paid_call_not_approved"
  | "payload_missing"
  | "request_too_large"
  | "response_too_large"
  | "provider_identity_mismatch"
  | "transport_timeout"
  | "transport_network"
  | "transport_redirect"
  | "provider_error"
  | "internal_error";

/** Base class for a gateway refusal. */
export class GatewayError extends Error {
  public readonly code: string;
  public readonly detail: Readonly<Record<string, unknown>>;

  public constructor(
    code: string,
    message: string,
    detail: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "GatewayError";
    this.code = code;
    this.detail = detail;
  }

  /** The structured, already-redacted failure returned to the caller. */
  public toFailure(): GatewayFailure {
    return { code: this.code, message: this.message, detail: this.detail };
  }
}

/** Raised at construction/call when the process is not the app-side host (I-7). */
export class GatewayUnavailableError extends GatewayError {
  public constructor(context: string) {
    super(
      "gateway_unavailable_in_render_context",
      `the external model gateway is unavailable in the ${JSON.stringify(context)} execution ` +
        `context; only the app-side host may hold a gateway handle (I-7).`,
      { context },
    );
    this.name = "GatewayUnavailableError";
  }
}

/** Raised when a provider registration or the registry input is malformed. */
export class GatewayConfigError extends GatewayError {
  public constructor(message: string) {
    super("gateway_config_invalid", message);
    this.name = "GatewayConfigError";
  }
}

/** True when `error` is an object exposing a string `code` and a string `message`. */
export function hasStringCode(error: unknown): error is { code: string; message: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string" &&
    typeof (error as { message?: unknown }).message === "string"
  );
}
