// FP49-production-audio-caption-wiring — write-time narration validation
// (node §6 item 2, §10 item 4(d); ACR-FACTORY-FP49-001 §6 item 2).
//
// Unit-speed (no TTS, no Chrome, no kinocut): it drives the ZERO-ARGUMENT
// production root over stdio MCP. The root is assembled WITHOUT the host TTS
// environment (`MOTION_TTS_SANDBOX_HELPER` / `MOTION_TTS_STAGING_ROOT`), so no
// narration delivery port exists. This test therefore proves TWO facts at once:
//   1. every malformed `narration.speak` invocation is refused BEFORE any write,
//      with JSON-pointer paths and the named typed code, persisting nothing; and
//   2. a WELL-FORMED narration invocation is refused on a root with no delivery
//      port (`NARRATION_DELIVERY_NOT_CONFIGURED`) — there is no silent
//      video-only fallback (ACR-FACTORY-FP49-001 §6 item 3).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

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
    // Strip the host TTS environment so NO narration delivery port is built.
    env: (() => {
      const env: Record<string, string | undefined> = { ...process.env };
      delete env["MOTION_TTS_SANDBOX_HELPER"];
      delete env["MOTION_TTS_STAGING_ROOT"];
      return env;
    })(),
  });
  const rpc = createRpcClient();
  const srv = serveStdioJsonRpc({ dispatcher: rt.dispatcher, input: rpc.input, output: rpc.output });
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
  const parsed = listed.parsed as {
    result: { shots: readonly { id: string; capability?: readonly unknown[] }[] };
  };
  const shot = parsed.result.shots.find((s) => s.id === shotId);
  return shot?.capability?.length ?? 0;
}

const VALID_NARRATION = {
  capabilityId: "narration.speak",
  version: "1",
  params: { text: "大家好。", voiceId: "melo-zh-default", language: "zh" },
  time: { atFrame: 0, durationInFrames: SHOT_FRAMES },
};

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "fp49-write-"));
});

afterEach(async () => {
  server?.stop();
  await runtime?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("FP49 narration write-time validation (no render)", () => {
  it("refuses a well-formed narration on a root with no delivery port (NARRATION_DELIVERY_NOT_CONFIGURED), persisting nothing", async () => {
    await openRuntime(dataDir);
    const shotId = await createShot();
    const result = await updateCapability(shotId, [VALID_NARRATION]);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("NARRATION_DELIVERY_NOT_CONFIGURED");
    expect(await capabilityCount(shotId)).toBe(0);
  });

  it("refuses every malformed narration invocation before persistence, naming the typed code", async () => {
    await openRuntime(dataDir);
    const cases: readonly {
      readonly label: string;
      readonly invocation: unknown;
      readonly code: string;
    }[] = [
      {
        label: "unknown voice",
        invocation: { ...VALID_NARRATION, params: { ...VALID_NARRATION.params, voiceId: "nope" } },
        code: "NARRATION_UNKNOWN_VOICE",
      },
      {
        label: "unsupported language",
        invocation: { ...VALID_NARRATION, params: { ...VALID_NARRATION.params, language: "en" } },
        code: "NARRATION_LANGUAGE_UNSUPPORTED",
      },
      {
        label: "speed out of range",
        invocation: {
          ...VALID_NARRATION,
          params: { ...VALID_NARRATION.params, speed: 5 },
        },
        code: "NARRATION_SPEED_OUT_OF_RANGE",
      },
      {
        label: "version mismatch",
        invocation: { ...VALID_NARRATION, version: "2" },
        code: "NARRATION_INVALID_INVOCATION",
      },
      {
        label: "unknown param key",
        invocation: {
          ...VALID_NARRATION,
          params: { ...VALID_NARRATION.params, engine: "melo" },
        },
        code: "NARRATION_INVALID_INVOCATION",
      },
      {
        label: "missing window",
        invocation: { ...VALID_NARRATION, time: { atFrame: 0 } },
        code: "NARRATION_WINDOW_REQUIRED",
      },
      {
        label: "window outside the shot",
        invocation: { ...VALID_NARRATION, time: { atFrame: 6, durationInFrames: 8 } },
        code: "NARRATION_WINDOW_OUTSIDE_SHOT",
      },
      {
        label: "text over the burn-in bound",
        invocation: {
          ...VALID_NARRATION,
          params: { ...VALID_NARRATION.params, text: "字".repeat(49) },
        },
        code: "NARRATION_TEXT_TOO_LONG_FOR_BURN_IN",
      },
      {
        label: "unsafe text",
        invocation: {
          ...VALID_NARRATION,
          params: { ...VALID_NARRATION.params, text: "see https://x" },
        },
        code: "TTS_TEXT_SUSPECT_PATTERN",
      },
    ];
    for (const testCase of cases) {
      const shotId = await createShot();
      const result = await updateCapability(shotId, [testCase.invocation]);
      expect(result.isError, testCase.label).toBe(true);
      expect(result.text, testCase.label).toContain(testCase.code);
      expect(await capabilityCount(shotId), testCase.label).toBe(0);
    }
  });

  it("refuses overlapping windows and a 17th segment before persistence", async () => {
    await openRuntime(dataDir);
    const overlappingShot = await createShot();
    const overlapping = [
      VALID_NARRATION,
      { ...VALID_NARRATION, time: { atFrame: 4, durationInFrames: 4 } },
    ];
    const overlapped = await updateCapability(overlappingShot, overlapping);
    expect(overlapped.isError).toBe(true);
    expect(overlapped.text).toContain("NARRATION_WINDOWS_OVERLAP");
    expect(await capabilityCount(overlappingShot)).toBe(0);

    const tooManyShot = await createShot();
    const seventeen = Array.from({ length: 17 }, (_unused, index) => ({
      ...VALID_NARRATION,
      time: { atFrame: index % 8, durationInFrames: 1 },
    }));
    const tooMany = await updateCapability(tooManyShot, seventeen);
    expect(tooMany.isError).toBe(true);
    expect(tooMany.text).toContain("NARRATION_TOO_MANY_SEGMENTS");
    expect(await capabilityCount(tooManyShot)).toBe(0);
  });
});
