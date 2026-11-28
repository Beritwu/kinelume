// ACR-MCP-APP-A4 — Real Chrome + Remotion E2E acceptance suite for Style & Shot Director.
//
// Gated behind `REMOTION_E2E=1` (matches `fp16` / `fp18-workbench-ui.real.test.ts` so default
// `pnpm test` never launches competing Chrome renders). Drives the zero-argument production
// preview stack (`createDefaultPreviewRender` -> real Remotion + Chrome) AND loads the single-
// runtime `ui://motion/workbench` HTML inside real Chrome to verify `S`-preview vs `P`-commit.
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { LOCKED_CHROME_VERSION } from "@motion/renderer-canvas/chrome-version-lock";
import {
  MCP_APP_HTML_MIME_TYPE,
  MCP_UI_EXTENSION_ID,
  WORKBENCH_APP_TOOL_NAMES,
  WORKBENCH_RESOURCE_URI,
  assertSingleRuntimeDocument,
} from "@motion/mcp-app";
import { Browser, computeExecutablePath } from "@puppeteer/browsers";
import puppeteer from "puppeteer-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMcpServerRuntime, type McpServerRuntime } from "../../src/index.js";
import type { JsonRpcResponse } from "../../src/server/jsonrpc.js";

const REMOTION_E2E = process.env["REMOTION_E2E"] === "1";
const e2e = REMOTION_E2E ? describe : describe.skip;

const COMPOSITION = { width: 320, height: 240, fps: 25, durationInFrames: 4 } as const;

function resolveChromeExecutable(): string {
  const fromEnv = process.env["MOTION_CHROME_EXECUTABLE_PATH"]?.trim();
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  return computeExecutablePath({
    browser: Browser.CHROME,
    buildId: LOCKED_CHROME_VERSION,
    cacheDir: join(homedir(), ".cache", "puppeteer"),
  });
}

e2e("ACR-MCP-APP-A4 — real Chrome + Remotion Director Style Pack & View acceptance", () => {
  let dataDir = "";
  let rt: McpServerRuntime;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "vm-director-real-"));
    rt = await createMcpServerRuntime({
      dataDir,
      projectComposition: COMPOSITION,
      projectSeed: 11,
    });
  });

  afterEach(async () => {
    await rt.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it(
    "applies sp-02-data-explainer, changes real Remotion preview frame hash on chartType edit, and runs S-preview vs P-commit in real Chrome",
    { timeout: 240_000 },
    async () => {
      await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          capabilities: {
            extensions: { [MCP_UI_EXTENSION_ID]: { mimeTypes: [MCP_APP_HTML_MIME_TYPE] } },
          },
        },
      });

      const createdResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "create_shot", arguments: { durationFrames: 4 } },
      })) as JsonRpcResponse;
      const created = JSON.parse(
        (createdResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
      ) as { result: { shot: { id: string }; headRevisionId: string } };
      const shotId = created.result.shot.id;

      // Apply `sp-02-data-explainer` -> triggers real Remotion preview render!
      const applyResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: WORKBENCH_APP_TOOL_NAMES.applyStylePack,
          arguments: {
            projectId: rt.projectId,
            shotId,
            packId: "sp-02-data-explainer",
            expectedHead: created.result.headRevisionId,
          },
        },
      })) as JsonRpcResponse;
      const applied = JSON.parse(
        (applyResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
      ) as { headRevisionId: string; previewFrameHash: string | null };
      expect(applied.previewFrameHash).toMatch(/^sha256:[0-9a-f]{64}$/);

      // Edit `vcg.chart.animated` `chartType` -> `"line"` -> produces a DIFFERENT real Remotion hash!
      const adjustResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: WORKBENCH_APP_TOOL_NAMES.adjustParameter,
          arguments: {
            projectId: rt.projectId,
            shotId,
            capabilityId: "vcg.chart.animated",
            capabilityParam: "chartType",
            value: "line",
            expectedHead: applied.headRevisionId,
          },
        },
      })) as JsonRpcResponse;
      const adjusted = JSON.parse(
        (adjustResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
      ) as { headRevisionId: string; previewFrameHash: string | null };
      expect(adjusted.previewFrameHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(adjusted.previewFrameHash).not.toBe(applied.previewFrameHash);

      // Export real MP4 via Kinocut (`render` mode="export") and verify `validate` passes D1–D6!
      const exportResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 41,
        method: "tools/call",
        params: {
          name: "render",
          arguments: { targetRef: `shot:${shotId}`, mode: "export" },
        },
      })) as JsonRpcResponse;
      const exported = JSON.parse(
        (exportResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
      ) as { result: { ok: boolean } };
      expect(exported.result.ok).toBe(true);

      const validateResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 42,
        method: "tools/call",
        params: {
          name: "validate",
          arguments: { targetRef: `shot:${shotId}` },
        },
      })) as JsonRpcResponse;
      const validated = JSON.parse(
        (validateResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
      ) as { result: { verdict: string } };
      expect(validated.result.verdict).toBe("pass");

      // Read `ui://motion/workbench` and boot inside real headless Chrome to verify single-runtime UI!
      const readResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 5,
        method: "resources/read",
        params: { uri: WORKBENCH_RESOURCE_URI },
      })) as JsonRpcResponse;
      const html = (readResp.result as { contents: { text: string }[] }).contents[0]!.text;
      assertSingleRuntimeDocument(html);

      const browser = await puppeteer.launch({
        executablePath: resolveChromeExecutable(),
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });
      try {
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: "domcontentloaded" });
        const stats = await page.evaluate(() => {
          const select = document.querySelector<HTMLSelectElement>(
            '[data-inspector-control="chart-type"]',
          );
          if (!select) throw new Error("missing chart-type inspector control");
          // Drag/input event -> S-layer preview only (pCommitCount stays 0).
          select.value = "area";
          select.dispatchEvent(new Event("input", { bubbles: true }));
          const view = (
            window as unknown as {
              __MOTION_MCP_APP_VIEW__: {
                singleRuntime: boolean;
                director: boolean;
                stats: () => { sPreviewCount: number; pCommitCount: number };
              };
            }
          ).__MOTION_MCP_APP_VIEW__;
          const afterInput = view.stats();
          // Release/change event -> P-layer CAS commit incremented!
          select.dispatchEvent(new Event("change", { bubbles: true }));
          const afterChange = view.stats();
          return {
            singleRuntime: view.singleRuntime,
            director: view.director,
            nestedIframes: document.querySelectorAll("iframe").length,
            afterInput,
            afterChange,
          };
        });
        expect(stats.singleRuntime).toBe(true);
        expect(stats.director).toBe(true);
        expect(stats.nestedIframes).toBe(0);
        expect(stats.afterInput).toMatchObject({ sPreviewCount: 1, pCommitCount: 0 });
        expect(stats.afterChange).toMatchObject({ sPreviewCount: 1, pCommitCount: 1 });
      } finally {
        await browser.close();
      }
    },
  );
});
