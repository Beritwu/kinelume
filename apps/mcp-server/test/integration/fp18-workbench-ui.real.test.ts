// FP18-mcp-app-workbench-ui — the real-stack acceptance suite.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP18-mcp-app-workbench-ui.md §10/§11.
//   - ACR-FACTORY-FP18-001 §6 items 1–4.
//
// This suite drives the REAL zero-argument production root (real Chrome via the N04-07
// locked build + real Remotion for the FP16 preview) and renders the REAL single-iframe
// Workbench View in a real browser. It proves the node §10/§11 facts: a UI parameter
// adjustment creates a NEW Core revision and CHANGES the preview frame hash; a revision
// switch is CAS-guarded; stale heads and out-of-domain parameters are refused; the
// CSP is present; and a closed+reopened View reproduces state solely from Core.
//
// Gated behind `REMOTION_E2E=1` (the run-prompt's real-stack command). Run ALONE:
//   REMOTION_E2E=1 KINOCUT_BIN=<pr599> pnpm --filter @motion/mcp-server exec vitest run test/integration/fp18-workbench-ui.real.test.ts
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { Browser, computeExecutablePath } from "@puppeteer/browsers";
import { LOCKED_CHROME_VERSION } from "@motion/renderer-canvas/chrome-version-lock";
import { listRevisionHistory, openProjectStore } from "@motion/project-store";
import puppeteer from "puppeteer-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  WORKBENCH_OPERATION_METHODS,
  type JsonRpcCallError,
  type SwitchRevisionResult,
  type AdjustParameterResult,
  type WorkbenchProjection,
} from "@motion/mcp-app";

import {
  TOOL_NAMES,
  assembleWorkbenchView,
  createMcpServerRuntime,
  type McpServerRuntime,
} from "../../src/index.js";

const REMOTION_E2E = process.env["REMOTION_E2E"] === "1";
const e2e = REMOTION_E2E ? describe : describe.skip;

const COMPOSITION = { width: 320, height: 240, fps: 25, durationInFrames: 8 } as const;

let dataDir: string;
let runtime: McpServerRuntime;
let requestId: number;

function nextId(): number {
  requestId += 1;
  return requestId;
}

async function callTool(
  name: string,
  args: unknown,
  meta?: Record<string, unknown>,
): Promise<unknown> {
  const response = await runtime.dispatcher.dispatch({
    jsonrpc: "2.0",
    id: nextId(),
    method: "tools/call",
    params: { name, arguments: args, ...(meta !== undefined ? { _meta: meta } : {}) },
  });
  const result = response?.result as
    | { content: readonly { type: string; text: string }[]; isError?: boolean }
    | undefined;
  const text = result?.content[0]?.text ?? "";
  const parsed = JSON.parse(text) as { result: unknown; isError?: boolean };
  if (result?.isError === true || parsed.isError === true) {
    throw new Error(`tool ${name} failed: ${text}`);
  }
  return parsed.result;
}

function workbenchRequest(method: string, params: unknown): Promise<unknown> {
  return runtime.workbench.view.channel.request(method, params);
}

async function refresh(): Promise<WorkbenchProjection> {
  return runtime.workbench.view.refresh(runtime.projectId);
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "fp18-workbench-"));
  requestId = 0;
  runtime = await createMcpServerRuntime({
    dataDir,
    dbPath: join(dataDir, "store.sqlite"),
    outputDirectory: join(dataDir, "artifacts"),
    previewDirectory: join(dataDir, "preview"),
    projectComposition: COMPOSITION,
    projectSeed: 7,
  });
});

afterEach(async () => {
  await runtime.close();
  rmSync(dataDir, { recursive: true, force: true });
});

e2e("FP18 — real app run: projection, revision switch and dynamic adjustment", () => {
  it(
    "switches revision, adjusts a parameter (new revision + changed preview hash) and re-projects from Core",
    async () => {
      // --- the production root is fully wired -------------------------------
      const status = runtime.status();
      expect(status.toolCount).toBe(9);
      expect(status.hasPreviewRender).toBe(true);
      expect(status.hasWorkbench).toBe(true);

      // --- create a shot and give it a camera.move capability ---------------
      const created = (await callTool("create_shot", { durationFrames: 8 })) as {
        shot: { id: string };
        headRevisionId: string;
      };
      const shotId = created.shot.id;
      await callTool("camera_move", { direction: "push", amount: 0.5, durationFrames: 8 }, { currentShotId: shotId });

      const initial = await refresh();
      expect(initial.status.toolCount).toBe(9);
      expect(initial.shots).toHaveLength(1);
      expect(initial.shots[0]?.id).toBe(shotId);
      expect(initial.shots[0]?.capabilityCount).toBe(1);
      expect(initial.revision).toMatch(/^sha256:[0-9a-f]{64}$/);

      // --- render the REAL View document and load it in a real browser ------
      const document = runtime.workbench.view.renderDocument();
      expect(document.cspHeader.name).toBe("Content-Security-Policy");
      expect(document.csp).toContain("connect-src 'self'");
      expect(document.csp).toContain("default-src 'none'");
      expect(document.nestedIframeCount).toBe(0);
      runtime.workbench.view.setProjection(initial);

      const executablePath = computeExecutablePath({
        cacheDir: join(homedir(), ".cache", "puppeteer"),
        browser: Browser.CHROME,
        buildId: LOCKED_CHROME_VERSION,
      });
      expect(existsSync(executablePath), `locked Chrome missing at ${executablePath}`).toBe(true);
      const browser = await puppeteer.launch({ headless: true, executablePath });
      try {
        const page = await browser.newPage();
        await page.setViewport({ width: 960, height: 540 });
        await page.setContent(document.html, { waitUntil: "load" });
        const cspMeta = await page.$eval('meta[http-equiv="Content-Security-Policy"]', (el) =>
          el.getAttribute("content"),
        );
        expect(cspMeta).toContain("connect-src 'self'");
        expect(cspMeta).toContain("default-src 'none'");
        const iframeCount = await page.$$eval("iframe", (nodes) => nodes.length);
        expect(iframeCount).toBe(0);
        const bodyText = await page.evaluate(() => document.body.innerText);
        expect(bodyText).toContain("Status");
        expect(bodyText).toContain("Shots");
        expect(bodyText).toContain("Evidence");
        expect(bodyText).toContain("Findings");
        expect(bodyText).toContain("shot-1");
        const png = (await page.screenshot({ type: "png", clip: { x: 0, y: 0, width: 960, height: 540 } })) as Uint8Array;
        const artifactDir = process.env["FP18_ARTIFACT_DIR"] ?? tmpdir();
        const shotPath = join(artifactDir, "fp18-workbench.png");
        writeFileSync(shotPath, png);
        const shotHash = `sha256:${createHash("sha256").update(png).digest("hex")}`;
        expect(shotHash).toMatch(/^sha256:[0-9a-f]{64}$/);
        process.stdout.write(
          `[FP18-E2E] ${JSON.stringify({ screenshot: { path: shotPath, hash: shotHash, bytes: png.byteLength } })}\n`,
        );
      } finally {
        await browser.close();
      }

      // --- dynamic adjustment creates a NEW revision and CHANGES the hash ---
      const afterPush = (await workbenchRequest(WORKBENCH_OPERATION_METHODS.adjustParameter, {
        projectId: runtime.projectId,
        shotId,
        capabilityParam: "direction",
        value: "orbit",
        expectedHead: initial.revision,
      })) as AdjustParameterResult;
      expect(afterPush.headRevisionId).not.toBe(initial.revision);
      expect(afterPush.previewFrameHash).toMatch(/^sha256:[0-9a-f]{64}$/);

      const afterOrbit = (await workbenchRequest(WORKBENCH_OPERATION_METHODS.adjustParameter, {
        projectId: runtime.projectId,
        shotId,
        capabilityParam: "direction",
        value: "pull",
        expectedHead: afterPush.headRevisionId,
      })) as AdjustParameterResult;
      expect(afterOrbit.headRevisionId).not.toBe(afterPush.headRevisionId);
      expect(afterOrbit.previewFrameHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      // The observable proof: a different adjusted parameter renders different frames.
      expect(afterOrbit.previewFrameHash).not.toBe(afterPush.previewFrameHash);

      // The projection surfaces the new revision and the changed preview hash.
      const projected = await refresh();
      expect(projected.revision).toBe(afterOrbit.headRevisionId);
      expect(projected.preview?.frameContentHash).toBe(afterOrbit.previewFrameHash);

      // Two more revisions were created by the adjustments (never in-place edits).
      const connection = openProjectStore(join(dataDir, "store.sqlite"));
      let revisionCount: number;
      try {
        revisionCount = listRevisionHistory(connection, runtime.projectId).length;
      } finally {
        connection.close();
      }
      expect(revisionCount).toBeGreaterThanOrEqual(3);

      // --- revision switch is CAS-guarded -----------------------------------
      const stale = await workbenchRequest(WORKBENCH_OPERATION_METHODS.switchRevision, {
        projectId: runtime.projectId,
        revision: initial.revision,
        expectedHead: "0".repeat(64),
      }).then(
        () => undefined,
        (error: JsonRpcCallError) => error.operationCode(),
      );
      expect(stale).toBe("stale-revision");

      const reverted = (await workbenchRequest(WORKBENCH_OPERATION_METHODS.switchRevision, {
        projectId: runtime.projectId,
        revision: afterPush.headRevisionId,
        expectedHead: afterOrbit.headRevisionId,
      })) as SwitchRevisionResult;
      expect(reverted.headRevisionId).toBe(afterPush.headRevisionId);
      expect((await refresh()).revision).toBe(afterPush.headRevisionId);

      // --- negative: out-of-domain parameter is refused (FP08 domain) -------
      const outOfDomain = await workbenchRequest(WORKBENCH_OPERATION_METHODS.adjustParameter, {
        projectId: runtime.projectId,
        shotId,
        capabilityParam: "direction",
        value: "sideways",
        expectedHead: afterPush.headRevisionId,
      }).then(
        () => undefined,
        (error: JsonRpcCallError) => error.operationCode(),
      );
      expect(outOfDomain).toBe("out-of-domain-parameter");

      const outOfRange = await workbenchRequest(WORKBENCH_OPERATION_METHODS.adjustParameter, {
        projectId: runtime.projectId,
        shotId,
        capabilityParam: "amount",
        value: 5,
        expectedHead: afterPush.headRevisionId,
      }).then(
        () => undefined,
        (error: JsonRpcCallError) => error.operationCode(),
      );
      expect(outOfRange).toBe("out-of-domain-parameter");

      // --- negative: the View may not supply Core truth (AI-02) -------------
      const viewTruth = await workbenchRequest(WORKBENCH_OPERATION_METHODS.getProjection, {
        projectId: runtime.projectId,
        head: "forged",
      }).then(
        () => undefined,
        (error: JsonRpcCallError) => error.operationCode(),
      );
      expect(viewTruth).toBe("view-supplied-truth");

      // --- closing and reopening the View reproduces state solely from Core --
      const reopened = assembleWorkbenchView({
        dispatcher: runtime.dispatcher,
        toolVocabulary: TOOL_NAMES,
        nonce: randomUUID(),
      });
      const reproduced = await reopened.view.refresh(runtime.projectId);
      expect(reproduced.revision).toBe(reverted.headRevisionId);
      expect(reproduced.shots.map((shot) => shot.id)).toEqual(projected.shots.map((shot) => shot.id));
      expect(reproduced.status.headRevisionId).toBe(reverted.headRevisionId);
      await reopened.view.refresh(runtime.projectId);
      expect(reopened.view.projection()?.revision).toBe(reverted.headRevisionId);

      process.stdout.write(
        `[FP18-E2E] ${JSON.stringify({
          revisions: {
            initial: initial.revision.slice(0, 8),
            afterPush: afterPush.headRevisionId.slice(0, 8),
            afterOrbit: afterOrbit.headRevisionId.slice(0, 8),
          },
          previewHashes: {
            orbit: afterPush.previewFrameHash,
            pull: afterOrbit.previewFrameHash,
            changed: afterPush.previewFrameHash !== afterOrbit.previewFrameHash,
          },
          negatives: { stale, outOfDomain, outOfRange, viewTruth },
        })}\n`,
      );
    },
    900_000,
  );
});
