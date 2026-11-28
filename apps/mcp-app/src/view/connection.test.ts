// N08-04-mcp-app-ui-view — §10.1 single-connection + tool-guard tests.
//
// Asserts a View can open exactly one JSON-RPC connection and that every
// `tools/call` is checked against the frozen vocabulary plus the
// renderer-neutral / no-free-payload guards.
import { describe, expect, it } from "vitest";

import {
  createConnectionScope,
  JsonRpcCallError,
  SingleConnectionError,
  type JsonRpcRequest,
  type JsonRpcNotification,
  type JsonRpcResponse,
  type JsonRpcTransport,
} from "./connection.js";
import { ToolVocabularyError } from "./tools.js";

const TOOL_VOCABULARY = [
  "create_shot",
  "update_shot",
  "list_shots",
  "set_time",
  "camera_move",
  "transition",
  "find_recipe",
  "validate",
  "render",
] as const;

interface Recorder {
  readonly transport: JsonRpcTransport;
  readonly requests: JsonRpcRequest[];
  readonly notifications: JsonRpcNotification[];
  failNext: boolean;
}

function createRecorder(): Recorder {
  const requests: JsonRpcRequest[] = [];
  const notifications: JsonRpcNotification[] = [];
  const recorder: Recorder = {
    requests,
    notifications,
    failNext: false,
    transport: {
      async request(request: JsonRpcRequest): Promise<JsonRpcResponse> {
        requests.push(request);
        if (recorder.failNext) {
          return { jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "boom" } };
        }
        return { jsonrpc: "2.0", id: request.id, result: { ok: true } };
      },
      notify(notification: JsonRpcNotification): void {
        notifications.push(notification);
      },
    },
  };
  return recorder;
}

describe("N08-04 §10.1 single JSON-RPC connection", () => {
  it("opens exactly once; a second open fails closed", () => {
    const scope = createConnectionScope(createRecorder().transport, {
      allowedTools: TOOL_VOCABULARY,
    });
    expect(scope.count).toBe(0);
    const connection = scope.open();
    expect(scope.count).toBe(1);
    expect(scope.connection()).toBe(connection);
    expect(() => scope.open()).toThrow(SingleConnectionError);
  });

  it("routes every tools/call through the one connection and records it", async () => {
    const recorder = createRecorder();
    const scope = createConnectionScope(recorder.transport, {
      allowedTools: TOOL_VOCABULARY,
    });
    const connection = scope.open();

    await connection.callTool("render", { targetRef: "shot:s1", mode: "export" });
    await connection.callTool("set_time", { shotId: "s1", frame: 3 });

    expect(recorder.requests).toHaveLength(2);
    expect(recorder.requests[0]?.method).toBe("tools/call");
    expect(recorder.requests[0]?.params).toEqual({
      name: "render",
      arguments: { targetRef: "shot:s1", mode: "export" },
    });
    expect(connection.stats()).toMatchObject({
      requests: 2,
      notifications: 0,
      toolsCalled: ["render", "set_time"],
    });
  });

  it("fails closed on an out-of-vocabulary, renderer-named or free-payload tool", async () => {
    const connection = createConnectionScope(createRecorder().transport, {
      allowedTools: TOOL_VOCABULARY,
    }).open();

    await expect(connection.callTool("apply_effect", {})).rejects.toBeInstanceOf(
      ToolVocabularyError,
    );
    await expect(connection.callTool("remotion_render", {})).rejects.toBeInstanceOf(
      ToolVocabularyError,
    );
    await expect(connection.callTool("motion.execute", {})).rejects.toBeInstanceOf(
      ToolVocabularyError,
    );
  });

  it("surfaces a JSON-RPC error response as JsonRpcCallError", async () => {
    const recorder = createRecorder();
    recorder.failNext = true;
    const connection = createConnectionScope(recorder.transport, {
      allowedTools: TOOL_VOCABULARY,
    }).open();
    await expect(connection.callTool("render", {})).rejects.toBeInstanceOf(JsonRpcCallError);
  });

  it("sends ui/message and ui/request-display-mode as notifications on the same channel", () => {
    const recorder = createRecorder();
    const connection = createConnectionScope(recorder.transport, {
      allowedTools: TOOL_VOCABULARY,
    }).open();

    connection.sendMessage("please fix contrast");
    connection.requestDisplayMode("pip");

    expect(recorder.notifications.map((notification) => notification.method)).toEqual([
      "ui/message",
      "ui/request-display-mode",
    ]);
    expect(connection.stats().notifications).toBe(2);
    expect(connection.stats().requests).toBe(0);
  });
});
