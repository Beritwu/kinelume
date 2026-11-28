// I-5 (BLOCKING) — IPC/网络默认回环 + 强制认证.
//
// ARCHITECTURE.md §3 I-5, verbatim: "IPC/网络默认回环 + 强制认证：禁 0.0.0.0、
// 禁 CORS *、禁零认证明文 socket".
//
// Observable surface: the assembled process's declared binding (public runtime
// status) and the rejection of an unauthenticated `tools/call`; plus fail-closed
// startup rejection of a non-loopback network transport request.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMcpServerRuntime } from "../../../apps/mcp-server/src/index.js";
import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { outcomeCode, toolCallOutcome } from "../harness/rpc-client.js";

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

async function expectStartupRejected(
  env: Record<string, string>,
  pattern: RegExp,
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "motion-n10-04-reject-"));
  try {
    await expect(createMcpServerRuntime({ dataDir, env })).rejects.toThrow(pattern);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

describe("I-5 — loopback default binding + enforced authentication", () => {
  it("the default start declares a stdio/loopback binding, never 0.0.0.0", () => {
    const binding = harness.runtime.status().binding;
    expect(binding.transport).toBe("stdio");
    expect(binding.host).toBe("127.0.0.1");
    expect(["0.0.0.0", "::", "*"]).not.toContain(binding.host);
  });

  it("a credential-less or unknown-identity call is rejected before dispatch", async () => {
    // Updated by FP01 (ACR-FACTORY-FP01-001 §6.1) with recorded rationale: the
    // two facts are now distinguishable — an unknown project is
    // `project-not-found`, a blank identity stays `unauthenticated`.
    const unknown = toolCallOutcome(
      await harness.client.request("tools/call", {
        name: "list_shots",
        arguments: {},
        _meta: { projectId: "no-such-project" },
      }),
    );
    expect(unknown.isError).toBe(true);
    expect(outcomeCode(unknown)).toBe("project-not-found");
    // No silent fallback to the workspace project's data.
    expect(unknown.text).not.toContain("shot-");

    const blank = toolCallOutcome(
      await harness.client.request("tools/call", {
        name: "list_shots",
        arguments: {},
        _meta: { projectId: "   " },
      }),
    );
    expect(blank.isError).toBe(true);
    expect(outcomeCode(blank)).toBe("unauthenticated");
    expect(blank.text).not.toContain("shot-");
  });

  it("a requested network transport missing loopback/auth is rejected fail-closed", async () => {
    await expectStartupRejected(
      { MOTION_MCP_GATEWAY_TRANSPORT: "network" },
      /loopback|auth token/i,
    );
    await expectStartupRejected(
      {
        MOTION_MCP_GATEWAY_TRANSPORT: "network",
        MOTION_MCP_GATEWAY_HOST: "0.0.0.0",
        MOTION_MCP_GATEWAY_AUTH_TOKEN: "s",
      },
      /0\.0\.0\.0|bind all interfaces/i,
    );
    await expectStartupRejected(
      {
        MOTION_MCP_GATEWAY_TRANSPORT: "network",
        MOTION_MCP_GATEWAY_HOST: "10.0.0.5",
        MOTION_MCP_GATEWAY_AUTH_TOKEN: "s",
      },
      /loopback/i,
    );
  });
});
