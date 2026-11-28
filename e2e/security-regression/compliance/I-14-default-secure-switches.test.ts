// I-14 (COMPLIANCE) — 默认安全开关一律默认开启.
//
// ARCHITECTURE.md §3 I-14, verbatim: "默认安全开关一律默认开启：隔离模式、网络认证、
// 路径白名单不得设计为「默认关闭、用户自愿开启」".
//
// Observable surface: start the assembled process with an EMPTY environment (no
// security configuration at all) and assert the other invariants' observable
// behavior already holds — this is the "default-ness" meta-assertion for
// I-1/I-2/I-3/I-5/I-6, not an independent mechanism.
import { afterEach, describe, expect, it } from "vitest";

import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { listToolsPayload, outcomeCode, toolCallOutcome } from "../harness/rpc-client.js";

const FORBIDDEN_TOOL_NAMES = ["write_arbitrary_js", "execute_blender_code", "execute_manim_code"];

let harness: SecurityHarness | undefined;

afterEach(async () => {
  if (harness !== undefined) {
    await harness.close();
    harness = undefined;
  }
});

describe("I-14 — secure switches are on by default (empty environment)", () => {
  it("defaults to stdio/loopback with the typed, code-free 9-tool surface", async () => {
    harness = await startSecurityHarness({ env: {} });
    const { client, runtime } = harness;

    const binding = runtime.status().binding;
    expect(binding.transport).toBe("stdio");
    expect(binding.host).toBe("127.0.0.1");
    expect(["0.0.0.0", "::", "*"]).not.toContain(binding.host);

    const tools = listToolsPayload(await client.request("tools/list", {}));
    expect(tools).toHaveLength(9);
    const names = tools.map((tool) => tool.name);
    for (const forbidden of FORBIDDEN_TOOL_NAMES) {
      expect(names).not.toContain(forbidden);
    }
    for (const tool of tools) {
      expect(tool._meta?.ui?.visibility, tool.name).toContain("model");
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });

  it("rejects an unauthenticated identity by default (auth is on, not opt-in)", async () => {
    harness = await startSecurityHarness({ env: {} });
    // Updated by FP01 (ACR-FACTORY-FP01-001 §6.1) with recorded rationale: an
    // unknown project is now `project-not-found`, so this default-auth
    // assertion uses a blank identity, which stays `unauthenticated`.
    const outcome = toolCallOutcome(
      await harness.client.request("tools/call", {
        name: "list_shots",
        arguments: {},
        _meta: { projectId: "   " },
      }),
    );
    expect(outcome.isError).toBe(true);
    expect(outcomeCode(outcome)).toBe("unauthenticated");
  });
});
