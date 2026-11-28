// N08-04-mcp-app-ui-view — §10/§11 acceptance tests for the single UI View.
//
// Covers: AC1 single JSON-RPC connection shared by all five panels; AC2 complete
// CSP emitted with the document; AC3 XSS escaping of dynamic shot/error text;
// §10.4 external-reference blocking; AC4/AC5 MVP state attribution (only
// Render-export triggers a Core Command).
import { describe, expect, it } from "vitest";

import { classifyKind } from "../state/classify.js";
import {
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type JsonRpcTransport,
} from "./connection.js";
import { buildViewDocument, ViewDocumentError } from "./document.js";
import { PANEL_DESCRIPTORS, type ViewProjection } from "./panels.js";
import { createMvpView } from "./view.js";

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
  toolsCallCount(): number;
}

function createRecorder(): Recorder {
  const requests: JsonRpcRequest[] = [];
  const notifications: JsonRpcNotification[] = [];
  return {
    requests,
    notifications,
    toolsCallCount: () => requests.filter((request) => request.method === "tools/call").length,
    transport: {
      async request(request: JsonRpcRequest): Promise<JsonRpcResponse> {
        requests.push(request);
        return { jsonrpc: "2.0", id: request.id, result: { ok: true } };
      },
      notify(notification: JsonRpcNotification): void {
        notifications.push(notification);
      },
    },
  };
}

function createView(projection?: ViewProjection) {
  const recorder = createRecorder();
  const view = createMvpView({
    transport: recorder.transport,
    toolVocabulary: TOOL_VOCABULARY,
    nonce: "test-nonce",
    ...(projection === undefined ? {} : { projection }),
  });
  return { recorder, view };
}

describe("N08-04 §10.1 / AC1 single JSON-RPC connection and shared state tree", () => {
  it("all five panels reuse exactly one connection", async () => {
    const { recorder, view } = createView();
    expect(view.connectionCount).toBe(1);
    expect(view.nestedIframeCount).toBe(0);
    expect(view.panels.map((panel) => panel.id)).toEqual([
      "preview",
      "errors",
      "shot-list",
      "current-frame",
      "render-export",
    ]);

    // One interaction per panel: preview, errors, shot list, current frame, render.
    await view.dispatch({ kind: "play" });
    await view.dispatch({ kind: "show-errors" });
    await view.dispatch({ kind: "select-shot", shotId: "s1" });
    await view.dispatch({ kind: "seek", frame: 7 });
    await view.dispatch({
      kind: "render-export-trigger",
      invocation: { tool: "render", input: { targetRef: "shot:s1", mode: "export" } },
    });

    expect(view.connectionCount).toBe(1);
    expect(recorder.toolsCallCount()).toBe(1);
    expect(view.connection.stats().toolsCalled).toEqual(["render"]);
  });

  it("shares one state tree: a U-layer seek is visible in the current-frame panel", async () => {
    const { view } = createView();
    await view.dispatch({ kind: "seek", frame: 42 });
    expect(view.renderBody()).toContain('data-frame="42"');
    expect(view.stateTreeId).toBe("motion-app-view-state");
  });

  it("teardown discards the U container and the projection", async () => {
    const projection: ViewProjection = {
      shots: [],
      errors: [],
      preview: { sessionHandle: "sess-1", frame: 0 },
    };
    const { view } = createView(projection);
    await view.dispatch({ kind: "play" });
    expect(view.renderBody()).toContain("playing</dt><dd>true</dd>");
    view.teardown();
    expect(view.router.snapshot().uiDiscarded).toBe(true);
    expect(view.renderBody()).toContain("No preview session.");
    expect(view.projection().shots).toEqual([]);
  });
});

describe("N08-04 §10.2 / AC2 complete CSP with the document", () => {
  it("emits a non-wildcard connect-src and no unsafe script source, as meta and header", () => {
    const { view } = createView();
    const document = view.renderDocument();
    expect(document.cspHeader.name).toBe("Content-Security-Policy");
    expect(document.csp).toContain("connect-src 'self'");
    expect(document.csp).toContain("default-src 'none'");
    expect(document.csp).toContain("frame-ancestors");
    expect(document.csp).not.toContain("unsafe-inline");
    expect(document.csp).not.toContain("unsafe-eval");
    expect(document.html).toContain('http-equiv="Content-Security-Policy"');
    expect(document.html).toContain("connect-src");
    expect(document.runtimeCount).toBe(1);
    expect(document.nestedIframeCount).toBe(0);
  });

  it("rejects a panel fragment that would introduce a nested iframe", () => {
    expect(() => buildViewDocument({ nonce: "n", bodyHtml: "<iframe src='x'></iframe>" })).toThrow(
      ViewDocumentError,
    );
  });
});

describe("N08-04 §10.3 / AC3 XSS escaping", () => {
  it("escapes malicious shot labels and Verifier messages", () => {
    const projection: ViewProjection = {
      shots: [{ id: "s1", label: "<img src=x onerror=alert(1)>", order: 0, durationFrames: 30 }],
      errors: [{ checkId: "c1", message: "<script>alert(1)</script>" }],
    };
    const { view } = createView(projection);
    const body = view.renderBody();
    expect(body).not.toContain("<img src=x onerror");
    expect(body).not.toContain("<script>");
    expect(body).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });
});

describe("N08-04 §10.4 external network reference blocking", () => {
  it("never uses an external thumbnail URL as an element source", () => {
    const projection: ViewProjection = {
      shots: [
        {
          id: "s1",
          label: "Shot",
          order: 0,
          durationFrames: 30,
          thumbnailRef: "https://evil.example/x.png",
        },
      ],
      errors: [],
    };
    const { view } = createView(projection);
    const body = view.renderBody();
    expect(body).not.toContain("evil.example");
    expect(body).toContain("image unavailable");
    expect(body).toContain('data-blocked-reason="external-network-reference"');
  });
});

describe("N08-04 §10.5 / AC4+AC5 MVP state attribution", () => {
  it("only Render-export requires a Core Command", () => {
    expect(
      PANEL_DESCRIPTORS.filter((panel) => panel.needsCoreCommand).map((panel) => panel.id),
    ).toEqual(["render-export"]);
    expect(classifyKind("seek")).toBe("U");
    expect(classifyKind("select-shot")).toBe("U");
    expect(classifyKind("show-errors")).toBe("U");
    expect(classifyKind("render-export-trigger")).toBe("P");
  });

  it("AC4: preview play/pause/seek/loop/select produce zero Core Commands", async () => {
    const { recorder, view } = createView();
    await view.dispatch({ kind: "play" });
    await view.dispatch({ kind: "pause" });
    await view.dispatch({ kind: "seek", frame: 12 });
    await view.dispatch({ kind: "loop", value: 1 });
    await view.dispatch({ kind: "select-shot", shotId: "s1" });
    expect(recorder.toolsCallCount()).toBe(0);
    expect(view.connection.stats().requests).toBe(0);
  });

  it("AC5: the Render-export trigger produces exactly one translated call", async () => {
    const { recorder, view } = createView();
    await view.dispatch({
      kind: "render-export-trigger",
      invocation: { tool: "render", input: { targetRef: "shot:s1", mode: "export" } },
    });
    expect(recorder.toolsCallCount()).toBe(1);
    expect(view.connection.stats().toolsCalled).toEqual(["render"]);
  });
});
