// FP48-production-component-wiring — content-layer addressing + write validation.
//
// Authority: docs/construction/VM-FACTORY-001/FP48-production-component-wiring.md
// §6 items 1, 2 and 7, §10 items 6 and 11; ACR-FACTORY-FP48-001 §6 items 2 and 5.
//
// Unit-speed (no Chrome/Remotion/kinocut): it drives the ZERO-ARGUMENT production
// root over stdio MCP and exercises `create_shot`/`update_shot`/`list_shots`, the
// published support matrix and the write-time refusal of an invalid content
// invocation. A render is not required for any assertion here.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createAgentFacade,
  createProjectCommandApi,
  resolveRendererAdapter,
  type AgentFacade,
  type ArtifactProbePort,
  type ExportInvoker,
  type PreviewRenderPort,
  type RendererAdapter,
} from "@motion/core";
import {
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getProjectHead,
  openProjectStore,
  runMigrations,
} from "@motion/project-store";

import {
  createMcpServerRuntime,
  serveStdioJsonRpc,
  type McpServerRuntime,
  type StdioServer,
} from "../../src/index.js";

const COMPOSITION = { width: 320, height: 240, fps: 25, durationInFrames: 8 } as const;
const SHOT_FRAMES = 8;

interface RpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

interface RpcClient {
  readonly input: PassThrough;
  readonly output: PassThrough;
  request(method: string, params?: unknown): Promise<RpcResponse>;
}

function createRpcClient(): RpcClient {
  const input = new PassThrough();
  const output = new PassThrough();
  let buffer = "";
  let nextId = 1;
  const pending = new Map<number, (response: RpcResponse) => void>();
  output.on("data", (chunk: Buffer | string) => {
    buffer += chunk.toString("utf8");
    let index = buffer.indexOf("\n");
    while (index !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (line.trim().length === 0) continue;
      const message = JSON.parse(line) as RpcResponse;
      if (typeof message.id === "number") {
        const resolve = pending.get(message.id);
        if (resolve !== undefined) {
          pending.delete(message.id);
          resolve(message);
        }
      }
    }
  });
  return {
    input,
    output,
    request(method, params) {
      const id = nextId;
      nextId += 1;
      const promise = new Promise<RpcResponse>((resolve) => pending.set(id, resolve));
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return promise;
    },
  };
}

function toolCall(response: RpcResponse): { isError: boolean; text: string; parsed: unknown } {
  const result = response.result as
    | { content: readonly { type: string; text: string }[]; isError?: boolean }
    | undefined;
  const text = result?.content[0]?.text ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { isError: result?.isError === true, text, parsed };
}

let dataDir: string;
let runtime: McpServerRuntime;
let server: StdioServer;
let client: RpcClient;

async function openRuntime(dir: string): Promise<void> {
  const rt = await createMcpServerRuntime({
    dataDir: dir,
    dbPath: join(dir, "store.sqlite"),
    outputDirectory: join(dir, "artifacts"),
    projectComposition: COMPOSITION,
    projectSeed: 7,
  });
  const rpc = createRpcClient();
  const srv = serveStdioJsonRpc({
    dispatcher: rt.dispatcher,
    input: rpc.input,
    output: rpc.output,
  });
  runtime = rt;
  server = srv;
  client = rpc;
}

async function createShot(): Promise<string> {
  const created = toolCall(
    await client.request("tools/call", {
      name: "create_shot",
      arguments: { durationFrames: SHOT_FRAMES },
    }),
  );
  expect(created.isError).toBe(false);
  const parsed = created.parsed as { result: { shot: { id: string } } };
  return parsed.result.shot.id;
}

async function updateCapability(
  shotId: string,
  capability: readonly unknown[],
): Promise<{ isError: boolean; text: string }> {
  const call = toolCall(
    await client.request("tools/call", {
      name: "update_shot",
      arguments: { shotId, patch: { capability } },
    }),
  );
  return { isError: call.isError, text: call.text };
}

async function capabilityCount(shotId: string): Promise<number> {
  const listed = toolCall(await client.request("tools/call", { name: "list_shots", arguments: {} }));
  const parsed = listed.parsed as { result: { shots: readonly { id: string; capability?: readonly unknown[] }[] } };
  const shot = parsed.result.shots.find((s) => s.id === shotId);
  return shot?.capability?.length ?? 0;
}

const VALID_CODE = {
  capabilityId: "content.code",
  version: "1",
  params: { width: 320, height: 180, source: "def f():\n  return 1", language: "python" },
  time: { atFrame: 0, durationInFrames: SHOT_FRAMES },
};

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "fp48-content-"));
});

afterEach(async () => {
  server?.stop();
  await runtime?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("FP48 content-component wiring (no render)", () => {
  it("publishes the six content families in the capability × binding support matrix", async () => {
    await openRuntime(dataDir);
    const pairs = runtime.status().supportMatrix;
    for (const id of [
      "content.code",
      "content.terminal",
      "content.chart",
      "content.architecture",
      "content.image",
      "content.css3d",
    ]) {
      expect(pairs).toContainEqual({ capabilityId: id, bindingId: "remotion" });
    }
    // The two FP07 motion families are still wired.
    expect(pairs).toContainEqual({ capabilityId: "camera.move", bindingId: "remotion" });
    expect(pairs).toContainEqual({ capabilityId: "transition", bindingId: "remotion" });
  });

  it("accepts a valid content invocation and persists it", async () => {
    await openRuntime(dataDir);
    const shotId = await createShot();
    const result = await updateCapability(shotId, [VALID_CODE]);
    expect(result.isError).toBe(false);
    expect(await capabilityCount(shotId)).toBe(1);
  });

  it("refuses an invalid content invocation before persistence, naming the path", async () => {
    await openRuntime(dataDir);
    const cases: readonly { readonly label: string; readonly invocation: unknown; readonly code: string }[] = [
      {
        label: "unknown language",
        invocation: { ...VALID_CODE, params: { ...VALID_CODE.params, language: "brainfuck" } },
        code: "CONTENT_PARAM_UNKNOWN_LANGUAGE",
      },
      {
        label: "oversize text",
        invocation: { ...VALID_CODE, params: { ...VALID_CODE.params, source: "x".repeat(9000) } },
        code: "CONTENT_PARAM_TEXT_TOO_LONG",
      },
      {
        label: "path where a string is not allowed",
        invocation: { ...VALID_CODE, params: { ...VALID_CODE.params, background: "/etc/passwd" } },
        code: "CONTENT_PARAM_PATH",
      },
      {
        label: "version mismatch",
        invocation: { ...VALID_CODE, version: "2" },
        code: "CONTENT_PARAM_UNKNOWN_COMPONENT",
      },
      {
        label: "window outside the shot",
        invocation: { ...VALID_CODE, time: { atFrame: 6, durationInFrames: 8 } },
        code: "CONTENT_PARAM_OUT_OF_RANGE",
      },
      {
        label: "unknown component id",
        invocation: { ...VALID_CODE, capabilityId: "content.bogus" },
        code: "CONTENT_PARAM_UNKNOWN_COMPONENT",
      },
    ];
    for (const testCase of cases) {
      const shotId = await createShot();
      const result = await updateCapability(shotId, [testCase.invocation]);
      expect(result.isError, testCase.label).toBe(true);
      expect(result.text, testCase.label).toContain(testCase.code);
      // Nothing was persisted: the shot still carries zero invocations.
      expect(await capabilityCount(shotId), testCase.label).toBe(0);
    }
  });

  it("refuses a 17th content layer", async () => {
    await openRuntime(dataDir);
    const shotId = await createShot();
    const seventeen = Array.from({ length: 17 }, () => ({ ...VALID_CODE }));
    const result = await updateCapability(shotId, seventeen);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("CONTENT_PARAM_TOO_MANY");
    expect(await capabilityCount(shotId)).toBe(0);
  });
});

/* ---------------------------------- FP48-AUDIT-002: the stale-document guard */

function stubAdapter(rendererId: string): RendererAdapter {
  return resolveRendererAdapter({
    rendererId,
    rendererVersion: "test-1.0.0",
    capabilities: { still: true, range: true, video: false },
    async renderStill() {
      throw new Error("renderStill must not run in the stale-document guard test");
    },
    async renderRange() {
      throw new Error("renderRange must not run in the stale-document guard test");
    },
  });
}

const neverProbe: ArtifactProbePort = async () => {
  throw new Error("artifact probe must not run in the stale-document guard test");
};
const neverExport: ExportInvoker = async () => {
  throw new Error("export invoker must not run in the stale-document guard test");
};
const neverPreview: PreviewRenderPort = async () => {
  throw new Error("preview render must not run in the stale-document guard test");
};

describe("FP48 stale-document guard (FP48-AUDIT-002)", () => {
  it("refuses a content shot bound to a non-host document at preview, export and project export", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fp48-stale-"));
    const casRoot = join(dir, "cas");
    mkdirSync(casRoot, { recursive: true });
    const connection = openProjectStore(join(dir, "store.sqlite"));
    runMigrations(connection);
    try {
      const projectId = "proj-fp48-stale";
      await createProjectCommandApi(connection).createProject({
        id: projectId,
        composition: { ...COMPOSITION },
        seed: 7,
      });

      const documentRegistry = createRendererDocumentRegistry();
      documentRegistry.register({
        rendererId: "remotion",
        kind: "remotion-composition",
        versions: ["1"],
        validate: () => {},
      });
      const documentStore = createRendererDocumentStore(connection, casRoot, documentRegistry);
      const admit = (text: string): string =>
        documentStore.putRendererDocument({
          projectId,
          rendererId: "remotion",
          kind: "remotion-composition",
          version: "1",
          bytes: new TextEncoder().encode(text),
          trustedSource: "host-default-remotion-document",
        }).ref;
      const oldRef = admit("registerRoot(() => null);\n// previous host document\n");
      const newRef = admit("registerRoot(() => null);\n// current host document\n");
      expect(oldRef).not.toBe(newRef);

      // A shot is created while the host document is `oldRef`; the admitted host
      // document then changes to `newRef`, so the shot is stale.
      let admittedRef = oldRef;
      const facade: AgentFacade = createAgentFacade({
        connection,
        adapters: [stubAdapter("remotion")],
        exportInvoker: neverExport,
        outputSpec: { outputPath: join(dir, "out.mp4"), format: "mp4" },
        finalArtifactDirectory: join(dir, "artifacts"),
        toolchainVersion: "node-test",
        artifactProbe: neverProbe,
        previewRender: neverPreview,
        defaultRendererRequirement: { assetForm: "component" },
        defaultRendererBindingFor: () => ({
          rendererId: "remotion",
          document: { kind: "remotion-composition", ref: admittedRef },
        }),
        contentComponentAllowList: new Set(["content.code"]),
        now: () => 0,
      });

      const project = await createProjectCommandApi(connection).listShots({ projectId });
      expect(project).toEqual([]);
      const head = getProjectHead(connection, projectId);
      expect(head).not.toBeNull();
      const ctx = { projectId, headRevisionId: head?.revisionId ?? "" };

      const created = await facade.createShot(ctx, { durationFrames: SHOT_FRAMES });
      const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
      const updated = await facade.updateShot(afterCreate, {
        shotId: created.shot.id,
        patch: { capability: [VALID_CODE] },
      });
      const afterUpdate = { ...ctx, headRevisionId: updated.headRevisionId };

      // The host document advanced after the shot was created.
      admittedRef = newRef;

      const preview = await facade.renderTarget(afterUpdate, {
        targetRef: `shot:${created.shot.id}`,
        mode: "preview",
      });
      expect(preview.ok).toBe(false);
      if (!preview.ok) {
        expect(preview.reason).toBe("content-host-document-required");
      }

      const exported = await facade.renderTarget(afterUpdate, {
        targetRef: `shot:${created.shot.id}`,
        mode: "export",
      });
      expect(exported.ok).toBe(false);
      if (!exported.ok) {
        expect(exported.reason).toBe("content-host-document-required");
      }

      const projectExport = await facade.exportProject?.(afterUpdate);
      expect(projectExport?.ok).toBe(false);
      if (projectExport !== undefined && !projectExport.ok) {
        expect(projectExport.reason).toBe("content-host-document-required");
      }
    } finally {
      connection.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});


