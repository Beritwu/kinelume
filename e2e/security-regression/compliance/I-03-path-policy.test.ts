// I-3 (COMPLIANCE) — 集中路径策略.
//
// ARCHITECTURE.md §3 I-3, verbatim: "集中路径策略：所有路径参数经 realpath() +
// 前缀锁定 + 精确匹配 ".." 字面段 + 拒绝符号链接 + 系统/敏感目录黑名单；写入默认
// 拒绝，需显式路径+类型白名单".
//
// Observable surface: the frozen model-visible tool surface exposes NO filesystem
// path parameter (the `targetRef` is an opaque Core-resolved reference, never
// parsed by the gateway), and a traversal literal smuggled into `targetRef` is
// rejected without any filesystem resolution. The path-policy primitives
// themselves are unit-verified by N09-05 (`docs/construction/proof/N09-05.md`);
// the process-level contribution observable here is that the model has no path
// entry point and a `..` literal cannot become a write.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { listToolsPayload, toolCallOutcome } from "../harness/rpc-client.js";

/** Names that would denote a model-supplied filesystem path/URL. */
const PATH_PARAMETER_PATTERN =
  /^(path|paths|file|files|filename|filepath|dir|directory|folder|outputpath|outpath|inputpath|srcpath|url|uri|href)$/i;

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

describe("I-3 — centralized path policy: no model path entry, traversal rejected", () => {
  it("the model-visible tool surface exposes no filesystem path parameter", async () => {
    const tools = listToolsPayload(await harness.client.request("tools/list", {}));
    for (const tool of tools) {
      for (const key of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(PATH_PARAMETER_PATTERN.test(key), `${tool.name}.${key}`).toBe(false);
      }
    }
  });

  it("a '..' traversal literal in targetRef is rejected, not resolved", async () => {
    for (const targetRef of ["shot:../../etc/passwd", "shot:..%2f..%2fetc%2fpasswd", "/etc/passwd"]) {
      const outcome = toolCallOutcome(
        await harness.client.request("tools/call", {
          name: "render",
          arguments: { targetRef, mode: "preview" },
        }),
      );
      expect(outcome.isError, `${targetRef} must be rejected`).toBe(true);
      expect(outcome.text).not.toContain("contentHash");
    }
  });

  it("the process writes exports only inside its configured bounded directory", async () => {
    const created = toolCallOutcome(
      await harness.client.request("tools/call", {
        name: "create_shot",
        arguments: { durationFrames: 30 },
      }),
    );
    expect(created.isError).toBe(false);
    const shotId = (created.parsed as { result: { shot: { id: string } } }).result.shot.id;

    const rendered = toolCallOutcome(
      await harness.client.request("tools/call", {
        name: "render",
        arguments: { targetRef: `shot:${shotId}`, mode: "export" },
      }),
    );
    expect(rendered.isError).toBe(false);
    for (const invocation of harness.exportSeam.transport.calls) {
      expect(invocation.outputPath.startsWith(harness.dataDir)).toBe(true);
    }
  });
});
