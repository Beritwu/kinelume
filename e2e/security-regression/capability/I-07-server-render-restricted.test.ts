// I-7 (CAPABILITY-CONDITIONAL) — 服务端渲染模型代码按不可信处理.
//
// ARCHITECTURE.md §3 I-7, verbatim: "服务端渲染模型代码按不可信处理：Remotion/
// HyperFrames 服务端渲染在受限进程/容器中执行，无网络、文件系统限定输出目录".
//
// Observable surface at the process boundary: the model has no way to configure the
// server-side renderer's execution environment. Every tool schema is closed and
// typed; the only renderer knob (`render.renderer`) is a closed enum; and no tool
// exposes a chromium-args / environment / network / proxy / sandbox parameter.
//
// INTERFACE_QUESTION (recorded in COVERAGE.md): the restricted-process environment
// itself (no-network Chromium args, output-directory prefix lock) is enforced
// inside `packages/renderer-remotion` and is not externally observable from the
// MCP tool surface; it is unit-verified by N09-09 §10 Test 2
// (`packages/renderer-remotion/src/restricted-process.test.ts`).
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { listToolsPayload } from "../harness/rpc-client.js";

/** Names that would let a caller configure the renderer's execution environment. */
const RENDERER_ENV_PARAMETER_PATTERN =
  /^(args|argv|env|environment|network|proxy|sandbox|chromium|chromiumargs|executablepath|browserargs|permissions|flags)$/i;

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

describe("I-7 — the model cannot configure the server-side render environment", () => {
  it("no tool exposes a renderer execution-environment parameter", async () => {
    const tools = listToolsPayload(await harness.client.request("tools/list", {}));
    for (const tool of tools) {
      for (const key of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(RENDERER_ENV_PARAMETER_PATTERN.test(key), `${tool.name}.${key}`).toBe(false);
      }
    }
  });

  it("the only renderer knob is a closed CORE enum, not a free command", async () => {
    const tools = listToolsPayload(await harness.client.request("tools/list", {}));
    const render = tools.find((tool) => tool.name === "render");
    expect(render).toBeDefined();
    const renderer = (render?.inputSchema.properties ?? {})["renderer"] as
      | { readonly type?: unknown; readonly enum?: readonly string[] }
      | undefined;
    expect(renderer?.type).toBe("string");
    expect(Array.isArray(renderer?.enum)).toBe(true);
    expect(renderer?.enum?.length).toBeGreaterThan(0);
  });
});
