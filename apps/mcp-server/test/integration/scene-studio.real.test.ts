// ACR-SCENE-STUDIO-001 (ST-15): Full-Stack Real Chrome + SQLite/CAS + Remotion
// Bidirectional Scene Studio Vertical Slice Acceptance Suite.
//
// Gated behind `REMOTION_E2E=1` + `KINOCUT_E2E=1`.
// Drives the real zero-argument MCP server runtime + real Headless Chrome hosting
// `ui://motion/workbench` inside a real host `<iframe srcdoc>` bridged over
// `window.parent.postMessage` <-> `rt.dispatcher.dispatch`, proving all ST-15 steps:
//   Step 1: AI creates shot + writes `motion.scene` (text `T` "Hello", rect `R` at [100, 100]) -> r1.
//   Step 2: Real Chrome loads `ui://motion/workbench` (`0` CSP violations, `runtimeCount === 1`,
//           `nestedIframeCount === 0`), opens Scene Studio:
//           - Mid-drag `Escape` aborts cleanly (`0` `ui_scene_edit` RPCs, DB unchanged).
//           - At `0.5x` zoom, dragging `40` CSS pixels moves `R` by `+80` world units (`[180, 100]`),
//             then Undo restores `[100, 100]`.
//           - At `1.0x` zoom, dragging `R` across multiple `pointermove` events by `+40px` + `pointerup`
//             fires **exactly 1** `ui_scene_edit` RPC and commits `R` at `[140, 100]` (`r2`).
//   Step 3: Direct SQLite + CAS inspection (bypassing UI) confirms `r2` differs from `r1` ONLY in
//           `R`'s position (`[100, 100] -> [140, 100]`), and `scene_edit_journal` records `actor: "human"`.
//   Step 4: Process restart (`await rt.close()` + brand-new `createMcpServerRuntime` on same `dataDir`)
//           reloads `R` at `[140, 100]` and preserves journal & Undo state.
//   Step 5: AI calls `update_shot` with STALE Scene (`R` still `[100, 100]`, `T` changed to `"Hi"`) ->
//           3-way merge (`prefer: "mine"`) lands `R` at `[140, 100]` AND `T` at `"Hi"` (`r3`, `actor: "ai"`).
//   Step 6: Clicking Undo in Studio reverts human's `R` move to `[100, 100]` while preserving AI's
//           `T = "Hi"` (`r4`); `r1..r4` remain readable in `project_revisions` and `shot_scene_bindings`
//           only grew.
//   Step 7: Stale `expectedRevision` returns `REVISION_CONFLICT` and surfaces `#studio-conflict-banner`;
//           AI overriding `R` (`[220, 100]`) after a human move causes subsequent human Undo to block
//           with structured `field-changed` conflict in `#studio-conflict-banner` while keeping `[220, 100]`.
//   Step 8: Studio local `evaluate()` `RenderTree` === `ui_scene_frame` authoritative `RenderTree`
//           (EXACT parity), plus real Remotion `render(mode="preview")`, `render(mode="export")`,
//           and `validate` (`verdict === "pass"`).
//   Step 9: Model-visible `tools/list` stays at **9 tools** (`AI-04`) and model-origin `tools/call`
//           to `ui_scene_edit` is rejected (`isError: true`).
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { LOCKED_CHROME_VERSION } from "@motion/renderer-canvas/chrome-version-lock";
import type { MotionScene, RenderTree } from "@motion/core/motion-scene";
import { diffScene } from "@motion/core/scene-studio";
import {
  MCP_APP_HTML_MIME_TYPE,
  MCP_UI_EXTENSION_ID,
  WORKBENCH_APP_TOOL_NAMES,
  WORKBENCH_RESOURCE_URI,
  assertSingleRuntimeDocument,
} from "@motion/mcp-app";
import {
  createCasByteStore,
  getRevision,
  listSceneJournalEntries,
  openProjectStore,
  readShotSceneBindings,
} from "@motion/project-store";
import { Browser, computeExecutablePath } from "@puppeteer/browsers";
import puppeteer, { type Frame, type Page } from "puppeteer-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMcpServerRuntime, type McpServerRuntime } from "../../src/index.js";
import type { JsonRpcResponse } from "../../src/server/jsonrpc.js";

const ENABLED = process.env["REMOTION_E2E"] === "1" && process.env["KINOCUT_E2E"] === "1";
const e2e = ENABLED ? describe : describe.skip;

const COMPOSITION = { width: 320, height: 240, fps: 25, durationInFrames: 6 } as const;

function resolveChromeExecutable(): string {
  const fromEnv = process.env["MOTION_CHROME_EXECUTABLE_PATH"]?.trim();
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  return computeExecutablePath({
    browser: Browser.CHROME,
    buildId: LOCKED_CHROME_VERSION,
    cacheDir: join(homedir(), ".cache", "puppeteer"),
  });
}

function buildInitialScene(rectPos: readonly [number, number], textValue: string): MotionScene {
  return {
    sceneVersion: "1",
    fps: COMPOSITION.fps,
    nextLayerSeq: 3,
    compositions: {
      main: {
        width: COMPOSITION.width,
        height: COMPOSITION.height,
        durationFrames: COMPOSITION.durationInFrames,
        layers: [
          {
            layerId: "R",
            kind: "shape",
            inFrame: 0,
            outFrame: COMPOSITION.durationInFrames,
            transform: {
              position: { kind: "static", value: rectPos },
              scale: { kind: "static", value: [1, 1] },
              rotation: { kind: "static", value: 0 },
              anchor: { kind: "static", value: [0, 0] },
              opacity: { kind: "static", value: 1 },
            },
            effects: [],
            source: { shape: "rect", w: 60, h: 50, fill: "#38bdf8", radius: 6 },
          },
          {
            layerId: "T",
            kind: "text",
            inFrame: 0,
            outFrame: COMPOSITION.durationInFrames,
            transform: {
              position: { kind: "static", value: [30, 30] },
              scale: { kind: "static", value: [1, 1] },
              rotation: { kind: "static", value: 0 },
              anchor: { kind: "static", value: [0, 0] },
              opacity: { kind: "static", value: 1 },
            },
            effects: [],
            source: {
              text: textValue,
              fontFamily: "Arial",
              fontSize: 22,
              fontWeight: 700,
              fill: "#f8fafc",
              align: "left",
            },
          },
        ],
      },
    },
  };
}

async function negotiateUiSession(rt: McpServerRuntime): Promise<void> {
  await rt.dispatcher.dispatch({
    jsonrpc: "2.0",
    id: "init-ui",
    method: "initialize",
    params: {
      capabilities: {
        extensions: { [MCP_UI_EXTENSION_ID]: { mimeTypes: [MCP_APP_HTML_MIME_TYPE] } },
      },
    },
  });
}

async function callDispatcherTool(
  rt: McpServerRuntime,
  name: string,
  args: Record<string, unknown>,
  meta?: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; parsed: unknown }> {
  const resp = (await rt.dispatcher.dispatch({
    jsonrpc: "2.0",
    id: `call-${Date.now()}-${Math.random()}`,
    method: "tools/call",
    params: { name, arguments: args, ...(meta !== undefined ? { _meta: meta } : {}) },
  })) as JsonRpcResponse;
  const result = resp.result as
    { content: readonly { text: string }[]; isError?: boolean } | undefined;
  const text = result?.content[0]?.text ?? "";
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // keep raw string
  }
  return { isError: result?.isError === true, text, parsed };
}

/**
 * Mount `ui://motion/workbench` inside a real host `<iframe id="mcp-app-frame">` in Chrome
 * and bridge `window.parent.postMessage` <-> `getRuntime().dispatcher.dispatch`.
 */
async function mountWorkbenchInHostPage(
  page: Page,
  getRuntime: () => McpServerRuntime,
): Promise<{ appFrame: Frame; cspViolations: string[] }> {
  const cspViolations: string[] = [];
  await page.exposeFunction("__hostRecordCspViolation", (uri: string) => {
    cspViolations.push(uri);
  });
  await page.exposeFunction("__hostBridgeRpc", async (rawMsg: unknown) => {
    const msg = rawMsg as {
      jsonrpc?: string;
      id?: string | number;
      method?: string;
      params?: unknown;
    };
    if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return null;
    }
    if (msg.method === "ui/initialize") {
      return {
        jsonrpc: "2.0",
        id: msg.id ?? null,
        result: {
          protocolVersion: "2025-06-18",
          hostInfo: { name: "st15-chrome-host", version: "1.0.0" },
          hostCapabilities: {},
        },
      };
    }
    if (msg.method === "ui/notifications/initialized") {
      return null;
    }
    if (msg.id === undefined) {
      return null;
    }
    return getRuntime().dispatcher.dispatch({
      jsonrpc: "2.0",
      id: msg.id,
      method: msg.method,
      params: msg.params,
    });
  });

  const readResp = (await getRuntime().dispatcher.dispatch({
    jsonrpc: "2.0",
    id: "read-wb",
    method: "resources/read",
    params: { uri: WORKBENCH_RESOURCE_URI },
  })) as JsonRpcResponse;
  const workbenchHtml = (readResp.result as { contents: { text: string }[] }).contents[0]!.text;
  assertSingleRuntimeDocument(workbenchHtml);

  const hostHtml = [
    "<!doctype html><html><head><meta charset='utf-8'></head>",
    "<body style='margin:0;background:#000'>",
    "<iframe id='mcp-app-frame' width='1200' height='860'></iframe>",
    "<script>",
    "window.addEventListener('message', async (ev) => {",
    "  const f = document.getElementById('mcp-app-frame');",
    "  if (!f || ev.source !== f.contentWindow) return;",
    "  const reply = await window.__hostBridgeRpc(ev.data);",
    "  if (reply && f.contentWindow) f.contentWindow.postMessage(reply, '*');",
    "});",
    "</script></body></html>",
  ].join("");

  await page.setViewport({ width: 1240, height: 900 });
  await page.setContent(hostHtml, { waitUntil: "domcontentloaded" });
  await page.$eval(
    "#mcp-app-frame",
    (el, srcdoc) => {
      (el as HTMLIFrameElement).srcdoc = srcdoc;
    },
    workbenchHtml,
  );

  await page.waitForFunction(() => {
    const iframe = document.getElementById("mcp-app-frame") as HTMLIFrameElement | null;
    const win = iframe?.contentWindow as
      (Window & { __MOTION_MCP_APP_VIEW__?: unknown }) | null | undefined;
    return Boolean(win && win.__MOTION_MCP_APP_VIEW__);
  });

  const appFrame = page.frames().find((f) => f !== page.mainFrame());
  if (!appFrame) throw new Error("expected mounted mcp-app iframe");

  await appFrame.evaluate(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      const parentWin = window.parent as unknown as {
        __hostRecordCspViolation?: (v: string) => void;
      };
      parentWin.__hostRecordCspViolation?.(`${e.violatedDirective}:${e.blockedURI}`);
    });
  });

  return { appFrame, cspViolations };
}

/** Dispatch synthetic pointer events inside the iframe SVG stage at exact world coordinates. */
async function dragStageInFrame(
  appFrame: Frame,
  options: {
    readonly fromWorld: readonly [number, number];
    readonly toWorld: readonly [number, number];
    readonly steps?: number;
    readonly abortWithEscape?: boolean;
  },
): Promise<void> {
  await appFrame.evaluate(async (opts) => {
    const svg = document.getElementById("studio-stage-svg");
    if (!svg) throw new Error("missing #studio-stage-svg");
    const view = (
      window as unknown as {
        __MOTION_MCP_APP_VIEW__: { studio: { getState: () => { zoom: number } } };
      }
    ).__MOTION_MCP_APP_VIEW__;
    const z = view.studio.getState().zoom || 1;
    const rect = svg.getBoundingClientRect();
    const startX = rect.left + opts.fromWorld[0] * z;
    const startY = rect.top + opts.fromWorld[1] * z;
    const endX = rect.left + opts.toWorld[0] * z;
    const endY = rect.top + opts.toWorld[1] * z;

    svg.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        pointerId: 1,
        button: 0,
        clientX: startX,
        clientY: startY,
      }),
    );
    const totalSteps = opts.steps ?? 4;
    for (let i = 1; i <= totalSteps; i += 1) {
      const t = i / totalSteps;
      svg.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 1,
          clientX: startX + (endX - startX) * t,
          clientY: startY + (endY - startY) * t,
        }),
      );
    }
    if (opts.abortWithEscape) {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      return;
    }
    svg.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        pointerId: 1,
        button: 0,
        clientX: endX,
        clientY: endY,
      }),
    );
  }, options);
}

interface StudioViewSnapshot {
  readonly activeTab: string;
  readonly shotId: string;
  readonly headRevisionId: string;
  readonly sceneRef: string | null;
  readonly activeScene: MotionScene | null;
  readonly selectedLayerId: string | null;
  readonly zoom: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly journalCount: number;
  readonly lastRenderTree: RenderTree | null;
  readonly lastAuthoritativeTree: RenderTree | null;
  readonly studioEditRpcCount: number;
}

async function readStudioState(appFrame: Frame): Promise<StudioViewSnapshot> {
  return appFrame.evaluate(() => {
    const view = (
      window as unknown as {
        __MOTION_MCP_APP_VIEW__: { studio: { getState: () => StudioViewSnapshot } };
      }
    ).__MOTION_MCP_APP_VIEW__;
    return view.studio.getState();
  });
}

function getLayerStaticPos(scene: MotionScene | null, layerId: string): readonly number[] | null {
  const layer = scene?.compositions.main?.layers.find((l) => l.layerId === layerId);
  const pos = layer?.transform.position;
  if (!pos || pos.kind !== "static" || typeof pos.value === "number") return null;
  return pos.value;
}

function getLayerText(scene: MotionScene | null, layerId: string): string | null {
  const layer = scene?.compositions.main?.layers.find((l) => l.layerId === layerId);
  if (!layer || layer.kind !== "text") return null;
  return layer.source.text;
}

e2e("ACR-SCENE-STUDIO-001 (ST-15) — Bidirectional Scene Studio full-stack vertical slice", () => {
  let dataDir = "";
  let rt: McpServerRuntime | null = null;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "vm-scene-studio-st15-"));
    rt = await createMcpServerRuntime({
      dataDir,
      dbPath: join(dataDir, "store.sqlite"),
      outputDirectory: join(dataDir, "artifacts"),
      previewDirectory: join(dataDir, "preview"),
      projectComposition: COMPOSITION,
      projectSeed: 19,
    });
  });

  afterEach(async () => {
    if (rt !== null) {
      await rt.close();
      rt = null;
    }
    rmSync(dataDir, { recursive: true, force: true });
  });

  it(
    "executes ST-15 Steps 1–9 end-to-end across real Chrome, SQLite/CAS, process restart, 3-way AI merge, guarded undo, and Remotion export",
    { timeout: 300_000 },
    async () => {
      if (!rt) throw new Error("runtime not initialized");
      await negotiateUiSession(rt);

      // =========================================================================
      // Step 1: AI creates shot & writes MotionScene (R at [100, 100], T = "Hello")
      // =========================================================================
      const created = await callDispatcherTool(rt, "create_shot", {
        durationFrames: COMPOSITION.durationInFrames,
      });
      expect(created.isError).toBe(false);
      const shotId = (created.parsed as { result: { shot: { id: string } } }).result.shot.id;

      const sceneV1 = buildInitialScene([100, 100], "Hello");
      const aiWrite1 = await callDispatcherTool(rt, "update_shot", {
        shotId,
        patch: {
          capability: [{ capabilityId: "motion.scene", version: "1", params: sceneV1 }],
        },
      });
      expect(aiWrite1.isError, aiWrite1.text).toBe(false);
      const r1 = (aiWrite1.parsed as { result: { headRevisionId: string } }).result.headRevisionId;
      expect(r1).toMatch(/^sha256:[0-9a-f]{64}$/);

      // =========================================================================
      // Step 2: Boot ui://motion/workbench in real Chrome, test Escape abort,
      //         0.5x zoom coordinate math, and 1.0x multi-move drag -> 1 RPC -> r2
      // =========================================================================
      const browser = await puppeteer.launch({
        executablePath: resolveChromeExecutable(),
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });

      try {
        const page = await browser.newPage();
        const { appFrame, cspViolations } = await mountWorkbenchInHostPage(page, () => rt!);

        // Switch to Scene Studio tab and wait for initial scene load.
        await appFrame.click('[data-action="switch-workspace-tab"][data-tab="studio"]');
        await appFrame.waitForFunction(() => {
          const v = (
            window as unknown as {
              __MOTION_MCP_APP_VIEW__: { studio: { getState: () => { activeScene: unknown } } };
            }
          ).__MOTION_MCP_APP_VIEW__;
          return v.studio.getState().activeScene !== null;
        });

        const loaded1 = await readStudioState(appFrame);
        expect(loaded1.headRevisionId).toBe(r1);
        expect(getLayerStaticPos(loaded1.activeScene, "R")).toEqual([100, 100]);
        expect(getLayerText(loaded1.activeScene, "T")).toBe("Hello");
        expect(loaded1.studioEditRpcCount).toBe(0);

        // 2a. Mid-drag `Escape` aborts cleanly with ZERO `ui_scene_edit` RPCs!
        await dragStageInFrame(appFrame, {
          fromWorld: [120, 120],
          toWorld: [190, 150],
          steps: 5,
          abortWithEscape: true,
        });
        const afterEscape = await readStudioState(appFrame);
        expect(afterEscape.studioEditRpcCount).toBe(0);
        expect(afterEscape.headRevisionId).toBe(r1);
        expect(getLayerStaticPos(afterEscape.activeScene, "R")).toEqual([100, 100]);

        // 2b. Zoom = 0.5x coordinate scaling: 40 CSS px drag = +80 world units ([180, 100]), then Undo!
        await appFrame.select("#studio-zoom-select", "0.5");
        await appFrame.evaluate(async () => {
          const svg = document.getElementById("studio-stage-svg")!;
          const rect = svg.getBoundingClientRect();
          // At 0.5x zoom, world [120, 120] is at client offset [60, 60]; +40 CSS px = +80 world X!
          const sx = rect.left + 60;
          const sy = rect.top + 60;
          svg.dispatchEvent(
            new PointerEvent("pointerdown", {
              bubbles: true,
              pointerId: 2,
              button: 0,
              clientX: sx,
              clientY: sy,
            }),
          );
          svg.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              pointerId: 2,
              clientX: sx + 20,
              clientY: sy,
            }),
          );
          svg.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              pointerId: 2,
              clientX: sx + 40,
              clientY: sy,
            }),
          );
          svg.dispatchEvent(
            new PointerEvent("pointerup", {
              bubbles: true,
              pointerId: 2,
              button: 0,
              clientX: sx + 40,
              clientY: sy,
            }),
          );
        });
        await appFrame.waitForFunction(
          (prevRev) => {
            const v = (
              window as unknown as {
                __MOTION_MCP_APP_VIEW__: { studio: { getState: () => { headRevisionId: string } } };
              }
            ).__MOTION_MCP_APP_VIEW__;
            return v.studio.getState().headRevisionId !== prevRev;
          },
          {},
          r1,
        );
        const afterHalfZoom = await readStudioState(appFrame);
        expect(getLayerStaticPos(afterHalfZoom.activeScene, "R")).toEqual([180, 100]);
        expect(afterHalfZoom.studioEditRpcCount).toBe(1);

        // Undo the 0.5x test drag and restore zoom to 1.0x.
        await appFrame.click("#studio-undo-btn");
        await appFrame.waitForFunction(
          (prevRev) => {
            const v = (
              window as unknown as {
                __MOTION_MCP_APP_VIEW__: { studio: { getState: () => { headRevisionId: string } } };
              }
            ).__MOTION_MCP_APP_VIEW__;
            return v.studio.getState().headRevisionId !== prevRev;
          },
          {},
          afterHalfZoom.headRevisionId,
        );
        await appFrame.select("#studio-zoom-select", "1");
        const restoredBase = await readStudioState(appFrame);
        expect(getLayerStaticPos(restoredBase.activeScene, "R")).toEqual([100, 100]);

        // 2c. Main ST-15 Step 2 drag at 1.0x: 6 pointermove events + pointerup by +40px -> EXACTLY +1 RPC!
        const rpcBeforeDrag = restoredBase.studioEditRpcCount;
        await dragStageInFrame(appFrame, {
          fromWorld: [120, 120],
          toWorld: [160, 120],
          steps: 6,
        });
        await appFrame.waitForFunction(
          (prevRev) => {
            const v = (
              window as unknown as {
                __MOTION_MCP_APP_VIEW__: { studio: { getState: () => { headRevisionId: string } } };
              }
            ).__MOTION_MCP_APP_VIEW__;
            return v.studio.getState().headRevisionId !== prevRev;
          },
          {},
          restoredBase.headRevisionId,
        );
        const afterDrag = await readStudioState(appFrame);
        expect(afterDrag.studioEditRpcCount - rpcBeforeDrag).toBe(1);
        const r2 = afterDrag.headRevisionId;
        expect(r2).not.toBe(r1);
        expect(getLayerStaticPos(afterDrag.activeScene, "R")).toEqual([140, 100]);

        // =========================================================================
        // Step 3: Direct SQLite + CAS verification (bypassing UI)
        // =========================================================================
        const casRoot = join(dataDir, "cas");
        const directDb = openProjectStore(join(dataDir, "store.sqlite"));
        let bindingsCountAtR2 = 0;
        try {
          const b1 = readShotSceneBindings(directDb, rt.projectId, shotId, r1);
          const b2 = readShotSceneBindings(directDb, rt.projectId, shotId, r2);
          expect(b1).toHaveLength(1);
          expect(b2).toHaveLength(1);
          expect(b2[0]!.sceneRef).not.toBe(b1[0]!.sceneRef);

          const cas = createCasByteStore(directDb, casRoot);
          const s1 = JSON.parse(
            new TextDecoder().decode(cas.readObject(b1[0]!.sceneRef)),
          ) as MotionScene;
          const s2 = JSON.parse(
            new TextDecoder().decode(cas.readObject(b2[0]!.sceneRef)),
          ) as MotionScene;
          const diff12 = diffScene(s1, s2);
          expect(diff12.recs).toHaveLength(1);
          expect(diff12.recs[0]).toMatchObject({
            r: "field.set",
            comp: "main",
            layerId: "R",
            from: { kind: "static", value: [100, 100] },
            to: { kind: "static", value: [140, 100] },
          });

          const journalRows = listSceneJournalEntries(directDb, rt.projectId, shotId);
          expect(journalRows[journalRows.length - 1]?.actor).toBe("human");
          expect(journalRows[journalRows.length - 1]?.resultRevisionId).toBe(r2);

          bindingsCountAtR2 = (
            directDb.db.prepare("SELECT COUNT(*) AS n FROM shot_scene_bindings").get() as {
              n: number;
            }
          ).n;
        } finally {
          directDb.close();
        }

        // =========================================================================
        // Step 4: Full MCP Server Restart -> Reloads R at [140, 100] & Journal
        // =========================================================================
        await rt.close();
        rt = await createMcpServerRuntime({
          dataDir,
          dbPath: join(dataDir, "store.sqlite"),
          outputDirectory: join(dataDir, "artifacts"),
          previewDirectory: join(dataDir, "preview"),
          projectComposition: COMPOSITION,
          projectSeed: 19,
        });
        await negotiateUiSession(rt);

        const pageAfterRestart = await browser.newPage();
        const { appFrame: frame2, cspViolations: cspViolations2 } = await mountWorkbenchInHostPage(
          pageAfterRestart,
          () => rt!,
        );
        await frame2.click('[data-action="switch-workspace-tab"][data-tab="studio"]');
        await frame2.waitForFunction(() => {
          const v = (
            window as unknown as {
              __MOTION_MCP_APP_VIEW__: { studio: { getState: () => { activeScene: unknown } } };
            }
          ).__MOTION_MCP_APP_VIEW__;
          return v.studio.getState().activeScene !== null;
        });
        const afterRestartState = await readStudioState(frame2);
        expect(afterRestartState.headRevisionId).toBe(r2);
        expect(getLayerStaticPos(afterRestartState.activeScene, "R")).toEqual([140, 100]);
        expect(afterRestartState.canUndo).toBe(true);

        // =========================================================================
        // Step 5: AI calls update_shot with STALE Scene (R=[100,100], T="Hi")
        //         -> 3-way merge lands R=[140,100] AND T="Hi" (r3, actor="ai")
        // =========================================================================
        const staleAiScene = buildInitialScene([100, 100], "Hi");
        const aiWrite2 = await callDispatcherTool(rt, "update_shot", {
          shotId,
          patch: {
            capability: [{ capabilityId: "motion.scene", version: "1", params: staleAiScene }],
          },
        });
        expect(aiWrite2.isError, aiWrite2.text).toBe(false);
        const r3 = (aiWrite2.parsed as { result: { headRevisionId: string } }).result
          .headRevisionId;
        expect(r3).not.toBe(r2);

        await frame2.click('[data-action="studio-refresh"]');
        await frame2.waitForFunction(
          (expectedRev) => {
            const v = (
              window as unknown as {
                __MOTION_MCP_APP_VIEW__: { studio: { getState: () => { headRevisionId: string } } };
              }
            ).__MOTION_MCP_APP_VIEW__;
            return v.studio.getState().headRevisionId === expectedRev;
          },
          {},
          r3,
        );
        const mergedState = await readStudioState(frame2);
        expect(getLayerStaticPos(mergedState.activeScene, "R")).toEqual([140, 100]);
        expect(getLayerText(mergedState.activeScene, "T")).toBe("Hi");

        // =========================================================================
        // Step 6: Human clicks Undo -> R returns to [100, 100], T stays "Hi" (r4)
        // =========================================================================
        await frame2.click("#studio-undo-btn");
        await frame2.waitForFunction(
          (prevRev) => {
            const v = (
              window as unknown as {
                __MOTION_MCP_APP_VIEW__: { studio: { getState: () => { headRevisionId: string } } };
              }
            ).__MOTION_MCP_APP_VIEW__;
            return v.studio.getState().headRevisionId !== prevRev;
          },
          {},
          r3,
        );
        const undoneState = await readStudioState(frame2);
        const r4 = undoneState.headRevisionId;
        expect(getLayerStaticPos(undoneState.activeScene, "R")).toEqual([100, 100]);
        expect(getLayerText(undoneState.activeScene, "T")).toBe("Hi");

        const verifyHistoryDb = openProjectStore(join(dataDir, "store.sqlite"));
        try {
          for (const revId of [r1, r2, r3, r4]) {
            expect(getRevision(verifyHistoryDb, revId)).not.toBeNull();
          }
          const bindingsCountAtR4 = (
            verifyHistoryDb.db.prepare("SELECT COUNT(*) AS n FROM shot_scene_bindings").get() as {
              n: number;
            }
          ).n;
          expect(bindingsCountAtR4).toBeGreaterThan(bindingsCountAtR2);
        } finally {
          verifyHistoryDb.close();
        }

        // =========================================================================
        // Step 7: Stale expectedRevision -> REVISION_CONFLICT banner;
        //         AI override of R -> Undo surfaces structured field-changed conflict
        // =========================================================================
        await frame2.evaluate(async (staleRev) => {
          const v = (
            window as unknown as {
              __MOTION_MCP_APP_VIEW__: {
                studio: {
                  commitOps: (
                    ops: unknown[],
                    opts: { expectedRevision: string },
                  ) => Promise<unknown>;
                };
              };
            }
          ).__MOTION_MCP_APP_VIEW__;
          await v.studio.commitOps(
            [
              {
                t: "track.setStatic",
                comp: "main",
                layerId: "R",
                prop: "position",
                value: [50, 50],
              },
            ],
            { expectedRevision: staleRev },
          );
        }, r1);
        const conflictBanner1 = await frame2.$eval("#studio-conflict-banner", (el) => ({
          hidden: el.classList.contains("is-hidden"),
          text: el.textContent ?? "",
        }));
        expect(conflictBanner1.hidden).toBe(false);
        expect(conflictBanner1.text).toContain("REVISION_CONFLICT");

        // Human moves R to [160, 100], then AI overrides R to [220, 100], then human clicks Undo -> blocked!
        await frame2.evaluate(async () => {
          const v = (
            window as unknown as {
              __MOTION_MCP_APP_VIEW__: {
                studio: { commitOps: (ops: unknown[]) => Promise<unknown> };
              };
            }
          ).__MOTION_MCP_APP_VIEW__;
          await v.studio.commitOps([
            {
              t: "track.setStatic",
              comp: "main",
              layerId: "R",
              prop: "position",
              value: [160, 100],
            },
          ]);
        });
        const aiOverrideScene = buildInitialScene([220, 100], "Hi");
        const aiWrite3 = await callDispatcherTool(rt, "update_shot", {
          shotId,
          patch: {
            capability: [{ capabilityId: "motion.scene", version: "1", params: aiOverrideScene }],
          },
        });
        expect(aiWrite3.isError, aiWrite3.text).toBe(false);
        const rAiOverride = (aiWrite3.parsed as { result: { headRevisionId: string } }).result
          .headRevisionId;

        await frame2.click('[data-action="studio-refresh"]');
        await frame2.waitForFunction(
          (expectedRev) => {
            const v = (
              window as unknown as {
                __MOTION_MCP_APP_VIEW__: { studio: { getState: () => { headRevisionId: string } } };
              }
            ).__MOTION_MCP_APP_VIEW__;
            return v.studio.getState().headRevisionId === expectedRev;
          },
          {},
          rAiOverride,
        );

        await frame2.click("#studio-undo-btn");
        await frame2.waitForFunction(() => {
          const el = document.getElementById("studio-conflict-banner");
          return Boolean(
            el && !el.classList.contains("is-hidden") && el.textContent?.includes("undo-blocked"),
          );
        });
        const afterBlockedUndo = await readStudioState(frame2);
        expect(getLayerStaticPos(afterBlockedUndo.activeScene, "R")).toEqual([220, 100]);

        // =========================================================================
        // Step 8: Authoritative RenderTree parity + preview + export + validate
        // =========================================================================
        await frame2.click("#studio-frame-check-btn");
        await frame2.waitForFunction(
          () => {
            const el = document.getElementById("studio-frame-parity-readout");
            return Boolean(el && el.textContent?.includes("RenderTree parity=EXACT"));
          },
          { timeout: 120_000 },
        );
        const parityState = await readStudioState(frame2);
        expect(parityState.lastRenderTree).toEqual(parityState.lastAuthoritativeTree);

        const previewResp = await callDispatcherTool(rt, "render", {
          targetRef: `shot:${shotId}`,
          mode: "preview",
        });
        expect(previewResp.isError, previewResp.text).toBe(false);

        const exportResp = await callDispatcherTool(rt, "render", {
          targetRef: `shot:${shotId}`,
          mode: "export",
        });
        expect(exportResp.isError, exportResp.text).toBe(false);
        expect((exportResp.parsed as { result: { ok: boolean } }).result.ok).toBe(true);

        const validateResp = await callDispatcherTool(rt, "validate", {
          targetRef: `shot:${shotId}`,
        });
        expect(validateResp.isError, validateResp.text).toBe(false);
        expect((validateResp.parsed as { result: { verdict: string } }).result.verdict).toBe(
          "pass",
        );

        // Zero CSP violations across both Chrome sessions and zero inline styles!
        expect(cspViolations).toEqual([]);
        expect(cspViolations2).toEqual([]);
        const inlineStyleCount = await frame2.$$eval("[style]", (els) => els.length);
        expect(inlineStyleCount).toBe(0);
        const nestedIframeCount = await frame2.$$eval("iframe", (els) => els.length);
        expect(nestedIframeCount).toBe(0);

        // =========================================================================
        // Step 9: AI-04 9-tool boundary & model-caller rejection on ui_scene_edit
        // =========================================================================
        // 9a. On the UI-negotiated session, model-visible tools are 9 and every `ui_*` tool
        //     carries `_meta.ui.visibility === ["app"]` (SEP-1865 app-only visibility).
        const uiToolsListResp = (await rt.dispatcher.dispatch({
          jsonrpc: "2.0",
          id: "list-ui-check",
          method: "tools/list",
        })) as JsonRpcResponse;
        const uiListedTools = (
          uiToolsListResp.result as {
            tools: { name: string; _meta?: { ui?: { visibility?: readonly string[] } } }[];
          }
        ).tools;
        const modelVisibleInUiSession = uiListedTools.filter((t) => {
          const vis = t._meta?.ui?.visibility;
          return vis === undefined || vis.includes("model");
        });
        expect(modelVisibleInUiSession).toHaveLength(9);
        expect(modelVisibleInUiSession.some((t) => t.name.startsWith("ui_"))).toBe(false);
        const appOnlyInUiSession = uiListedTools.filter((t) => t.name.startsWith("ui_"));
        expect(appOnlyInUiSession.length).toBeGreaterThanOrEqual(12);
        for (const appTool of appOnlyInUiSession) {
          expect(appTool._meta?.ui?.visibility).toEqual(["app"]);
        }

        // 9b. Model-origin `tools/call` to `ui_scene_edit` on a UI-negotiated session is rejected!
        const modelOriginAttempt = await callDispatcherTool(
          rt,
          WORKBENCH_APP_TOOL_NAMES.sceneEdit,
          {
            projectId: rt.projectId,
            shotId,
            expectedRevision: rAiOverride,
            opId: "forged-model-op",
            ops: [],
          },
          { caller: "model" },
        );
        expect(modelOriginAttempt.isError).toBe(true);

        // 9c. Standard model client (`initialize` without UI extension) sees strictly 9 tools!
        await rt.dispatcher.dispatch({
          jsonrpc: "2.0",
          id: "reinit-model-only",
          method: "initialize",
          params: { capabilities: {} },
        });
        const stdToolsListResp = (await rt.dispatcher.dispatch({
          jsonrpc: "2.0",
          id: "list-std-check",
          method: "tools/list",
        })) as JsonRpcResponse;
        const stdListedTools = (stdToolsListResp.result as { tools: { name: string }[] }).tools;
        expect(stdListedTools).toHaveLength(9);
        expect(stdListedTools.some((t) => t.name.startsWith("ui_"))).toBe(false);
      } finally {
        await browser.close();
      }
    },
  );
});
