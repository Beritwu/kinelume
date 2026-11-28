// FP18-mcp-app-workbench-ui — the app-only routing unit test (default suite).
//
// Authority: ACR-FACTORY-FP18-001 §6 item 4 (the operations are expressed over the
// EXISTING single JSON-RPC channel; this ACR authorizes NO new model-visible tool).
//
// This proves, without any heavy seam: (a) `tools/list` is exactly the frozen nine and
// contains no `ui/*` method; (b) an app-only method is answered over the same channel;
// (c) an app-only refusal carries its structured `code`; (d) an unknown method is still
// `-32601`. No Project store, no browser, no render.
import type { AgentFacade } from "@motion/core/agent-facade";
import { describe, expect, it } from "vitest";

import {
  APP_ONLY_ERROR_CODE,
  JsonRpcDispatcher,
  JSON_RPC_ERROR_CODES,
  type AppOnlyOperationRouter,
  type JsonRpcResponse,
} from "./jsonrpc.js";

const stubFacade = {} as unknown as AgentFacade;

function makeDispatcher(appOnly?: AppOnlyOperationRouter): JsonRpcDispatcher {
  return new JsonRpcDispatcher({
    facade: stubFacade,
    contextForCall: () => ({ projectId: "mcp-workspace", headRevisionId: "" }),
    serverInfo: { name: "@motion/mcp-server", version: "0.0.0" },
    ...(appOnly !== undefined ? { appOnly } : {}),
  });
}

describe("FP18 — app-only operations share the one channel; the tool surface is unchanged", () => {
  it("tools/list is the frozen nine and contains no ui/ method", async () => {
    const dispatcher = makeDispatcher();
    const response = (await dispatcher.dispatch({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    })) as JsonRpcResponse;
    const tools = (response.result as { tools: readonly { name: string }[] }).tools;
    expect(tools).toHaveLength(9);
    expect(tools.some((tool) => tool.name.includes("/"))).toBe(false);
    expect(tools.map((tool) => tool.name)).not.toContain("ui/get-projection");
  });

  it("routes an app-only ui/* method to the router over the same channel", async () => {
    const handled: string[] = [];
    const appOnly: AppOnlyOperationRouter = {
      handles: (method) => method.startsWith("ui/"),
      async handle(method, params) {
        handled.push(method);
        return { projectId: (params as { projectId: string }).projectId, revision: "rev-1" };
      },
    };
    const dispatcher = makeDispatcher(appOnly);
    const response = (await dispatcher.dispatch({
      jsonrpc: "2.0",
      id: 2,
      method: "ui/get-projection",
      params: { projectId: "mcp-workspace" },
    })) as JsonRpcResponse;
    expect(response.error).toBeUndefined();
    expect((response.result as { revision: string }).revision).toBe("rev-1");
    expect(handled).toEqual(["ui/get-projection"]);
  });

  it("returns a structured code on an app-only refusal", async () => {
    const error = Object.assign(new Error("stale head"), { code: "stale-revision" });
    const appOnly: AppOnlyOperationRouter = {
      handles: (method) => method.startsWith("ui/"),
      async handle() {
        throw error;
      },
    };
    const dispatcher = makeDispatcher(appOnly);
    const response = (await dispatcher.dispatch({
      jsonrpc: "2.0",
      id: 3,
      method: "ui/switch-revision",
      params: {},
    })) as JsonRpcResponse;
    expect(response.error?.code).toBe(APP_ONLY_ERROR_CODE);
    expect((response.error?.data as { code: string }).code).toBe("stale-revision");
  });

  it("an unknown method without a router is still -32601", async () => {
    const dispatcher = makeDispatcher();
    const response = (await dispatcher.dispatch({
      jsonrpc: "2.0",
      id: 4,
      method: "ui/get-projection",
      params: {},
    })) as JsonRpcResponse;
    expect(response.error?.code).toBe(JSON_RPC_ERROR_CODES.methodNotFound);
  });
});
