// N08-04-mcp-app-ui-view — the single JSON-RPC connection of the UI View.
//
// Authority: docs/construction/ARCHITECTURE.md §2.1 `AI-03` (MCP App 单一 UI
// View: 单一 iframe / 单一 JSON-RPC) and
// docs/research/motion-mcp-arch-review/16-ui-project-state-boundary.md §4.2
// ("UI 资源是单一 iframe、单一 JS 运行时、单一到 Host 的 JSON-RPC 连接；多面板
// 共享同一 React 状态；不能把面板做成独立嵌套 App").
//
// A {@link ConnectionScope} opens the View's ONE connection and refuses a second
// open, so no panel can spin up an independent JSON-RPC channel. All panel
// interactions (the U/S/P router's `applyProject` sink, `ui/message`,
// `ui/request-display-mode`) reuse this single connection. Tool calls are checked
// against the injected frozen vocabulary and the renderer-neutral/free-payload
// guards before they leave the View.

import { assertToolAllowed, createToolVocabulary, ToolVocabularyError } from "./tools.js";

/** A JSON-RPC 2.0 request. */
export interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly method: string;
  readonly params: unknown;
}

/** A JSON-RPC 2.0 notification (no `id`). */
export interface JsonRpcNotification {
  readonly jsonrpc: "2.0";
  readonly method: string;
  readonly params: unknown;
}

/** A JSON-RPC 2.0 error payload. */
export interface JsonRpcErrorPayload {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

/** A JSON-RPC 2.0 response. */
export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly result?: unknown;
  readonly error?: JsonRpcErrorPayload;
}

/**
 * The injected transport. In production this is the Host postMessage bridge
 * (SEP-1865 sandbox proxy); in tests it is a recorder.
 */
export interface JsonRpcTransport {
  request(request: JsonRpcRequest): Promise<JsonRpcResponse>;
  notify(notification: JsonRpcNotification): void;
}

/** Counters proving the View used exactly one channel. */
export interface JsonRpcConnectionStats {
  readonly requests: number;
  readonly notifications: number;
  readonly toolsCalled: readonly string[];
}

/** The View's single JSON-RPC connection. */
export interface JsonRpcConnection {
  readonly id: string;
  callTool(toolName: string, input: unknown): Promise<unknown>;
  sendMessage(text: string): void;
  requestDisplayMode(mode: string): void;
  /**
   * FP18-mcp-app-workbench-ui: one app-only (view-to-server) operation over the
   * SAME single connection (`AI-03`). The frozen tool surface is untouched: this
   * issues a non-`tools/call` JSON-RPC method (`ui/*`) whose handler is an app-only
   * Core operation, never a model-visible tool. A second channel is impossible: it
   * reuses the one connection created by the scope.
   */
  uiRequest(method: string, params: unknown): Promise<unknown>;
  stats(): JsonRpcConnectionStats;
}

/** Raised when a second connection is opened for one View. */
export class SingleConnectionError extends Error {
  readonly code = "second-connection";

  constructor(message: string) {
    super(message);
    this.name = "SingleConnectionError";
  }
}

/** Raised when the Host returns a JSON-RPC error for a `tools/call`. */
export class JsonRpcCallError extends Error {
  readonly code = "jsonrpc-error";
  readonly rpcCode: number;
  /** The JSON-RPC error `data` (e.g. the app-only structured `code`), when present. */
  readonly data?: unknown;

  constructor(rpcCode: number, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcCallError";
    this.rpcCode = rpcCode;
    if (data !== undefined) {
      this.data = data;
    }
  }

  /** The app-only structured operation code carried in `data.code`, when present. */
  operationCode(): string | undefined {
    const value = (this.data as { code?: unknown } | undefined)?.code;
    return typeof value === "string" ? value : undefined;
  }
}

/** Inputs for {@link createConnectionScope}. */
export interface ConnectionScopeOptions {
  /** The frozen tool names the View may call (from the composition root). */
  readonly allowedTools: readonly string[];
}

/** A one-shot connection factory: `open()` succeeds exactly once. */
export interface ConnectionScope {
  open(): JsonRpcConnection;
  connection(): JsonRpcConnection;
  readonly count: number;
}

let connectionSequence = 0;

function createConnection(
  transport: JsonRpcTransport,
  vocabulary: ReadonlySet<string>,
): JsonRpcConnection {
  connectionSequence += 1;
  const id = `motion-app-view-connection-${connectionSequence}`;
  let nextRequestId = 1;
  let requests = 0;
  let notifications = 0;
  const toolsCalled: string[] = [];

  return {
    id,

    async callTool(toolName: string, input: unknown): Promise<unknown> {
      assertToolAllowed(toolName, vocabulary);
      const request: JsonRpcRequest = {
        jsonrpc: "2.0",
        id: nextRequestId,
        method: "tools/call",
        params: { name: toolName, arguments: input ?? {} },
      };
      nextRequestId += 1;
      requests += 1;
      toolsCalled.push(toolName);

      const response = await transport.request(request);
      if (response.error !== undefined) {
        throw new JsonRpcCallError(response.error.code, response.error.message);
      }
      return response.result;
    },

    sendMessage(text: string): void {
      notifications += 1;
      transport.notify({
        jsonrpc: "2.0",
        method: "ui/message",
        params: { role: "user", content: [{ type: "text", text }] },
      });
    },

    requestDisplayMode(mode: string): void {
      notifications += 1;
      transport.notify({
        jsonrpc: "2.0",
        method: "ui/request-display-mode",
        params: { mode },
      });
    },

    async uiRequest(method: string, params: unknown): Promise<unknown> {
      if (typeof method !== "string" || method.length === 0) {
        throw new ToolVocabularyError(
          "invalid-ui-method",
          "an app-only operation method must be a non-empty string",
        );
      }
      if (method === "tools/call" || method === "tools/list") {
        // The app-only path must never masquerade as the frozen tool surface.
        throw new ToolVocabularyError(
          "reserved-ui-method",
          `app-only operations must not use the reserved MCP method ${JSON.stringify(method)}`,
        );
      }
      const request: JsonRpcRequest = {
        jsonrpc: "2.0",
        id: nextRequestId,
        method,
        params: params ?? {},
      };
      nextRequestId += 1;
      requests += 1;

      const response = await transport.request(request);
      if (response.error !== undefined) {
        throw new JsonRpcCallError(response.error.code, response.error.message, response.error.data);
      }
      return response.result;
    },

    stats(): JsonRpcConnectionStats {
      return { requests, notifications, toolsCalled: [...toolsCalled] };
    },
  };
}

/**
 * Create a connection scope that permits exactly one open connection for the
 * lifetime of a View. A second `open()` throws {@link SingleConnectionError}.
 */
export function createConnectionScope(
  transport: JsonRpcTransport,
  options: ConnectionScopeOptions,
): ConnectionScope {
  const vocabulary = createToolVocabulary(options.allowedTools);
  let connection: JsonRpcConnection | null = null;

  return {
    open(): JsonRpcConnection {
      if (connection !== null) {
        throw new SingleConnectionError(
          "the MCP App View already has a JSON-RPC connection; panels must share it (AI-03)",
        );
      }
      connection = createConnection(transport, vocabulary);
      return connection;
    },

    connection(): JsonRpcConnection {
      if (connection === null) {
        throw new SingleConnectionError("the MCP App View has not opened its JSON-RPC connection");
      }
      return connection;
    },

    get count(): number {
      return connection === null ? 0 : 1;
    },
  };
}
