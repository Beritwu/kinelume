// N08-02-gateway-command-translation — the invoke boundary.
//
// `callTool` is the single execution entry point: it validates the raw tool input
// against the frozen N08-01-FIX-01 schema, translates it (pure), calls exactly one
// Core Agent Facade operation, and returns a uniform outcome envelope. It never
// touches Project state, never parses `targetRef`, never selects a renderer and
// never swallows a downstream error.
import type { AgentFacade, SessionContext } from "@motion/core/agent-facade";

import { validateSchema } from "../../tools/schema-validator.js";
import { getTool } from "../../tools/registry.js";
import { assertSessionBinding } from "../../security/session-binding.js";
import { GatewayToolError, toToolCallFailure, type ToolCallOutcome } from "../errors.js";
import type { FacadeInvocation, TranslationContext } from "./contract.js";
import { translateTool } from "./translators.js";

/** The ACR-002 `SessionContext` handed to the facade (no U-layer extras). */
function coreSession(ctx: TranslationContext): SessionContext {
  return {
    projectId: ctx.projectId,
    headRevisionId: ctx.headRevisionId,
    ...(ctx.applicationToken !== undefined ? { applicationToken: ctx.applicationToken } : {}),
  };
}

function assertNever(value: never): never {
  throw new Error(`unreachable facade operation: ${JSON.stringify(value)}`);
}

/**
 * Call exactly one facade operation for a translated invocation. This is the only
 * place the gateway touches Core: `(SessionContext, tool-shaped input)`, nothing
 * else. Adapters/export/probe seams live inside the facade and never reach here.
 */
async function invokeFacade(
  facade: AgentFacade,
  ctx: TranslationContext,
  invocation: FacadeInvocation,
): Promise<unknown> {
  const session = coreSession(ctx);
  switch (invocation.operation) {
    case "createShot":
      return facade.createShot(session, invocation.input);
    case "updateShot":
      return facade.updateShot(session, invocation.input);
    case "listShots":
      return facade.listShots(session, invocation.input);
    case "setTime":
      return facade.setTime(session, invocation.input);
    case "cameraMove":
      return facade.cameraMove(session, invocation.input);
    case "transition":
      return facade.transition(session, invocation.input);
    case "findRecipe":
      return facade.findRecipe(session, invocation.input);
    case "validateTarget":
      return facade.validateTarget(session, invocation.input);
    case "renderTarget":
      return facade.renderTarget(session, invocation.input);
    default:
      return assertNever(invocation);
  }
}

/**
 * Execute one frozen tool against the Core Agent Facade.
 *
 * 0. Session admission (ACR-FACTORY-FP01-001 §6.1; I-5/I-8): the call must
 *    carry an explicit, non-shared identity and a project that exists with a
 *    head, and a claimed `headRevisionId` must equal the stored head. Exactly
 *    one code per condition — blank `unauthenticated`, reserved
 *    `anonymous-identity`, missing project `project-not-found` (gateway-local),
 *    head mismatch `stale-revision` (the existing Core code) — checked before
 *    any dispatch, fail-closed, with no state change. This is uniform for
 *    reads and writes, including `find_recipe`; a stale session is never
 *    reinterpreted as a historical read.
 * 1. An unknown tool name (including every ACR-002-withheld/deleted one) fails
 *    with `unknown-tool` — there is no wildcard pass-through.
 * 2. The input is validated with the frozen schema; a violation fails with
 *    `invalid-arguments` and the exact JSON-path issues.
 * 3. A downstream facade error is returned with its original `code` and message
 *    (no silent downgrade).
 */
export async function callTool(
  facade: AgentFacade,
  ctx: TranslationContext,
  toolName: string,
  rawInput: unknown,
): Promise<ToolCallOutcome> {
  try {
    // S4 (A06/A07): a token-bearing update_shot must reach Core so a retried
    // logical application can return its original result before the ordinary
    // stale-head gate. Every other tool keeps the strict admission.
    assertSessionBinding(facade, ctx, {
      allowStaleHead: toolName === "update_shot" && ctx.applicationToken !== undefined,
    });
  } catch (error) {
    return toToolCallFailure(toolName, error);
  }

  const tool = getTool(toolName);
  if (tool === undefined) {
    return toToolCallFailure(
      toolName,
      new GatewayToolError(
        "unknown-tool",
        `no frozen tool named ${JSON.stringify(toolName)}; the frozen surface is the 9 V1 tools`,
      ),
    );
  }

  const validation = validateSchema(tool.inputSchema, rawInput ?? {});
  if (!validation.valid) {
    const detail = validation.errors
      .map((issue) => `${issue.path === "" ? "/" : issue.path}: ${issue.message}`)
      .join("; ");
    return toToolCallFailure(
      toolName,
      new GatewayToolError("invalid-arguments", `invalid arguments for ${toolName}: ${detail}`),
    );
  }

  try {
    const invocation = translateTool(toolName, rawInput, ctx);
    const result = await invokeFacade(facade, ctx, invocation);
    return { isError: false, tool: toolName, operation: invocation.operation, result };
  } catch (error) {
    return toToolCallFailure(toolName, error);
  }
}
