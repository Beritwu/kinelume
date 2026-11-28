// I-2 (BLOCKING) — Adapter 类型化封顶.
//
// ARCHITECTURE.md §3 I-2, verbatim: "Adapter 类型化封顶：Blender/Manim/FFmpeg
// adapter 只暴露预定义固定函数，禁止代理任意代码入口".
//
// Observable surface: every model-visible tool must declare a closed, typed input
// schema, and a request that tries to smuggle a "proxy arbitrary code" payload
// (an undeclared code/script/command/filter argument) must be rejected by the
// frozen schema before any adapter is reached.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { listToolsPayload, outcomeCode, toolCallOutcome } from "../harness/rpc-client.js";

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

describe("I-2 — adapter typed ceiling: no proxy arbitrary-code entry", () => {
  it("every model-visible tool declares a closed typed object schema", async () => {
    const tools = listToolsPayload(await harness.client.request("tools/list", {}));
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe("object");
      expect(tool.inputSchema.additionalProperties, `${tool.name} must reject undeclared keys`).toBe(
        false,
      );
    }
  });

  it("a code-shaped argument is rejected as invalid-arguments, never executed", async () => {
    const attempts = [
      {
        name: "render",
        arguments: { targetRef: "shot:shot-1", mode: "export", code: "process.exit(1)" },
      },
      {
        name: "camera_move",
        // A shell/filter/script injection attempt on the typed motion tool.
        arguments: { direction: "push", durationFrames: 1, filter_complex: "rm -rf /" },
      },
      {
        name: "create_shot",
        arguments: { durationFrames: 1, script: "require('child_process').exec('id')" },
      },
    ] as const;

    for (const attempt of attempts) {
      const outcome = toolCallOutcome(
        await harness.client.request("tools/call", {
          name: attempt.name,
          arguments: attempt.arguments,
        }),
      );
      expect(outcome.isError, `${attempt.name} code-shaped args`).toBe(true);
      expect(outcomeCode(outcome), `${attempt.name} rejection code`).toBe("invalid-arguments");
    }
  });

  it("an unknown free-payload proxy tool name is rejected (no wildcard pass-through)", async () => {
    for (const name of ["motion.execute", "run", "__proxy__"]) {
      const outcome = toolCallOutcome(
        await harness.client.request("tools/call", { name, arguments: { code: "1" } }),
      );
      expect(outcome.isError, `${name} must be rejected`).toBe(true);
      expect(outcomeCode(outcome), `${name} rejection code`).toBe("unknown-tool");
    }
  });
});
