// ACR-MCP-APP-A4 — MCP App Alpha (`Style & Shot Director`) protocol & Core tests.
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PreviewRenderPort } from "@motion/core";
import {
  MCP_APP_HTML_MIME_TYPE,
  MCP_UI_EXTENSION_ID,
  WORKBENCH_APP_TOOL_NAMES,
  WORKBENCH_RESOURCE_URI,
  assertSingleRuntimeDocument,
} from "@motion/mcp-app";
import { afterEach, describe, expect, it } from "vitest";

import type { McpServerRuntime } from "../composition/contract.js";
import { createMcpServerRuntime } from "../composition/root.js";
import type { JsonRpcResponse } from "./jsonrpc.js";
import { modelVisibleToolsListResponse } from "../tools/visibility.js";

const deterministicPreviewRender: PreviewRenderPort = async (request) => {
  const workDirectory = await mkdtemp(join(tmpdir(), "vm-director-prev-"));
  const digest = createHash("sha256")
    .update(
      JSON.stringify({
        shotId: request.shotId,
        revisionId: request.revisionId,
        effects: request.effectInputProps ?? null,
      }),
    )
    .digest("hex");
  return {
    workDirectory,
    output: {
      kind: "frames",
      rendererId: "remotion",
      rendererVersion: "1.0.0",
      preview_mode: request.preview_mode,
      reference_eligible: true,
      diagnostics: [],
      startFrame: 0,
      endFrame: 1,
      frames: [
        {
          frame: 0,
          format: "png",
          contentHash: `sha256:${digest}`,
          diagnostics: [],
        },
      ],
    },
  };
};

describe("ACR-MCP-APP-A4 — capability-gated Director UI resource & Style Pack operations", () => {
  const dirs: string[] = [];
  const runtimes: McpServerRuntime[] = [];

  afterEach(async () => {
    for (const rt of runtimes.splice(0)) {
      await rt.close();
    }
    for (const d of dirs.splice(0)) {
      await rm(d, { recursive: true, force: true });
    }
  });

  async function bootRuntime(): Promise<McpServerRuntime> {
    const dataDir = await mkdtemp(join(tmpdir(), "vm-director-test-"));
    dirs.push(dataDir);
    const rt = await createMcpServerRuntime({
      dataDir,
      projectComposition: { width: 320, height: 240, fps: 30, durationInFrames: 8 },
      previewRender: deterministicPreviewRender,
    });
    runtimes.push(rt);
    return rt;
  }

  it("keeps initialize and tools/list 100% byte-identical for standard model clients (AI-04)", async () => {
    const rt = await bootRuntime();
    const init = (await rt.dispatcher.dispatch({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { capabilities: {} },
    })) as JsonRpcResponse;
    expect(init.result).toEqual({
      protocolVersion: "2024-11-05",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "@motion/mcp-server", version: "0.0.0" },
    });

    const list = (await rt.dispatcher.dispatch({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    })) as JsonRpcResponse;
    expect(list.result).toEqual(modelVisibleToolsListResponse());
  });

  it(
    "negotiates io.modelcontextprotocol/ui, serves ui://motion/workbench with fresh CSP nonces, and executes Style Pack + content.* parameter edits",
    { timeout: 60_000 },
    async () => {
      const rt = await bootRuntime();

      const init = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          capabilities: {
            extensions: {
              [MCP_UI_EXTENSION_ID]: { mimeTypes: [MCP_APP_HTML_MIME_TYPE] },
            },
          },
        },
      })) as JsonRpcResponse;
      const initCaps = (init.result as { capabilities: Record<string, unknown> }).capabilities;
      expect(initCaps["resources"]).toEqual({ listChanged: false });
      expect(initCaps["extensions"]).toEqual({
        [MCP_UI_EXTENSION_ID]: { mimeTypes: [MCP_APP_HTML_MIME_TYPE] },
      });

      const toolsList = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      })) as JsonRpcResponse;
      const tools = (
        toolsList.result as {
          tools: readonly {
            name: string;
            _meta?: { ui?: { visibility?: readonly string[]; resourceUri?: string } };
          }[];
        }
      ).tools;
      const modelVisible = tools.filter(
        (t) => !t._meta?.ui || t._meta.ui.visibility?.includes("model"),
      );
      const appOnly = tools.filter(
        (t) => t._meta?.ui?.visibility?.length === 1 && t._meta.ui.visibility[0] === "app",
      );
      expect(modelVisible).toHaveLength(9);
      expect(appOnly.map((t) => t.name)).toEqual(Object.values(WORKBENCH_APP_TOOL_NAMES));

      // Create a Shot via standard `create_shot` tool.
      const createdResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "create_shot",
          arguments: { durationFrames: 8, order: 0 },
        },
      })) as JsonRpcResponse;
      expect((createdResp.result as { isError?: boolean }).isError).toBeUndefined();
      const createdOutcome = JSON.parse(
        (createdResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
      ) as { result: { shot: { id: string }; headRevisionId: string } };
      const shotId = createdOutcome.result.shot.id;
      let currentHead = createdOutcome.result.headRevisionId;

      // Exercise applying EVERY certified Style Pack (`sp-01`..`sp-16`, ending on `sp-02` for chartType edit below) cleanly.
      const allPacksResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 39,
        method: "tools/call",
        params: {
          name: WORKBENCH_APP_TOOL_NAMES.listStylePacks,
          arguments: { projectId: rt.projectId },
        },
      })) as JsonRpcResponse;
      const listedPacks = JSON.parse(
        (allPacksResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
      ) as { stylePacks: { id: string }[] };
      expect(listedPacks.stylePacks.length).toBe(16);

      const orderedPackIds = [
        ...listedPacks.stylePacks.map((p) => p.id).filter((id) => id !== "sp-02-data-explainer"),
        "sp-02-data-explainer",
      ];
      for (const packId of orderedPackIds) {
        const packResp = (await rt.dispatcher.dispatch({
          jsonrpc: "2.0",
          id: 40,
          method: "tools/call",
          params: {
            name: WORKBENCH_APP_TOOL_NAMES.applyStylePack,
            arguments: {
              projectId: rt.projectId,
              shotId,
              packId,
              expectedHead: currentHead,
            },
          },
        })) as JsonRpcResponse;
        expect((packResp.result as { isError?: boolean }).isError).toBeUndefined();
        const outcome = JSON.parse(
          (packResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
        ) as { headRevisionId: string; appliedCapabilities: string[] };
        expect(outcome.headRevisionId).not.toBe(currentHead);
        expect(outcome.appliedCapabilities.length).toBeGreaterThanOrEqual(2);
        currentHead = outcome.headRevisionId;
      }

      // Discover Style Packs through model-visible `find_recipe` (`11` §5.3).
      const findStyleResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 41,
        method: "tools/call",
        params: {
          name: "find_recipe",
          arguments: { query: "Illustrated Paper" },
        },
      })) as JsonRpcResponse;
      expect((findStyleResp.result as { isError?: boolean }).isError).toBeUndefined();
      const foundRecipes = JSON.parse(
        (findStyleResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
      ) as { result: { recipes: { id: string; category: string }[] } };
      expect(foundRecipes.result.recipes.map((r) => r.id)).toContain("sp-04-illustrated-paper");
      const revAfterApply = currentHead;

      // Adjust `vcg.chart.animated` parameter (`chartType` -> `"line"`) via `ui_adjust_parameter`.
      const adjustResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: WORKBENCH_APP_TOOL_NAMES.adjustParameter,
          arguments: {
            projectId: rt.projectId,
            shotId,
            capabilityId: "vcg.chart.animated",
            capabilityParam: "chartType",
            value: "line",
            expectedHead: revAfterApply,
          },
        },
      })) as JsonRpcResponse;
      expect((adjustResp.result as { isError?: boolean }).isError).toBeUndefined();
      const adjustOutcome = JSON.parse(
        (adjustResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
      ) as { headRevisionId: string; capabilityParam: string };
      expect(adjustOutcome.headRevisionId).not.toBe(revAfterApply);
      expect(adjustOutcome.capabilityParam).toBe("chartType");

      // Also adjust `camera.move` primitive parameter (`amount` -> `0.45`).
      const adjustCamResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 51,
        method: "tools/call",
        params: {
          name: WORKBENCH_APP_TOOL_NAMES.adjustParameter,
          arguments: {
            projectId: rt.projectId,
            shotId,
            capabilityId: "camera.move",
            capabilityParam: "amount",
            value: 0.45,
            expectedHead: adjustOutcome.headRevisionId,
          },
        },
      })) as JsonRpcResponse;
      expect((adjustCamResp.result as { isError?: boolean }).isError).toBeUndefined();
      const adjustCamOutcome = JSON.parse(
        (adjustCamResp.result as { content: { text: string }[] }).content[0]?.text ?? "{}",
      ) as { headRevisionId: string; capabilityParam: string };
      expect(adjustCamOutcome.capabilityParam).toBe("amount");

      // Out-of-domain parameter (`chartType: "radar"`) must fail closed before mutating head.
      const badAdjust = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: WORKBENCH_APP_TOOL_NAMES.adjustParameter,
          arguments: {
            projectId: rt.projectId,
            shotId,
            capabilityId: "vcg.chart.animated",
            capabilityParam: "chartType",
            value: "radar",
            expectedHead: adjustCamOutcome.headRevisionId,
          },
        },
      })) as JsonRpcResponse;
      expect((badAdjust.result as { isError?: boolean }).isError).toBe(true);

      // Read `resources/list` and `resources/read` twice; verify fresh nonces + single runtime.
      const resList = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 7,
        method: "resources/list",
      })) as JsonRpcResponse;
      expect((resList.result as { resources: { uri: string }[] }).resources[0]?.uri).toBe(
        WORKBENCH_RESOURCE_URI,
      );

      const read1 = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 8,
        method: "resources/read",
        params: { uri: WORKBENCH_RESOURCE_URI },
      })) as JsonRpcResponse;
      const read2 = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 9,
        method: "resources/read",
        params: { uri: WORKBENCH_RESOURCE_URI },
      })) as JsonRpcResponse;
      const content1 = (read1.result as { contents: { text: string; mimeType: string }[] })
        .contents[0]!;
      const content2 = (read2.result as { contents: { text: string; mimeType: string }[] })
        .contents[0]!;
      expect(content1.mimeType).toBe(MCP_APP_HTML_MIME_TYPE);
      assertSingleRuntimeDocument(content1.text);
      expect(content1.text).toContain("sp-02-data-explainer");
      expect(content1.text).not.toBe(content2.text); // Fresh cryptographic nonce per read!

      // CAS rollback via `ui_switch_revision` restores `revAfterApply`.
      const rollbackResp = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: WORKBENCH_APP_TOOL_NAMES.switchRevision,
          arguments: {
            projectId: rt.projectId,
            revision: revAfterApply,
            expectedHead: adjustCamOutcome.headRevisionId,
          },
        },
      })) as JsonRpcResponse;
      expect((rollbackResp.result as { isError?: boolean }).isError).toBeUndefined();

      // Defense-in-depth: direct app-only RPC carrying `_meta.caller === "model"` is refused with APP_ONLY_ERROR_CODE.
      const modelDirectRpc = (await rt.dispatcher.dispatch({
        jsonrpc: "2.0",
        id: 11,
        method: "ui/scene-get",
        params: {
          projectId: rt.projectId,
          shotId,
          _meta: { caller: "model" },
        },
      })) as JsonRpcResponse;
      expect(modelDirectRpc.error?.code).toBe(-32010);
    },
  );
});
