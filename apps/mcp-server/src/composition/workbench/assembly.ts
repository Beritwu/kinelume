// FP18-mcp-app-workbench-ui — assemble the Workbench View into the production server.
//
// Authority: node §6 ("Assemble the MVP view into the production server") and
// ACR-FACTORY-FP18-001 §6. The Workbench View is bound to the runtime's ONE JSON-RPC
// entry (`JsonRpcDispatcher`): the View's single connection transport forwards every
// request to that dispatcher, so tool calls and the app-only operations share exactly
// one channel (`AI-03`). No second iframe, no second channel, no new tool.
import { createWorkbenchView, type WorkbenchView } from "@motion/mcp-app";

import type { JsonRpcDispatcher } from "../../server/jsonrpc.js";
import type { JsonRpcRequest, JsonRpcResponse, JsonRpcTransport } from "@motion/mcp-app";

/** The inputs the composition root supplies to assemble the Workbench. */
export interface WorkbenchAssemblyDeps {
  /** The ONE JSON-RPC entry the View shares (the same dispatcher the model uses). */
  readonly dispatcher: JsonRpcDispatcher;
  /** The frozen V1 tool names the View may call (the model-visible surface). */
  readonly toolVocabulary: readonly string[];
  /** The per-response nonce for the single runtime script and the CSP. */
  readonly nonce: string;
  /** The Host origin allowed to frame the View; defaults to `'self'`. */
  readonly hostOrigin?: string;
  readonly title?: string;
}

/** The assembled Workbench: its View and the one transport it shares with the server. */
export interface WorkbenchAssembly {
  readonly view: WorkbenchView;
  readonly transport: JsonRpcTransport;
}

/**
 * The single-channel transport: it forwards the View's requests (tool calls AND
 * app-only `ui/*` operations) to the runtime's one dispatcher. A `null` dispatch
 * (notification) becomes an empty result; every other response is returned verbatim so
 * the View sees the exact JSON-RPC error.
 */
export function createDispatcherTransport(dispatcher: JsonRpcDispatcher): JsonRpcTransport {
  return {
    async request(request: JsonRpcRequest): Promise<JsonRpcResponse> {
      const response = await dispatcher.dispatch({
        jsonrpc: "2.0",
        id: request.id,
        method: request.method,
        params: request.params,
      });
      if (response === null) {
        return { jsonrpc: "2.0", id: request.id, result: null };
      }
      return response as JsonRpcResponse;
    },
    notify(): void {
      // The single connection is request/response; the Host bridge forwards
      // notifications out-of-band. This adapter holds no state.
    },
  };
}

/** Assemble the Workbench View bound to the runtime's single JSON-RPC entry. */
export function assembleWorkbenchView(deps: WorkbenchAssemblyDeps): WorkbenchAssembly {
  const transport = createDispatcherTransport(deps.dispatcher);
  const view = createWorkbenchView({
    transport,
    toolVocabulary: deps.toolVocabulary,
    nonce: deps.nonce,
    ...(deps.hostOrigin !== undefined ? { hostOrigin: deps.hostOrigin } : {}),
    ...(deps.title !== undefined ? { title: deps.title } : {}),
  });
  return { view, transport };
}
