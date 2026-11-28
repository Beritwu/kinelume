// FP06-p1-real-e2e-gate — the P1 gate: one real end-to-end run on the
// zero-argument production root with NO injected harness seam.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP06-p1-real-e2e-gate.md §6/§10/§11.
//   - ACR-MF002-01 (N10's seam substitutions are not production proof).
//   - ARCHITECTURE.md §3 I-13 (kinocut is the sole FFmpeg call point) and the
//     P10 rule that harness/test-support evidence is never production proof.
//
// This suite is deliberately UNGATED (node §11: "if any real stack is absent the
// run fails instead of passing"): it drives the real zero-argument composition
// root, which assembles the real Remotion adapter + document-driven
// `createMaterializingRenderStep`, the real stdio kinocut export transport and the
// real FP05 kinocut artifact probe. The only external requirement is the
// environment fact the node records: `KINOCUT_BIN` must point at the supported
// 1.16.1 exact-probe build, and the pinned Chrome for Testing must be installed.
//
// The ordered steps of node §2 run through the MCP gateway entry (`tools/call`
// over stdio JSON-RPC), not the facade directly:
//   create_shot → camera_move → render (mode "export", which renders AND exports
//   the MP4 through kinocut) → validate (the real FP05 exact probe). There is no
//   separate `export` tool on the frozen 9-tool surface; the `render` tool's
//   `export` mode IS the export stage (AI-13).
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";

import { openProjectStore } from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createMcpServerRuntime,
  serveStdioJsonRpc,
  type McpServerRuntime,
  type StdioServer,
} from "../../src/index.js";

// ---------------------------------------------------------------------------
// Environment (node §4/§10): the real stack must be present, fail-closed if not.
// ---------------------------------------------------------------------------

/** The supported kinocut build the FP05 gate pins (version 1.16.1 + exact-probe). */
function requireKinocutBin(): string {
  const bin = process.env["KINOCUT_BIN"]?.trim();
  if (bin === undefined || bin.length === 0) {
    throw new Error(
      "FP06 requires KINOCUT_BIN to point at the supported kinocut 1.16.1 exact-probe build " +
        "(the real stack must be present; a missing stack fails instead of passing).",
    );
  }
  if (!existsSync(bin)) {
    throw new Error(`FP06: KINOCUT_BIN ${JSON.stringify(bin)} does not exist.`);
  }
  return bin;
}

/**
 * The workspace composition of this run. `fps` matches the frame rate the
 * kinocut image-sequence export path emits (its ffmpeg image2 default), so the
 * probed frame rate equals the delivery spec derived from this composition.
 */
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

/** Decode one `tools/call` response into the frozen N08 outcome envelope. */
function toolCall(response: RpcResponse): { isError: boolean; parsed: unknown } {
  const result = resultOf<{
    content: readonly { type: string; text: string }[];
    isError?: boolean;
  }>(response);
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

/** Construct the ZERO-ARGUMENT production root (no adapters/renderStep/injection). */
async function openRuntime(dir: string): Promise<{
  runtime: McpServerRuntime;
  server: StdioServer;
  client: RpcClient;
}> {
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
  return { runtime: rt, server: srv, client: rpc };
}

async function createShot(shotDurationFrames: number): Promise<{
  shotId: string;
  declaredRef: string;
}> {
  const created = toolCall(
    await client.request("tools/call", {
      name: "create_shot",
      arguments: { durationFrames: shotDurationFrames },
    }),
  );
  expect(created.isError).toBe(false);
  const parsed = created.parsed as {
    result: {
      shot: {
        id: string;
        renderer: { rendererId: string; document: { kind: string; ref: string } };
      };
    };
  };
  expect(parsed.result.shot.renderer.rendererId).toBe("remotion");
  expect(parsed.result.shot.renderer.document.kind).toBe("native-composition");
  expect(parsed.result.shot.renderer.document.ref).toMatch(/^sha256:[0-9a-f]{64}$/);
  return { shotId: parsed.result.shot.id, declaredRef: parsed.result.shot.renderer.document.ref };
}

/** Call `render` in export mode and return the unwrapped Core `ExportOutcome`. */
async function renderExport(shotId: string): Promise<unknown> {
  const call = toolCall(
    await client.request("tools/call", {
      name: "render",
      arguments: { targetRef: `shot:${shotId}`, mode: "export" },
    }),
  );
  return (call.parsed as { result: unknown }).result;
}

/** Call `validate` and return the raw outcome envelope plus the unwrapped run. */
async function validateShot(shotId: string): Promise<{ isError: boolean; parsed: unknown }> {
  return toolCall(
    await client.request("tools/call", {
      name: "validate",
      arguments: { targetRef: `shot:${shotId}` },
    }),
  );
}

/** Run the real kinocut exact probe on the published artifact as an oracle. */
function oracleProbe(
  kinocutBin: string,
  artifactPath: string,
): {
  frameCount: number;
  rFrameRate: string;
  width: number;
  height: number;
  codec: string;
  duration: number;
} {
  const result = spawnSync(kinocutBin, ["--format", "json", "info", artifactPath, "--exact"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`oracle probe failed (${result.status}): ${result.stderr}`);
  }
  const parsed = JSON.parse(result.stdout) as {
    success: boolean;
    data: {
      frame_count: number;
      r_frame_rate: string;
      width: number;
      height: number;
      codec: string;
      duration: number;
    };
  };
  expect(parsed.success).toBe(true);
  return {
    frameCount: parsed.data.frame_count,
    rFrameRate: parsed.data.r_frame_rate,
    width: parsed.data.width,
    height: parsed.data.height,
    codec: parsed.data.codec,
    duration: parsed.data.duration,
  };
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "fp06-real-e2e-"));
  ({ runtime, server, client } = await openRuntime(dataDir));
});

afterEach(async () => {
  server.stop();
  await runtime.close();
  rmSync(dataDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Positive: the real ordered chain
// ---------------------------------------------------------------------------

describe("FP06 positive — zero-argument real create_shot → camera_move → render(export) → validate", () => {
  it("publishes a real MP4 whose kinocut-probed facts equal the Shot spec and whose receipt carries the executed document", async () => {
    const kinocutBin = requireKinocutBin();

    // The production root is real: one adapter, a materializing render step, a
    // real kinocut export transport and the real FP05 probe — with no injection.
    const status = runtime.status();
    expect(status.adapterCount).toBe(1);
    expect(status.hasRenderStep).toBe(true);
    expect(status.hasExportInvoker).toBe(true);
    expect(status.hasArtifactProbe).toBe(true);
    expect(status.toolCount).toBe(9);

    // 1. create_shot
    const { shotId, declaredRef } = await createShot(SHOT_DURATION_FRAMES);

    // 2. camera_move (the session selects the current shot)
    const moved = toolCall(
      await client.request("tools/call", {
        name: "camera_move",
        arguments: { direction: "push", durationFrames: SHOT_DURATION_FRAMES },
        _meta: { currentShotId: shotId },
      }),
    );
    expect(moved.isError).toBe(false);

    // 3. render in export mode: real Chrome + real Remotion render + real
    //    kinocut export, atomically published.
    const outcome = (await renderExport(shotId)) as {
      ok: boolean;
      stage?: string;
      reason?: string;
      receipt?: {
        declaredDocumentRef: string;
        executedDocumentRef: string;
        finalArtifact: { path: string; contentHash: string; sizeBytes: number };
        kinocut: { command: string; kinocutVersion: string | null; argv: readonly string[] };
        renderedArtifacts: readonly string[];
      };
    };
    if (!outcome.ok || outcome.receipt === undefined) {
      throw new Error(
        `render(export) failed at ${outcome.stage}: ${outcome.reason}\n${JSON.stringify(outcome)}`,
      );
    }
    expect(outcome.ok).toBe(true);
    const receipt = outcome.receipt;

    // §11: the receipt contains the executed document ref, equal to the declared
    // renderer document ref (FP03's two-fact equality).
    expect(receipt.declaredDocumentRef).toBe(declaredRef);
    expect(receipt.executedDocumentRef).toBe(declaredRef);
    expect(receipt.executedDocumentRef).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(receipt.renderedArtifacts.length).toBe(SHOT_DURATION_FRAMES);
    expect(receipt.finalArtifact.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(receipt.finalArtifact.sizeBytes).toBeGreaterThan(0);
    expect(existsSync(receipt.finalArtifact.path)).toBe(true);
    expect(receipt.kinocut.kinocutVersion).toBe("1.16.1");

    // 4. validate: the real FP05 kinocut exact probe feeds the N06-02 gate.
    const validated = await validateShot(shotId);
    expect(validated.isError).toBe(false);
    const run = (validated.parsed as { result: unknown }).result as {
      verdict: string;
      blockedBy: readonly string[];
      results: readonly {
        checkId: string;
        verdict: string;
        diagnostic: { code: string; message: string };
      }[];
    };
    const byId = new Map(run.results.map((r) => [r.checkId, r]));
    // D1 resolution, D2 frame rate, D3 frame count, D4 codec, D6 duration are
    // fail-closed: each passing proves the measured fact equals the Shot spec.
    for (const id of ["D1", "D2", "D3", "D4", "D6"]) {
      expect(byId.get(id)?.verdict, `${id}: ${byId.get(id)?.diagnostic.message}`).toBe("pass");
    }
    expect(run.verdict).toBe("pass");
    expect(run.blockedBy).toEqual([]);

    // Independent oracle: a second, out-of-product kinocut `info --exact` read
    // of the published bytes, recorded raw for the proof.
    const facts = oracleProbe(kinocutBin, receipt.finalArtifact.path);
    expect(facts.frameCount).toBe(SHOT_DURATION_FRAMES);
    expect(facts.rFrameRate).toBe("25/1");
    expect(facts.width).toBe(COMPOSITION.width);
    expect(facts.height).toBe(COMPOSITION.height);
    expect(facts.codec).toBe("h264");
    expect(Math.abs(facts.duration - SHOT_DURATION_FRAMES / COMPOSITION.fps)).toBeLessThanOrEqual(
      1 / COMPOSITION.fps + 1e-9,
    );

    process.stdout.write(
      `[FP06-E2E] ${JSON.stringify({
        shotId,
        declaredRef,
        executedDocumentRef: receipt.executedDocumentRef,
        finalArtifact: receipt.finalArtifact.contentHash,
        gate: { verdict: run.verdict, blockedBy: run.blockedBy },
        gateNotes: run.results
          .filter((r) => ["D1", "D2", "D3", "D4", "D6"].includes(r.checkId))
          .map((r) => `${r.checkId} ${r.diagnostic.code}: ${r.diagnostic.message}`),
        oracle: facts,
        kinocut: receipt.kinocut.kinocutVersion,
      })}\n`,
    );
  }, 900_000);
});

// ---------------------------------------------------------------------------
// Negative A: the declared document removed from CAS → render refused fail-closed
// ---------------------------------------------------------------------------

describe("FP06 negative A — declared renderer document removed from CAS", () => {
  it("refuses the render fail-closed with the FP02 not-found code and publishes nothing", async () => {
    const { shotId, declaredRef } = await createShot(SHOT_DURATION_FRAMES);

    // Delete the admitted document's CAS object (the FP03 deleted-CAS technique).
    const connection = openProjectStore(join(dataDir, "store.sqlite"));
    try {
      const row = connection.db
        .prepare("SELECT fs_relative_path FROM cas_objects WHERE content_hash = ?")
        .get(declaredRef) as { fs_relative_path: string } | undefined;
      expect(row?.fs_relative_path).toBeTruthy();
      rmSync(join(dataDir, "cas", row?.fs_relative_path ?? ""), { force: true });
    } finally {
      connection.close();
    }

    const outcome = (await renderExport(shotId)) as {
      ok: boolean;
      stage?: string;
      reason?: string;
    };
    expect(outcome.ok).toBe(false);
    expect(outcome.stage).toBe("render");
    // FP02's structured code passes through unchanged.
    expect(outcome.reason).toBe("not-found");

    // Nothing was published into the final-artifact directory.
    const outputDir = join(dataDir, "artifacts");
    expect(existsSync(outputDir)).toBe(true);
    const published = readdirSync(outputDir).filter((name) => name.endsWith(".mp4"));
    expect(published).toEqual([]);
  }, 120_000);
});

// ---------------------------------------------------------------------------
// Negative B: kinocut pointed at an invalid binary → validate and export fail closed
// ---------------------------------------------------------------------------

describe("FP06 negative B — kinocut pointed at an invalid binary", () => {
  it("fails the export closed and the probe closed with structured errors", async () => {
    const kinocutBin = requireKinocutBin();

    // First, a real successful export with the valid build so a published
    // artifact exists for the probe to resolve.
    const { shotId } = await createShot(SHOT_DURATION_FRAMES);
    const ok = (await renderExport(shotId)) as { ok: boolean };
    expect(ok.ok).toBe(true);

    // Re-open the SAME workspace with an invalid kinocut binary.
    server.stop();
    await runtime.close();

    const invalidBin = join(dataDir, "not-a-kinocut-binary.exe");
    process.env["KINOCUT_BIN"] = invalidBin;
    try {
      ({ runtime, server, client } = await openRuntime(dataDir));

      // validate: the probe resolves the published artifact, then fails to start
      // the invalid binary → structured fail-closed, no facts.
      const validated = await validateShot(shotId);
      expect(validated.isError).toBe(true);
      expect((validated.parsed as { code?: string }).code).toBe("PROBE_UNAVAILABLE");

      // render(export): the real render succeeds, the real kinocut export cannot
      // start → the export stage fails closed with a structured reason.
      const outcome = (await renderExport(shotId)) as {
        ok: boolean;
        stage?: string;
        reason?: string;
      };
      expect(outcome.ok).toBe(false);
      expect(outcome.stage).toBe("export");
      expect(outcome.reason).toBe("EXPORT_KINOCUT_FAILED");
    } finally {
      process.env["KINOCUT_BIN"] = kinocutBin;
    }
  }, 900_000);
});

// ---------------------------------------------------------------------------
// No-injection self-check (node §8 / §10.4)
// ---------------------------------------------------------------------------

describe("FP06 no-injection self-check", () => {
  it("the proof test source contains no harness adapter/renderStep/invoker or injected probe", () => {
    const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
    expect(
      /createHarness(RenderStep|CanvasAdapter|ExportInvoker|RemotionAdapter)/.test(source),
    ).toBe(false);
    expect(/createStillRender(?:Probe)/.test(source)).toBe(false);
    // No injected artifact probe: the config key is never supplied.
    expect(/artifactProbe\s*:/.test(source)).toBe(false);
    // No injected adapters/renderStep/exportInvoker config keys.
    expect(/(^|[^.\w])adapters\s*:/.test(source)).toBe(false);
    expect(/(^|[^.\w])renderStep\s*:/.test(source)).toBe(false);
    expect(/(^|[^.\w])exportInvoker\s*:/.test(source)).toBe(false);
  });
});
