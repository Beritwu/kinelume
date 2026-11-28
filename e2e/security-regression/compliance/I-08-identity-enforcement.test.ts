// I-8 (COMPLIANCE) — 身份强制.
//
// ARCHITECTURE.md §3 I-8, verbatim: "身份强制：多租户/多会话必须显式校验调用方身份，
// 禁止静默退化为共享匿名桶".
//
// Observable surface: a call that presents an unknown project identity is rejected
// (never silently served the workspace's data), and a call that presents a
// reserved shared/anonymous sentinel (`anonymous`/`default`/`shared`) is rejected
// with a distinct code, so it can never be merged into a shared bucket.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { outcomeCode, toolCallOutcome } from "../harness/rpc-client.js";

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

describe("I-8 — identity enforcement: no silent shared/anonymous bucket", () => {
  it("an unknown project identity is rejected and never served the workspace data", async () => {
    const workspace = toolCallOutcome(
      await harness.client.request("tools/call", { name: "list_shots", arguments: {} }),
    );
    expect(workspace.isError).toBe(false);

    const foreign = toolCallOutcome(
      await harness.client.request("tools/call", {
        name: "list_shots",
        arguments: {},
        _meta: { projectId: "attacker-project" },
      }),
    );
    expect(foreign.isError).toBe(true);
    // Updated by FP01 (ACR-FACTORY-FP01-001 §6.1) with recorded rationale: an
    // unknown project is now `project-not-found`, distinct from the identity
    // failures, instead of being folded into `unauthenticated`.
    expect(outcomeCode(foreign)).toBe("project-not-found");
    expect(foreign.text).not.toContain("shot-");
  });

  it("a reserved shared/anonymous sentinel identity is rejected with anonymous-identity", async () => {
    const created = toolCallOutcome(
      await harness.client.request("tools/call", {
        name: "create_shot",
        arguments: { durationFrames: 30 },
      }),
    );
    expect(created.isError).toBe(false);
    const headRevisionId = (created.parsed as { result: { headRevisionId: string } }).result
      .headRevisionId;
    expect(headRevisionId.length).toBeGreaterThan(0);

    for (const sentinel of ["anonymous", "default", "shared"]) {
      const outcome = toolCallOutcome(
        await harness.client.request("tools/call", {
          name: "list_shots",
          arguments: {},
          _meta: { projectId: sentinel, headRevisionId },
        }),
      );
      expect(outcome.isError, `${sentinel} must not be accepted`).toBe(true);
      expect(outcomeCode(outcome), `${sentinel} rejection code`).toBe("anonymous-identity");
    }
  });
});
