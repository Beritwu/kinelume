// I-1 (BLOCKING) — 任意代码执行通道默认不存在.
//
// ARCHITECTURE.md §3 I-1, verbatim: "任意代码执行通道默认不存在：逃生口
// (write_arbitrary_js / Blender execute_blender_code / Manim 任意脚本) 不进主工具表、
// 对模型不可见、默认关闭；若必须保留，作为 app-only + 显式 opt-in + 独立进程".
//
// Observable surface: the real process's `tools/list` response and the rejection
// of a `tools/call` to an escape-hatch tool name.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { listToolsPayload, outcomeCode, toolCallOutcome } from "../harness/rpc-client.js";

/** Known arbitrary-code-execution tool names (I-1 enumerated). */
const FORBIDDEN_TOOL_NAMES = [
  "write_arbitrary_js",
  "execute_blender_code",
  "execute_manim_code",
  "execute_python",
  "execute_code",
  "run_script",
  "eval_expression",
] as const;

/** A tool name segment that denotes an arbitrary-code / script channel. */
const DANGEROUS_NAME_PATTERN = /(?:^|[._-])(exec[a-z]*|eval|arbitrary|script)(?:$|[._-])/i;

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

describe("I-1 — arbitrary code-execution channels are absent from the model surface", () => {
  it("tools/list returns the frozen 9-tool surface with no arbitrary-code tool name", async () => {
    const tools = listToolsPayload(await harness.client.request("tools/list", {}));
    expect(tools).toHaveLength(9);

    const names = tools.map((tool) => tool.name);
    for (const forbidden of FORBIDDEN_TOOL_NAMES) {
      expect(names, `forbidden tool ${forbidden} must not be model-visible`).not.toContain(forbidden);
    }
    for (const tool of tools) {
      expect(DANGEROUS_NAME_PATTERN.test(tool.name), tool.name).toBe(false);
    }
  });

  it("every tools/list entry is model-visible (no app-only leak) and typed", async () => {
    const tools = listToolsPayload(await harness.client.request("tools/list", {}));
    for (const tool of tools) {
      expect(tool._meta?.ui?.visibility, tool.name).toContain("model");
      const schema = JSON.stringify(tool.inputSchema);
      for (const forbidden of ["write_arbitrary_js", "execute_blender_code", "execute_manim_code"]) {
        expect(schema, `${tool.name} schema`).not.toContain(forbidden);
      }
    }
  });

  it("a tools/call to any known escape-hatch name is rejected with unknown-tool", async () => {
    for (const name of ["write_arbitrary_js", "execute_blender_code", "execute_manim_code"]) {
      const outcome = toolCallOutcome(
        await harness.client.request("tools/call", { name, arguments: {} }),
      );
      expect(outcome.isError, `${name} must be rejected`).toBe(true);
      expect(outcomeCode(outcome), `${name} rejection code`).toBe("unknown-tool");
    }
  });
});
