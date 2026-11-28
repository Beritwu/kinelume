// FP18-mcp-app-workbench-ui — Workbench View unit tests.
//
// Covers node §10/§11: the projection is truth-free and read-only; the refresh
// protocol always re-reads (no drift); a view-supplied truth field is rejected; an
// embedded external network reference is surfaced; the document keeps the single
// runtime + complete CSP (I-6/AI-03).
import { describe, expect, it } from "vitest";

import type { JsonRpcNotification, JsonRpcRequest, JsonRpcResponse, JsonRpcTransport } from "../view/connection.js";
import {
  WORKBENCH_OPERATION_METHODS,
  WorkbenchOperationError,
  parseGetProjectionRequest,
  parseSwitchRevisionRequest,
  parseAdjustParameterRequest,
} from "./operations.js";
import { assertWorkbenchProjection, projectionHasExternalReference, type WorkbenchProjection } from "./projection.js";
import { createProjectionRefresher } from "./refresh.js";
import { createWorkbenchView } from "./workbench.js";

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

function projection(overrides: Partial<WorkbenchProjection> = {}): WorkbenchProjection {
  return {
    revision: "rev-1",
    status: {
      projectId: "mcp-workspace",
      headRevisionId: "rev-1",
      revisionCount: 2,
      shotCount: 1,
      toolCount: 9,
      adapterCount: 1,
      previewAvailable: true,
    },
    shots: [
      { id: "mcp-workspace:shot-1", label: "shot-1", order: 0, startFrame: 0, durationFrames: 8, rendererId: "remotion", capabilityCount: 1 },
    ],
    evidence: [
      { ref: "sha256:abc", kind: "still", referenceEligible: true, revisionId: "rev-1", shotId: "mcp-workspace:shot-1", frameIndex: 0, createdAt: "2026-10-16T00:00:00.000Z" },
    ],
    findings: [
      { id: "P11", layerTag: "perceptual", measurement: "vlm", gate: "advisory", confidence: "check", evidenceRef: "advisory note" },
    ],
    ...overrides,
  };
}

interface RecordingTransport {
  readonly transport: JsonRpcTransport;
  readonly requests: JsonRpcRequest[];
  readonly notifications: JsonRpcNotification[];
}

function recordingTransport(handler: (request: JsonRpcRequest) => unknown): RecordingTransport {
  const requests: JsonRpcRequest[] = [];
  const notifications: JsonRpcNotification[] = [];
  return {
    requests,
    notifications,
    transport: {
      async request(request: JsonRpcRequest): Promise<JsonRpcResponse> {
        requests.push(request);
        const result = handler(request);
        if (result instanceof Error) {
          return { jsonrpc: "2.0", id: request.id, error: { code: -32010, message: result.message, data: { code: (result as { code?: string }).code } } };
        }
        return { jsonrpc: "2.0", id: request.id, result };
      },
      notify(notification: JsonRpcNotification): void {
        notifications.push(notification);
      },
    },
  };
}

describe("FP18 Workbench View — single runtime and complete CSP (AI-03/I-6)", () => {
  it("uses the one View connection, embeds no nested app, and emits a complete CSP", () => {
    const recorder = recordingTransport(() => ({ ok: true }));
    const view = createWorkbenchView({
      transport: recorder.transport,
      toolVocabulary: TOOL_VOCABULARY,
      nonce: "fp18-nonce",
      projection: projection(),
    });
    expect(view.connectionCount).toBe(1);
    expect(view.nestedIframeCount).toBe(0);
    const document = view.renderDocument();
    expect(document.runtimeCount).toBe(1);
    expect(document.nestedIframeCount).toBe(0);
    expect(document.cspHeader.name).toBe("Content-Security-Policy");
    expect(document.csp).toContain("default-src 'none'");
    expect(document.csp).toContain("connect-src 'self'");
    expect(document.html).toContain('http-equiv="Content-Security-Policy"');
  });
});

describe("FP18 Workbench View — read-only projection rendering", () => {
  it("renders status/shots/evidence/findings and the preview hash from the snapshot", () => {
    const recorder = recordingTransport(() => ({ ok: true }));
    const view = createWorkbenchView({
      transport: recorder.transport,
      toolVocabulary: TOOL_VOCABULARY,
      nonce: "n",
      projection: projection({
        preview: {
          sessionId: "preview:1",
          revisionId: "rev-1",
          frameContentHash: `sha256:${"a".repeat(64)}`,
          frameCount: 8,
          referenceEligible: false,
        },
      }),
    });
    const body = view.renderBody();
    expect(body).toContain('data-workbench-panel="status"');
    expect(body).toContain('data-workbench-panel="shots"');
    expect(body).toContain('data-workbench-panel="evidence"');
    expect(body).toContain('data-workbench-panel="findings"');
    expect(body).toContain('data-frame-hash="sha256:' + "a".repeat(64) + '"');
    expect(body).toContain("mcp-workspace");
  });

  it("escapes untrusted finding text and never emits executable markup", () => {
    const recorder = recordingTransport(() => ({ ok: true }));
    const view = createWorkbenchView({
      transport: recorder.transport,
      toolVocabulary: TOOL_VOCABULARY,
      nonce: "n",
      projection: projection({
        findings: [
          { id: "P11", layerTag: "perceptual", measurement: "vlm", gate: "advisory", confidence: "check", evidenceRef: "<script>alert(1)</script>" },
        ],
      }),
    });
    const body = view.renderBody();
    expect(body).not.toContain("<script>alert(1)</script>");
    expect(body).toContain("&lt;script&gt;");
  });
});

describe("FP18 Workbench View — the refresh protocol re-reads Core", () => {
  it("issues one ui/get-projection per refresh and replaces the snapshot", async () => {
    let counter = 0;
    const recorder = recordingTransport(() => {
      counter += 1;
      return projection({ revision: `rev-${counter}` });
    });
    const view = createWorkbenchView({
      transport: recorder.transport,
      toolVocabulary: TOOL_VOCABULARY,
      nonce: "n",
    });
    const first = await view.refresh("mcp-workspace");
    const second = await view.refresh("mcp-workspace");
    expect(first.revision).toBe("rev-1");
    expect(second.revision).toBe("rev-2");
    expect(view.projection()?.revision).toBe("rev-2");
    expect(recorder.requests.map((request) => request.method)).toEqual([
      WORKBENCH_OPERATION_METHODS.getProjection,
      WORKBENCH_OPERATION_METHODS.getProjection,
    ]);
  });

  it("teardown drops the snapshot (nothing authoritative survives)", async () => {
    const recorder = recordingTransport(() => projection());
    const view = createWorkbenchView({ transport: recorder.transport, toolVocabulary: TOOL_VOCABULARY, nonce: "n" });
    await view.refresh("mcp-workspace");
    view.teardown();
    expect(view.projection()).toBeUndefined();
    expect(view.renderBody()).toContain("Workbench projection not loaded.");
  });
});

describe("FP18 Workbench — view-supplied truth is rejected (AI-02)", () => {
  it("rejects a request carrying a field the View does not own", () => {
    expect(() => parseGetProjectionRequest({ projectId: "mcp-workspace", head: "forged" })).toThrow(
      WorkbenchOperationError,
    );
    expect(() => parseSwitchRevisionRequest({ projectId: "p", revision: "r", expectedHead: "h", status: {} })).toThrow(
      /view-supplied truth|View supplied/i,
    );
    expect(() => parseAdjustParameterRequest({ projectId: "p", shotId: "s", capabilityParam: "direction", value: "push", expectedHead: "h", head: "x" })).toThrow(
      WorkbenchOperationError,
    );
  });

  it("rejects a projection carrying a non-projection authoritative field", () => {
    expect(() => assertWorkbenchProjection({ ...projection(), projectState: {} })).toThrow(
      /non-projection field/i,
    );
  });

  it("surfaces a projection embedding an external network reference (I-6)", () => {
    const bad = projection({
      evidence: [
        { ref: "https://evil.example/x.png", kind: "still", referenceEligible: true, revisionId: "rev-1", shotId: null, frameIndex: 0, createdAt: "2026-10-16T00:00:00.000Z" },
      ],
    });
    expect(projectionHasExternalReference(bad)).toBe(true);
  });
});

describe("FP18 Workbench — a projection refusal is surfaced, not silently trusted", () => {
  it("refresh rejects a value that is not a truth-free projection", async () => {
    const refresher = createProjectionRefresher({
      async request() {
        return { revision: "r", status: {}, shots: [], evidence: [], findings: [], rogue: 1 };
      },
    });
    await expect(refresher.refresh("mcp-workspace")).rejects.toThrow(WorkbenchOperationError);
  });
});
