// N08-02-gateway-command-translation — unified gateway error envelope.
//
// The translation layer is a thin pass-through: it never reinterprets a
// downstream failure. Whatever the Core Agent Facade (CORE-AGENT-FACADE-01)
// throws must reach the MCP caller with its original `code` and message intact
// (node §6.7 / AC3). This module is the single place that shapes that envelope;
// it does not classify or rewrite the error semantics.
//
// Authorized/re-issued by docs/construction/architecture-changes/ACR-002.md
// (`APPROVED WITH REVISED RESOLUTION`): the old "forward to one of N02-06/N03/
// N05/N06" targets are replaced by a single `@motion/core/agent-facade` call.
import type { FacadeOperation } from "./translate/contract.js";

/**
 * A gateway-local failure (unknown tool, schema-invalid arguments, or a missing
 * session precondition). These are gateway responsibilities, not business rules:
 * the gateway only knows the frozen surface and the explicit session context.
 */
export class GatewayToolError extends Error {
  public readonly code: string;

  public constructor(code: string, message: string) {
    super(message);
    this.name = "GatewayToolError";
    this.code = code;
  }
}

/** A successful tool call: the raw facade result, unwrapped. */
export interface ToolCallSuccess {
  readonly isError: false;
  readonly tool: string;
  readonly operation: FacadeOperation;
  readonly result: unknown;
}

/** A failed tool call, carrying the original error `code` and message. */
export interface ToolCallFailure {
  readonly isError: true;
  readonly tool: string;
  readonly code: string;
  readonly message: string;
}

/** The MCP-facing result of one `callTool` invocation. */
export type ToolCallOutcome = ToolCallSuccess | ToolCallFailure;

/**
 * Read the machine code of an arbitrary thrown value. A `GatewayToolError` and
 * every facade error (`TargetRefError`, `UnsupportedFacadeInputError`,
 * `CapabilityRejectedError`, the N02-06 `ProjectCommandError`s, ...) expose a
 * string `code`, so it is preserved verbatim. Anything else becomes the generic
 * `unknown-error` rather than being swallowed.
 */
export function errorCode(error: unknown): string {
  if (error instanceof GatewayToolError) {
    return error.code;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof (error as { code: unknown }).code === "string"
  ) {
    return (error as { code: string }).code;
  }
  return "unknown-error";
}

/** The human-readable message of an arbitrary thrown value. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Build a failure envelope from any thrown value, preserving `code`/message. */
export function toToolCallFailure(tool: string, error: unknown): ToolCallFailure {
  return {
    isError: true,
    tool,
    code: errorCode(error),
    message: errorMessage(error),
  };
}
