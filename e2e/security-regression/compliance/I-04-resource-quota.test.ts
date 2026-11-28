// I-4 (COMPLIANCE) — 统一资源配额三重防护.
//
// ARCHITECTURE.md §3 I-4, verbatim: "统一资源配额三重防护：字节上限 + 墙钟超时 +
// 进程树完整清理；覆盖 FFmpeg、Python Worker、esbuild 编译、渲染路径".
//
// Observable surface at the process boundary: the one FFmpeg seam receives an
// explicit wall-clock timeout and stdout/stderr byte ceilings per invocation (the
// three protections are carried into the process call), the numeric tool inputs
// are schema-quantized (no unbounded/negative frame domain), and the process
// terminates within a bounded wall-clock time. The tree-kill behavior itself is
// unit-verified by N09-05 (`docs/construction/proof/N09-05.md`) and is not
// externally observable in the deterministic in-memory harness — see COVERAGE.md.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { listToolsPayload, toolCallOutcome } from "../harness/rpc-client.js";

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

describe("I-4 — unified resource quota is carried into the FFmpeg call", () => {
  it("the FFmpeg invocation carries a wall-clock timeout and byte ceilings", async () => {
    const created = toolCallOutcome(
      await harness.client.request("tools/call", {
        name: "create_shot",
        arguments: { durationFrames: 30 },
      }),
    );
    const shotId = (created.parsed as { result: { shot: { id: string } } }).result.shot.id;
    await harness.client.request("tools/call", {
      name: "render",
      arguments: { targetRef: `shot:${shotId}`, mode: "export" },
    });

    const invocation = harness.exportSeam.transport.imageSequenceCalls[0];
    expect(invocation).toBeDefined();
    expect(invocation?.timeoutMs).toBeGreaterThan(0);
    expect(invocation?.maxStdoutBytes).toBeGreaterThan(0);
    expect(invocation?.maxStderrBytes).toBeGreaterThan(0);
  });

  it("the frame-domain count inputs are quantized (explicit minimum, integer)", async () => {
    const tools = listToolsPayload(await harness.client.request("tools/list", {}));
    const cases = [
      { tool: "create_shot", property: "durationFrames" },
      { tool: "camera_move", property: "durationFrames" },
      { tool: "transition", property: "durationFrames" },
      { tool: "set_time", property: "frame" },
    ] as const;
    for (const entry of cases) {
      const tool = tools.find((candidate) => candidate.name === entry.tool);
      const schema = (tool?.inputSchema.properties ?? {})[entry.property] as
        { readonly type?: unknown; readonly minimum?: unknown } | undefined;
      expect(schema?.type, `${entry.tool}.${entry.property}`).toBe("integer");
      expect(typeof schema?.minimum, `${entry.tool}.${entry.property} minimum`).toBe("number");
    }
  });

  it("the process terminates within a bounded wall-clock time", async () => {
    await Promise.race([
      harness.runtime.close(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("runtime.close() did not settle in time")), 5_000),
      ),
    ]);
    expect(harness.runtime.status().closed).toBe(true);
  });
});
