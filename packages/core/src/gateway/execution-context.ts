// FP47-external-model-gateway-core — execution-context guard (I-7).
//
// ARCHITECTURE.md §3 I-7: the render process, Chrome and component code run
// without network and must hold no handle to the egress gateway. I-7 is made a
// runtime fact here, not a comment: the gateway refuses to exist unless the
// current execution context is the app-side Node host, and
// `callExternalModel` re-checks before every call (defence in depth). The
// companion structural guarantee — that no renderer/browser package may import
// this module — is enforced by the dependency-cruiser rule
// `rule-E-renderer-no-gateway`.
import type { GatewayExecutionContext } from "./contract.js";

/** Environment marker a render worker sets so the guard can recognise it. */
export const RENDER_PROCESS_ENV_MARKER = "MOTION_RENDER_PROCESS";

/** Alternative explicit marker for a non-app execution context. */
export const EXECUTION_CONTEXT_ENV_MARKER = "MOTION_EXECUTION_CONTEXT";

/**
 * Classifies the current execution context. `browser` covers Chrome / the
 * Remotion composition host / any component bundle; `render` covers a Node
 * render worker launched with the render marker; `app` is the sole context that
 * may hold the gateway.
 */
export function detectGatewayExecutionContext(
  env: Readonly<Record<string, string | undefined>> = process.env,
  globalScope: Record<string, unknown> = globalThis as unknown as Record<string, unknown>,
): GatewayExecutionContext {
  if (
    typeof globalScope["window"] !== "undefined" &&
    typeof globalScope["document"] !== "undefined"
  ) {
    return "browser";
  }
  if (
    env[RENDER_PROCESS_ENV_MARKER] === "1" ||
    env[EXECUTION_CONTEXT_ENV_MARKER] === "render"
  ) {
    return "render";
  }
  if (
    typeof process !== "undefined" &&
    typeof process.versions?.node === "string"
  ) {
    return "app";
  }
  return "unknown";
}

/** True only for the app-side host. */
export function isAppGatewayContext(context: GatewayExecutionContext): boolean {
  return context === "app";
}
