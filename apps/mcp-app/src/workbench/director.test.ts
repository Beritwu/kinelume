import { describe, expect, it } from "vitest";

import {
  DIRECTOR_OPERATION_METHODS,
  MCP_APP_HTML_MIME_TYPE,
  MCP_UI_EXTENSION_ID,
  SCENE_STUDIO_OPERATION_METHODS,
  WORKBENCH_APP_TOOL_NAMES,
  WORKBENCH_OPERATION_METHODS,
  WORKBENCH_RESOURCE_URI,
  WorkbenchOperationError,
  appToolNameToWorkbenchMethod,
  buildDirectorResourceDocument,
  parseAdjustParameterRequest,
  parseApplyStylePackRequest,
  parseListStylePacksRequest,
  parsePreviewShotRequest,
  parseSceneEditRequest,
  parseSceneFrameRequest,
  parseSceneGetRequest,
  parseSceneRedoRequest,
  parseSceneUndoRequest,
  parseValidateShotRequest,
  type WorkbenchProjection,
} from "./index.js";

function directorProjection(overrides: Partial<WorkbenchProjection> = {}): WorkbenchProjection {
  return {
    revision: "rev-2",
    status: {
      projectId: "mcp-workspace",
      headRevisionId: "rev-2",
      revisionCount: 2,
      shotCount: 2,
      toolCount: 9,
      adapterCount: 1,
      previewAvailable: true,
    },
    shots: [
      {
        id: "mcp-workspace:shot-1",
        label: "Hero Shot",
        order: 0,
        startFrame: 0,
        durationFrames: 60,
        rendererId: "remotion",
        capabilityCount: 2,
        stylePackId: "sp-02-data-explainer",
        stylePackStatus: "available",
        capabilities: [
          {
            capabilityId: "content.chart",
            version: "1",
            params: { chartType: "bar", background: "#0f172a" },
          },
        ],
      },
      {
        id: "mcp-workspace:shot-2",
        label: "Missing Pro Shot",
        order: 1,
        startFrame: 60,
        durationFrames: 45,
        rendererId: "remotion",
        capabilityCount: 1,
        stylePackId: "sp-99-uninstalled",
        stylePackStatus: "missing-pack",
      },
    ],
    evidence: [],
    findings: [
      {
        id: "D1",
        layerTag: "delivery-container",
        measurement: "kinocut",
        gate: "pass",
        confidence: "clean",
        evidenceRef: "sha256:" + "1".repeat(64),
      },
    ],
    stylePacks: [
      {
        id: "sp-02-data-explainer",
        version: "1.0.0",
        title: "Editorial Data Explainer",
        summary: "High-contrast data storytelling.",
        tier: "community",
        tags: ["data", "chart"],
        palette: {
          background: "#0f172a",
          surface: "#1e293b",
          primary: "#38bdf8",
          secondary: "#f59e0b",
          accent: "#10b981",
          text: "#f1f5f9",
        },
        recommendedCapabilities: ["content.chart", "camera.move"],
        controls: [
          {
            id: "chart-type",
            label: "Chart Geometry",
            kind: "select",
            capabilityId: "content.chart",
            paramName: "chartType",
            defaultValue: "bar",
            options: ["bar", "line", "pie"],
          },
        ],
        previewFrames: ["sha256:" + "2".repeat(64)],
      },
    ],
    revisionHistory: [
      { revisionId: "rev-2", parentRevisionId: "rev-1", createdAt: "2026-11-16T00:00:01Z" },
      { revisionId: "rev-1", parentRevisionId: null, createdAt: "2026-11-16T00:00:00Z" },
    ],
    ...overrides,
  };
}

describe("ACR-MCP-APP-A4 — Style & Shot Director single-runtime View", () => {
  it("renders F1..F6 panels inside a single runtime with strict nonce CSP and zero inline styles", () => {
    const doc = buildDirectorResourceDocument({
      nonce: "dir-nonce-001",
      projection: directorProjection(),
    });
    expect(WORKBENCH_RESOURCE_URI).toBe("ui://motion/workbench");
    expect(MCP_APP_HTML_MIME_TYPE).toBe("text/html;profile=mcp-app");
    expect(MCP_UI_EXTENSION_ID).toBe("io.modelcontextprotocol/ui");
    expect(doc.runtimeCount).toBe(1);
    expect(doc.nestedIframeCount).toBe(0);
    expect(doc.csp).toContain("default-src 'none'");
    expect(doc.csp).toContain("script-src 'self' 'nonce-dir-nonce-001'");
    expect(doc.csp).toContain("style-src 'self' 'nonce-dir-nonce-001'");
    expect(doc.html).toContain('<style nonce="dir-nonce-001">');
    expect(doc.html).toContain('<script nonce="dir-nonce-001">');
    expect(doc.html).not.toMatch(/\sstyle="/i);
    expect(doc.html).toContain('data-director-panel="style-packs"');
    expect(doc.html).toContain('data-director-panel="stage"');
    expect(doc.html).toContain('data-director-panel="storyboard"');
    expect(doc.html).toContain('data-director-panel="verifier-hud"');
    expect(doc.html).toContain('data-director-panel="inspector"');
    expect(doc.html).toContain('data-director-panel="revisions"');
    expect(doc.html).toContain('data-director-panel="scene-studio"');
    expect(doc.html).toContain('id="studio-stage-svg"');
    expect(doc.html).toContain("__MOTION_SCENE_CORE__");
    expect(doc.html).toContain("STYLE_PACK_NOT_INSTALLED");
  });

  it("maps Scene Studio ui_scene_* app-only tools 1:1 to ui/scene-* methods and validates inputs", () => {
    expect(appToolNameToWorkbenchMethod(WORKBENCH_APP_TOOL_NAMES.sceneGet)).toBe(
      SCENE_STUDIO_OPERATION_METHODS.sceneGet,
    );
    expect(appToolNameToWorkbenchMethod(WORKBENCH_APP_TOOL_NAMES.sceneEdit)).toBe(
      SCENE_STUDIO_OPERATION_METHODS.sceneEdit,
    );
    expect(appToolNameToWorkbenchMethod(WORKBENCH_APP_TOOL_NAMES.sceneUndo)).toBe(
      SCENE_STUDIO_OPERATION_METHODS.sceneUndo,
    );
    expect(appToolNameToWorkbenchMethod(WORKBENCH_APP_TOOL_NAMES.sceneRedo)).toBe(
      SCENE_STUDIO_OPERATION_METHODS.sceneRedo,
    );
    expect(appToolNameToWorkbenchMethod(WORKBENCH_APP_TOOL_NAMES.sceneFrame)).toBe(
      SCENE_STUDIO_OPERATION_METHODS.sceneFrame,
    );

    expect(parseSceneGetRequest({ projectId: "p", shotId: "s" })).toEqual({
      projectId: "p",
      shotId: "s",
    });
    expect(
      parseSceneEditRequest({
        projectId: "p",
        shotId: "s",
        expectedRevision: "rev-1",
        opId: "op-1",
        ops: [
          { t: "track.setStatic", comp: "main", layerId: "R", prop: "position", value: [1, 2] },
        ],
      }).opId,
    ).toBe("op-1");
    expect(
      parseSceneUndoRequest({
        projectId: "p",
        shotId: "s",
        expectedRevision: "rev-2",
        opId: "undo-1",
      }).opId,
    ).toBe("undo-1");
    expect(
      parseSceneRedoRequest({
        projectId: "p",
        shotId: "s",
        expectedRevision: "rev-3",
        opId: "redo-1",
      }).opId,
    ).toBe("redo-1");
    expect(parseSceneFrameRequest({ projectId: "p", shotId: "s", frame: 5 })).toEqual({
      projectId: "p",
      shotId: "s",
      frame: 5,
    });
    expect(() =>
      parseSceneEditRequest({
        projectId: "p",
        shotId: "s",
        expectedRevision: "rev-1",
        opId: "op-1",
        ops: [],
        headRevisionId: "forged",
      }),
    ).toThrow(WorkbenchOperationError);
  });

  it("maps app-only ui_* tool names 1:1 to ui/* Workbench methods and rejects view-supplied truth", () => {
    expect(appToolNameToWorkbenchMethod(WORKBENCH_APP_TOOL_NAMES.getProjection)).toBe(
      WORKBENCH_OPERATION_METHODS.getProjection,
    );
    expect(appToolNameToWorkbenchMethod(WORKBENCH_APP_TOOL_NAMES.applyStylePack)).toBe(
      DIRECTOR_OPERATION_METHODS.applyStylePack,
    );
    expect(appToolNameToWorkbenchMethod("create_shot")).toBeUndefined();

    expect(parseListStylePacksRequest({})).toEqual({});
    expect(
      parseApplyStylePackRequest({
        projectId: "p",
        shotId: "s",
        packId: "sp-02-data-explainer",
        expectedHead: "rev-1",
      }),
    ).toEqual({
      projectId: "p",
      shotId: "s",
      packId: "sp-02-data-explainer",
      expectedHead: "rev-1",
    });
    expect(parsePreviewShotRequest({ projectId: "p", shotId: "s" })).toEqual({
      projectId: "p",
      shotId: "s",
    });
    expect(parseValidateShotRequest({ projectId: "p", shotId: "s" })).toEqual({
      projectId: "p",
      shotId: "s",
    });
    expect(
      parseAdjustParameterRequest({
        projectId: "p",
        shotId: "s",
        capabilityId: "content.chart",
        capabilityParam: "chartType",
        value: "line",
        expectedHead: "rev-1",
      }).capabilityId,
    ).toBe("content.chart");

    expect(() =>
      parseApplyStylePackRequest({
        projectId: "p",
        shotId: "s",
        packId: "sp-01-tech-glass",
        expectedHead: "rev-1",
        headRevisionId: "forged",
      }),
    ).toThrow(WorkbenchOperationError);
  });
});
