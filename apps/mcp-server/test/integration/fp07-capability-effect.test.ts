// FP07-capability-effect-seam — the real-stack acceptance test.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP07-capability-effect-seam.md §10/§11.
//   - docs/construction/architecture-changes/ACR-FACTORY-FP07-001.md §6 items
//     1–2 (effect seam + support matrix) and item 4 (derivedInputs in the key).
//
// Env-gated on `REMOTION_E2E=1` (like the FP09/FP10/FP11 suites) because it
// bundles the real composition and drives the real Chrome + Remotion + kinocut
// stack through the ZERO-ARGUMENT production root. It is the P1-style proof that
// a CapabilityInvocation is actually CONSUMED by the render path:
//   - the same document and seed with invocations A, B, C yields frame hashes
//     that differ from the no-invocation baseline AND from each other;
//   - the derived cache key is no longer constant null and reflects the invocation;
//   - an unsupported capability × binding pair fails closed, naming the pair,
//     before any frame is produced.
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import type { EffectModule } from "@motion/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createMcpServerRuntime,
  serveStdioJsonRpc,
  type McpServerRuntime,
  type StdioServer,
} from "../../src/index.js";

const enabled = process.env["REMOTION_E2E"] === "1";

const COMPOSITION = { width: 320, height: 240, fps: 25, durationInFrames: 8 } as const;
const SHOT_DURATION_FRAMES = 8;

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

function resultOf<T>(response: RpcResponse): T {
  if (response.error !== undefined) {
    throw new Error(`JSON-RPC error ${response.error.code}: ${response.error.message}`);
  }
  return response.result as T;
}

function toolCall(response: RpcResponse): { isError: boolean; parsed: unknown } {
  const result = resultOf<{
    content: readonly { type: string; text: string }[];
    isError?: boolean;
  }>(response);
  const text = result.content[0]?.text ?? "";
  return { isError: result.isError === true, parsed: JSON.parse(text) as unknown };
}

interface ReceiptShape {
  readonly renderedArtifacts: readonly string[];
  readonly finalArtifact: { readonly path: string };
  readonly renderer: { readonly derivedCacheKey: string | null };
}

let dataDir: string;
let runtime: McpServerRuntime;
let server: StdioServer;
let client: RpcClient;

async function openRuntime(
  dir: string,
  extra: { readonly effectModules?: readonly EffectModule[] } = {},
): Promise<void> {
  const rt = await createMcpServerRuntime({
    dataDir: dir,
    dbPath: join(dir, "store.sqlite"),
    outputDirectory: join(dir, "artifacts"),
    projectComposition: COMPOSITION,
    projectSeed: 7,
    ...(extra.effectModules !== undefined ? { effectModules: extra.effectModules } : {}),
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
      arguments: { durationFrames: SHOT_DURATION_FRAMES },
    }),
  );
  expect(created.isError).toBe(false);
  const parsed = created.parsed as { result: { shot: { id: string } } };
  return parsed.result.shot.id;
}

async function cameraMove(shotId: string, direction: string, amount?: number): Promise<void> {
  const moved = toolCall(
    await client.request("tools/call", {
      name: "camera_move",
      arguments: {
        direction,
        durationFrames: SHOT_DURATION_FRAMES,
        ...(amount !== undefined ? { amount } : {}),
      },
      _meta: { currentShotId: shotId },
    }),
  );
  expect(moved.isError).toBe(false);
}

async function renderExport(shotId: string): Promise<unknown> {
  const call = toolCall(
    await client.request("tools/call", {
      name: "render",
      arguments: { targetRef: `shot:${shotId}`, mode: "export" },
    }),
  );
  return (call.parsed as { result: unknown }).result;
}

async function renderReceipt(shotId: string): Promise<ReceiptShape> {
  const outcome = (await renderExport(shotId)) as {
    ok: boolean;
    stage?: string;
    reason?: string;
    diagnostics?: readonly { code: string; severity?: string; message: string }[];
    receipt?: ReceiptShape;
  };
  if (!outcome.ok || outcome.receipt === undefined) {
    // Diagnostic output only (no assertion change): the outcome's diagnostics are
    // otherwise dropped, which left the earlier adapter-failed runs without a cause.
    // Codes, stage, counts and scrubbed, length-limited messages only.
    const scrub = (text: string): string =>
      text
        .replace(/[A-Za-z]:[\\/]Users[\\/][^\\/\s"']+/g, "<home>")
        .replace(/[A-Za-z]:[\\/]Temp[\\/]/g, "<tmp>/")
        .replace(/(sk-|Bearer\s+)[A-Za-z0-9._-]{8,}/g, "$1<redacted>")
        .slice(0, 800);
    console.error(
      `[fp07-diag] ${JSON.stringify({
        stage: outcome.stage,
        reason: outcome.reason,
        diagnosticCount: outcome.diagnostics?.length ?? 0,
        diagnostics: (outcome.diagnostics ?? []).map((d) => ({
          code: d.code,
          severity: d.severity,
          message: scrub(d.message),
        })),
      })}`,
    );
    throw new Error(`render(export) failed at ${outcome.stage}: ${outcome.reason}`);
  }
  return outcome.receipt;
}

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "fp07-capability-effect-"));
});

afterEach(async () => {
  server?.stop();
  await runtime?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("FP07 real Chrome + Remotion capability effect seam", () => {
  it("the same document and seed with invocations A/B/C yields distinct frame hashes (baseline included)", async () => {
    await openRuntime(dataDir);
    const status = runtime.status();
    expect(status.adapterCount).toBe(1);
    expect(status.effectModuleCount).toBe(1);
    expect(status.refusedSampleCapabilities).toEqual([]);
    // The published capability × binding support matrix. FP48 (ACR-FACTORY-
    // FP48-001 §6 item 3) extends the FP07 motion families with the six FP37
    // content families, one source of truth from `@motion/core/frame-component`.
    // FP49 (ACR-FACTORY-FP49-001 §6 item 4) appends the ninth pair, the internal
    // `caption.burn-in` component (`NATIVE_MODULE_CAPABILITY_IDS` in
    // `packages/renderer-native/src/host/effect-module.ts`), so the registry lists
    // 2 motion + 6 content + 1 burn-in = 9 pairs, in that order.
    expect(status.supportMatrix).toEqual([
      { capabilityId: "camera.move", bindingId: "remotion" },
      { capabilityId: "transition", bindingId: "remotion" },
      { capabilityId: "content.code", bindingId: "remotion" },
      { capabilityId: "content.terminal", bindingId: "remotion" },
      { capabilityId: "content.chart", bindingId: "remotion" },
      { capabilityId: "content.architecture", bindingId: "remotion" },
      { capabilityId: "content.image", bindingId: "remotion" },
      { capabilityId: "content.css3d", bindingId: "remotion" },
      { capabilityId: "vcg.vector.path-morph", bindingId: "remotion" },
      { capabilityId: "vcg.type.kinetic", bindingId: "remotion" },
      { capabilityId: "vcg.chart.animated", bindingId: "remotion" },
      { capabilityId: "vcg.ui.showcase", bindingId: "remotion" },
      { capabilityId: "vcg.sdf.field2d", bindingId: "remotion" },
      { capabilityId: "vcg.material.glass", bindingId: "remotion" },
      { capabilityId: "vcg.material.liquid-sdf", bindingId: "remotion" },
      { capabilityId: "vcg.post.cinematic-chain", bindingId: "remotion" },
      { capabilityId: "vcg.paper.illustrated", bindingId: "remotion" },
      { capabilityId: "vcg.particle.analytic2d", bindingId: "remotion" },
      { capabilityId: "vcg.water.surface", bindingId: "remotion" },
      { capabilityId: "vcg.material.pbr-surface", bindingId: "remotion" },
      { capabilityId: "vcg.character.rig", bindingId: "remotion" },
      { capabilityId: "vcg.vector.scene", bindingId: "remotion" },
      { capabilityId: "caption.burn-in", bindingId: "remotion" },
    ]);

    // Baseline: a Shot with NO invocation.
    const baseline = await renderReceipt(await createShot());

    // A / B / C: three distinct camera.move invocations.
    const directions = ["push", "pull", "orbit"] as const;
    const renders: ReceiptShape[] = [];
    for (const direction of directions) {
      const shotId = await createShot();
      await cameraMove(shotId, direction);
      renders.push(await renderReceipt(shotId));
    }

    const all = [baseline, ...renders];
    const frameHashes = all.map((receipt) => receipt.renderedArtifacts.join(","));

    // Every pair must be different: the invocation measurably changes output.
    for (let i = 0; i < frameHashes.length; i += 1) {
      for (let j = i + 1; j < frameHashes.length; j += 1) {
        expect(frameHashes[i], `pair ${i}/${j}`).not.toBe(frameHashes[j]);
      }
    }
    // Each render carries the Shot's frame count, as in FP06.
    for (const receipt of all) {
      expect(receipt.renderedArtifacts).toHaveLength(SHOT_DURATION_FRAMES);
    }

    // FP07 §11: the derived cache key is no longer constant null and reflects
    // the invocation: distinct per invocation (and distinct from the baseline).
    const keys = all.map((receipt) => receipt.renderer.derivedCacheKey);
    for (const key of keys) {
      expect(key).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
    for (let i = 0; i < keys.length; i += 1) {
      for (let j = i + 1; j < keys.length; j += 1) {
        expect(keys[i], `derived key ${i}/${j}`).not.toBe(keys[j]);
      }
    }

    // FP51 §6 item 6(b) / §10 test 16 — no-op control. `camera.move push` with
    // `amount: 0` is a GEOMETRIC identity (`scale = 1 + amount*progress = 1`), yet
    // its params still fold into the page hue (`effectCode` reads `params`), so
    // its frame hashes DIFFER from the no-invocation baseline and from the real
    // push. This proves "frame hashes differ" is a PRECONDITION, never evidence
    // of an effect: the hash difference here is produced by the hue fold alone,
    // and the geometric anchor (a push must GROW the subject) is NOT satisfied.
    const noopShot = await createShot();
    await cameraMove(noopShot, "push", 0);
    const noop = await renderReceipt(noopShot);
    const noopHash = noop.renderedArtifacts.join(",");
    expect(noop.renderedArtifacts).toHaveLength(SHOT_DURATION_FRAMES);
    expect(noopHash).not.toBe(baseline.renderedArtifacts.join(","));
    expect(noop.renderer.derivedCacheKey).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(noop.renderer.derivedCacheKey).not.toBe(baseline.renderer.derivedCacheKey);

    process.stdout.write(
      `[FP07-E2E] ${JSON.stringify({
        baselineKey: keys[0],
        abcKeys: keys.slice(1),
        frameHashPrefixes: all.map((r) => r.renderedArtifacts.map((h) => h.slice(7, 15))),
        noopControl: {
          frameHashesDifferFromBaseline: noopHash !== baseline.renderedArtifacts.join(","),
          derivedKeyDiffersFromBaseline:
            noop.renderer.derivedCacheKey !== baseline.renderer.derivedCacheKey,
        },
      })}\n`,
    );
  }, 900_000);

  it("an unsupported capability × binding pair fails closed before any frame, naming the pair", async () => {
    // No effect modules: camera.move is not wired for the remotion binding.
    await openRuntime(dataDir, { effectModules: [] });
    const shotId = await createShot();
    await cameraMove(shotId, "push");

    const outcome = (await renderExport(shotId)) as {
      ok: boolean;
      stage?: string;
      reason?: string;
      diagnostics?: readonly { code: string; message: string }[];
    };
    expect(outcome.ok).toBe(false);
    expect(outcome.stage).toBe("selection");
    expect(outcome.reason).toBe("CAPABILITY_EFFECT_UNSUPPORTED_BINDING");
    const diagnostic = outcome.diagnostics?.find(
      (d) => d.code === "CAPABILITY_EFFECT_UNSUPPORTED_BINDING",
    );
    expect(diagnostic?.message).toContain("camera.move");
    expect(diagnostic?.message).toContain("remotion");

    // Nothing was published into the final-artifact directory.
    const outputDir = join(dataDir, "artifacts");
    expect(existsSync(outputDir)).toBe(true);
    expect(readdirSync(outputDir).filter((name) => name.endsWith(".mp4"))).toEqual([]);
  }, 300_000);
});

// A no-injection self-check: the production path is exercised through the
// zero-argument root, and the only negative case constrains the effect matrix —
// it does not inject an adapter or a render step.
describe("FP07 no-harness self-check", () => {
  it("supplies no injected adapter, render step or export invoker", () => {
    const source = `${openRuntime.toString()}`;
    expect(/adapters\s*:/.test(source)).toBe(false);
    expect(/renderStep\s*:/.test(source)).toBe(false);
    expect(/exportInvoker\s*:/.test(source)).toBe(false);
  });
});
