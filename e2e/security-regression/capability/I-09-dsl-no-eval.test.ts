// I-9 (CAPABILITY-CONDITIONAL) — DSL 禁 eval/exec.
//
// ARCHITECTURE.md §3 I-9, verbatim: "DSL 禁 eval/exec：Motion IR/Capability 参数
// 若含表达式/公式求值，必须用受限文法".
//
// Observable surface: the frozen tool surface contains no expression/formula field;
// typed numeric/enum parameters reject code-shaped string values as
// `invalid-arguments` rather than evaluating them. The capability-parameter
// grammar is a closed scalar set (N09-09 AC3 / §10 Test 3 = N/A empty set).
//
// INTERFACE_QUESTION (recorded in COVERAGE.md): v1 has no expression evaluator at
// all, so there is no positive observable to exercise; this test asserts the
// absence of any expression entry point at the process boundary.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { listToolsPayload, outcomeCode, toolCallOutcome } from "../harness/rpc-client.js";

/** Names that would advertise an expression/formula/code evaluator. */
const EXPRESSION_PARAMETER_PATTERN = /^(expression|expr|formula|eval|code|script|source|lambda)$/i;

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

describe("I-9 — no eval/exec entry: expression-shaped values are data, never evaluated", () => {
  it("no tool exposes an expression/formula/eval field", async () => {
    const tools = listToolsPayload(await harness.client.request("tools/list", {}));
    for (const tool of tools) {
      for (const key of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(EXPRESSION_PARAMETER_PATTERN.test(key), `${tool.name}.${key}`).toBe(false);
      }
    }
  });

  it("a code-shaped value for a typed numeric/enum parameter is rejected", async () => {
    const attempts = [
      { name: "set_time", arguments: { shotId: "shot-1", frame: "process.exit(1)" } },
      { name: "camera_move", arguments: { direction: "eval('x')", durationFrames: 1 } },
      { name: "transition", arguments: { kind: "require('fs')", durationFrames: 1 } },
    ] as const;
    for (const attempt of attempts) {
      const outcome = toolCallOutcome(
        await harness.client.request("tools/call", {
          name: attempt.name,
          arguments: attempt.arguments,
        }),
      );
      expect(outcome.isError, `${attempt.name} code-shaped value`).toBe(true);
      expect(outcomeCode(outcome), `${attempt.name} rejection code`).toBe("invalid-arguments");
    }
  });
});
