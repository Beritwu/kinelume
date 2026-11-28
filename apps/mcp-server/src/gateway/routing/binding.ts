// N08-03-ups-state-model — the S/P boundary: P writes go strictly via N08-02.
//
// Authority: N08-03 §6.4 — "S 层处理器只能通过 N08-02 转译层调用 Core Command
// 产生新修订后才更新投影；P 层写入严格限定经由 N08-02 转发".
//
// This is the only server-side binding that turns a UI P-layer action's explicit
// tool invocation into a Project write: it calls the N08-02 `callTool` entry point
// with the session's `{projectId, headRevisionId}` SessionContext. It computes no
// Project field and holds no Project truth; the gateway stays a translator and
// Core remains the single writer (AI-02 / R-P1).
import type { AgentFacade, SessionContext } from "@motion/core/agent-facade";

import type { ToolCallOutcome } from "../errors.js";
import { callTool } from "../translate/index.js";

/** An explicit tool invocation a P-layer action commits (never invented here). */
export interface ToolInvocation {
  readonly tool: string;
  readonly input: unknown;
}

/** The P-layer write sink: one invocation -> one N08-02 tool call. */
export type ProjectSink = (invocation: ToolInvocation) => Promise<ToolCallOutcome>;

/**
 * Create the P-layer sink over the N08-02 gateway. `contextOf` supplies the
 * session's explicit `SessionContext` (ACR-002) each call so a stale session is
 * rejected by Core's CAS rather than silently overwriting a newer revision.
 */
export function createGatewayProjectSink(
  facade: AgentFacade,
  contextOf: () => SessionContext,
): ProjectSink {
  return (invocation) => callTool(facade, contextOf(), invocation.tool, invocation.input);
}
