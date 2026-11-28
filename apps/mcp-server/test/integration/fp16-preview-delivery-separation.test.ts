// FP16-preview-delivery-separation — the real-stack acceptance suite.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP16-preview-delivery-separation.md §10/§11.
//   - ACR-FACTORY-FP16-001 §6 (preview path separate from delivery; preview never
//     published/receipted; mode=export keeps FP06 semantics).
//
// This suite drives the real zero-argument production root (real Chrome + real Remotion for
// preview and export; real kinocut for the export regression). A missing real stack fails
// instead of passing. Preview assertions prove the in-process path produces frames WITHOUT
// the export stage; the export assertion proves the FP06 delivery semantics are unchanged.
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import {
  DEFAULT_PREVIEW_MODE,
  assertPreviewNotDeliverable,
  runPreviewSession,
  type AdapterOutput,
  type ContentHash,
} from "@motion/core";
import { listRevisionHistory, openProjectStore, traceLineage } from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createMcpServerRuntime,
  serveStdioJsonRpc,
  type McpServerRuntime,
  type StdioServer,
} from "../../src/index.js";

// This suite is gated behind `REMOTION_E2E=1` (the run-prompt's real-stack command): it runs
// several real Chrome + Remotion renders side by side with the rest of the workspace's
// real-browser suites, so it is kept out of the default `pnpm run test` to avoid the resource
// contention that flakes the unrelated renderer-canvas timing suites. Run it explicitly:
//   REMOTION_E2E=1 KINOCUT_BIN=<pr599> pnpm --filter @motion/mcp-server exec vitest run test/integration/fp16-preview-delivery-separation.test.ts
const REMOTION_E2E = process.env["REMOTION_E2E"] === "1";
const e2e = REMOTION_E2E ? describe : describe.skip;

// ---------------------------------------------------------------------------
// Environment (node §4): the real stack must be present, fail-closed if not.
// ---------------------------------------------------------------------------

function requireKinocutBin(): string {
  const bin = process.env["KINOCUT_BIN"]?.trim();
  if (bin === undefined || bin.length === 0) {
    throw new Error(
      "FP16 requires KINOCUT_BIN to point at the supported kinocut 1.16.1 exact-probe build " +
        "(the export regression runs the real stack; a missing stack fails instead of passing).",
    );
  }
  if (!existsSync(bin)) {
    throw new Error(`FP16: KINOCUT_BIN ${JSON.stringify(bin)} does not exist.`);
  }
  return bin;
}

// The workspace composition of this run. `fps` matches the frame rate the kinocut
// image-sequence export path emits (its ffmpeg image2 default), mirroring FP06.
const COMPOSITION = { width: 320, height: 240, fps: 25, durationInFrames: 8 } as const;
const SHOT_DURATION_FRAMES = 8;

// ---------------------------------------------------------------------------
// Minimal newline-framed JSON-RPC client over a PassThrough pair (MCP stdio).
// ---------------------------------------------------------------------------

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
      if (line.trim().length === 0) {
        continue;
      }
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
      const promise = new Promise<RpcResponse>((resolve) => {
        pending.set(id, resolve);
      });
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      return promise;
    },
  };
}

function resultOf<T>(response: RpcResponse): T {
  if (response.error !== undefined) {
    throw new Error(`JSON-RPC error ${response.error.code}: ${response.error.message}`);
  }
  return response.result as T;
}

function toolCall(response: RpcResponse): { isError: boolean; parsed: unknown } {
  const result = resultOf<{ content: readonly { type: string; text: string }[]; isError?: boolean }>(
    response,
  );
  const block = result.content[0];
  const text = block?.text ?? "";
  return { isError: result.isError === true, parsed: JSON.parse(text) as unknown };
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

let dataDir: string;
let runtime: McpServerRuntime;
let server: StdioServer;
let client: RpcClient;

async function openRuntime(dir: string): Promise<{
  runtime: McpServerRuntime;
  server: StdioServer;
  client: RpcClient;
}> {
  const rt = await createMcpServerRuntime({
    dataDir: dir,
    dbPath: join(dir, "store.sqlite"),
    outputDirectory: join(dir, "artifacts"),
    previewDirectory: join(dir, "preview"),
    projectComposition: COMPOSITION,
    projectSeed: 7,
  });
  const rpc = createRpcClient();
  const srv = serveStdioJsonRpc({ dispatcher: rt.dispatcher, input: rpc.input, output: rpc.output });
  return { runtime: rt, server: srv, client: rpc };
}

async function createShot(): Promise<{ shotId: string; declaredRef: string }> {
  const created = toolCall(
    await client.request("tools/call", {
      name: "create_shot",
      arguments: { durationFrames: SHOT_DURATION_FRAMES },
    }),
  );
  expect(created.isError).toBe(false);
  const parsed = created.parsed as {
    result: {
      shot: { id: string; renderer: { rendererId: string; document: { kind: string; ref: string } } };
    };
  };
  expect(parsed.result.shot.renderer.rendererId).toBe("remotion");
  return { shotId: parsed.result.shot.id, declaredRef: parsed.result.shot.renderer.document.ref };
}

interface PreviewResult {
  readonly ok: boolean;
  readonly mode?: string;
  readonly preview?: boolean;
  readonly artifactClass?: string;
  readonly reference_eligible?: boolean;
  readonly frameCount?: number;
  readonly frames?: readonly { frame: number; contentHash: string; format: string }[];
  readonly receipt?: unknown;
  readonly stage?: string;
  readonly reason?: string;
}

/** Call `render` in preview mode and return the unwrapped Core `PreviewOutcome`. */
async function renderPreview(shotId: string): Promise<PreviewResult> {
  const call = toolCall(
    await client.request("tools/call", {
      name: "render",
      arguments: { targetRef: `shot:${shotId}`, mode: "preview" },
    }),
  );
  expect(call.isError).toBe(false);
  return (call.parsed as { result: PreviewResult }).result;
}

/** Call `render` in export mode and return the unwrapped Core `ExportOutcome`. */
async function renderExport(shotId: string): Promise<{
  ok: boolean;
  stage?: string;
  reason?: string;
  receipt?: {
    declaredDocumentRef: string;
    executedDocumentRef: string;
    finalArtifact: { path: string };
  };
}> {
  const call = toolCall(
    await client.request("tools/call", {
      name: "render",
      arguments: { targetRef: `shot:${shotId}`, mode: "export" },
    }),
  );
  expect(call.isError).toBe(false);
  return (call.parsed as { result: unknown }).result as never;
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "fp16-preview-"));
  ({ runtime, server, client } = await openRuntime(dataDir));
});

afterEach(async () => {
  server.stop();
  await runtime.close();
  rmSync(dataDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Real preview: frames in-process, deterministic, never a delivery
// ---------------------------------------------------------------------------

e2e("FP16 preview - real frames, no delivery", () => {
  it(
    "renders deterministic frames and produces no receipt, no final artifact and no temp residue",
    async () => {
      const status = runtime.status();
      expect(status.adapterCount).toBe(1);
      expect(status.hasRenderStep).toBe(true);
      expect(status.hasPreviewRender).toBe(true);
      expect(status.toolCount).toBe(9);

      const { shotId } = await createShot();

      const connection = openProjectStore(join(dataDir, "store.sqlite"));
      let revisionsBefore: number;
      try {
        revisionsBefore = listRevisionHistory(connection, runtime.projectId).length;
      } finally {
        connection.close();
      }

      const first = await renderPreview(shotId);
      expect(first.ok).toBe(true);
      expect(first.mode).toBe("preview");
      expect(first.preview).toBe(true);
      expect(first.artifactClass).toBe("preview");
      expect(first.reference_eligible).toBe(false);
      expect(first.receipt).toBeUndefined();
      expect(first.frameCount).toBe(SHOT_DURATION_FRAMES);
      expect(first.frames).toHaveLength(SHOT_DURATION_FRAMES);
      for (const frame of first.frames ?? []) {
        expect(frame.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      }

      // Same seed, same shot: identical frame bytes (deterministic preview).
      const second = await renderPreview(shotId);
      expect(second.ok).toBe(true);
      expect((second.frames ?? []).map((f) => f.contentHash)).toEqual(
        (first.frames ?? []).map((f) => f.contentHash),
      );

      // No delivery: the final-artifact directory has no MP4, provenance has no delivery
      // edge, and no Project revision was created by a preview.
      expect(readdirSync(join(dataDir, "artifacts")).filter((n) => n.endsWith(".mp4"))).toEqual([]);

      const after = openProjectStore(join(dataDir, "store.sqlite"));
      try {
        const edges = traceLineage(after, "shot", shotId, "downstream");
        expect(edges.some((e) => e.toNodeKind === "final_artifact")).toBe(false);
        expect(edges.some((e) => e.toNodeKind === "render_job")).toBe(false);
        expect(listRevisionHistory(after, runtime.projectId).length).toBe(revisionsBefore);
      } finally {
        after.close();
      }

      // The ephemeral preview directory holds no leftover session directory.
      const previewRoot = join(dataDir, "preview");
      expect(existsSync(previewRoot)).toBe(true);
      expect(readdirSync(previewRoot).filter((n) => n.startsWith("session-"))).toEqual([]);

      process.stdout.write(
        `[FP16-E2E] ${JSON.stringify({
          shotId,
          preview: {
            frameCount: first.frameCount,
            firstFrame: first.frames?.[0]?.contentHash,
            secondFrame0: second.frames?.[0]?.contentHash,
            reference_eligible: first.reference_eligible,
            artifactClass: first.artifactClass,
          },
        })}\n`,
      );
    },
    900_000,
  );

  it("refuses a preview anchored to a non-head (stale) revision", async () => {
    const { shotId } = await createShot();
    const staleRevision = "0".repeat(64);
    const outcome = (await runtime.facade.renderTarget(
      { projectId: runtime.projectId, headRevisionId: staleRevision },
      { targetRef: `shot:${shotId}`, mode: "preview" },
    )) as { ok: boolean; mode?: string; stage?: string; reason?: string };
    expect(outcome.ok).toBe(false);
    expect(outcome.mode).toBe("preview");
    expect(outcome.stage).toBe("validate");
    expect(outcome.reason).toBe("PREVIEW_SESSION_REVISION_VIOLATION");
  }, 120_000);

  it("refuses a preview artifact at the publish gate (forced-publish negative)", () => {
    const zeroHash = `sha256:${"0".repeat(64)}` as ContentHash;
    const output: AdapterOutput = {
      kind: "frames",
      rendererId: "remotion",
      rendererVersion: "4.0.533",
      preview_mode: DEFAULT_PREVIEW_MODE,
      reference_eligible: false,
      diagnostics: [],
      startFrame: 0,
      endFrame: 1,
      frames: [{ frame: 0, contentHash: zeroHash, format: "png", diagnostics: [] }],
    };
    const { artifact } = runPreviewSession({
      sessionId: "fp16-forced-publish",
      projectId: runtime.projectId,
      config: { fps: 25, durationInFrames: 8, width: 320, height: 240 },
      seed: 1,
      output,
    });
    let code: string | undefined;
    try {
      assertPreviewNotDeliverable(artifact);
    } catch (error) {
      code = (error as { code?: string }).code;
    }
    expect(code).toBe("PREVIEW_NOT_DELIVERABLE");
  });
});

// ---------------------------------------------------------------------------
// mode=export regression: the FP06 delivery semantics are unchanged
// ---------------------------------------------------------------------------

e2e("FP16 export regression - FP06 semantics preserved", () => {
  it(
    "publishes an MP4 with a receipt whose executed document equals the declared document",
    async () => {
      requireKinocutBin();
      const { shotId, declaredRef } = await createShot();
      const outcome = await renderExport(shotId);
      if (!outcome.ok || outcome.receipt === undefined) {
        throw new Error(`render(export) failed at ${outcome.stage}: ${outcome.reason}`);
      }
      expect(outcome.receipt.executedDocumentRef).toBe(declaredRef);
      expect(outcome.receipt.executedDocumentRef).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(existsSync(outcome.receipt.finalArtifact.path)).toBe(true);
      expect(readdirSync(join(dataDir, "artifacts")).filter((n) => n.endsWith(".mp4"))).toHaveLength(
        1,
      );

      const connection = openProjectStore(join(dataDir, "store.sqlite"));
      try {
        const edges = traceLineage(connection, "shot", shotId, "downstream");
        expect(edges.some((e) => e.toNodeKind === "final_artifact")).toBe(true);
        expect(edges.some((e) => e.toNodeKind === "render_job")).toBe(true);
      } finally {
        connection.close();
      }
    },
    900_000,
  );
});
