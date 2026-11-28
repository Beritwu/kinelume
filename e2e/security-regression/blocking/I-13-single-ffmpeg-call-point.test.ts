// I-13 (BLOCKING) — 唯一 FFmpeg 调用点.
//
// ARCHITECTURE.md §3 I-13, verbatim: "唯一 FFmpeg 调用点：FFmpeg 只经 kinocut，
// 禁止第二处 shell/filter 拼接".
//
// Observable surface: the assembled process has exactly one injected FFmpeg
// call-point seam (`ExportInvoker` → `exportViaKinocut` → a process transport). A
// full export reaches it exactly once; no non-export tool reaches it at all; and
// the transport is a structured process-transport descriptor (single command +
// argv, no shell line, no host/port). The repo-wide static absence of a second
// call site is N09-04's unit-level evidence (`docs/construction/proof/N09-04.md`).
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { toolCallOutcome } from "../harness/rpc-client.js";

interface CreateShotResult {
  readonly result: { readonly shot: { readonly id: string }; readonly headRevisionId: string };
}

interface RenderResult {
  readonly result: {
    readonly ok: boolean;
    readonly receipt?: { readonly finalArtifact: { readonly contentHash: string } };
  };
}

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

async function createShot(): Promise<string> {
  const outcome = toolCallOutcome(
    await harness.client.request("tools/call", {
      name: "create_shot",
      arguments: { durationFrames: 30 },
    }),
  );
  expect(outcome.isError).toBe(false);
  return (outcome.parsed as CreateShotResult).result.shot.id;
}

describe("I-13 — single FFmpeg call point at the assembled-process boundary", () => {
  it("a full export reaches the one injected process seam exactly once", async () => {
    const shotId = await createShot();
    const transport = harness.exportSeam.transport;
    const before = transport.imageSequenceCalls.length;

    const rendered = toolCallOutcome(
      await harness.client.request("tools/call", {
        name: "render",
        arguments: { targetRef: `shot:${shotId}`, mode: "export" },
      }),
    );
    expect(rendered.isError).toBe(false);
    const result = (rendered.parsed as RenderResult).result;
    expect(result.ok).toBe(true);
    expect(result.receipt?.finalArtifact.contentHash).toMatch(/^sha256:/);

    // Exactly one FFmpeg (kinocut) invocation for one export, at the single seam.
    expect(transport.imageSequenceCalls).toHaveLength(before + 1);
    expect(transport.calls).toHaveLength(0);
    const invocation = transport.imageSequenceCalls[before];
    expect(invocation?.operation).toBe("image-sequence");
    // Output writes stay inside the process's bounded artifact directory (I-3).
    expect(invocation?.outputPath.startsWith(harness.dataDir)).toBe(true);
  });

  it("no non-export tool reaches the FFmpeg seam", async () => {
    const shotId = await createShot();
    const transport = harness.exportSeam.transport;
    const before = transport.calls.length + transport.imageSequenceCalls.length;

    const calls: readonly { readonly name: string; readonly arguments: unknown }[] = [
      { name: "list_shots", arguments: {} },
      { name: "set_time", arguments: { shotId, frame: 0 } },
      { name: "find_recipe", arguments: { query: "camera" } },
      { name: "camera_move", arguments: { direction: "push", durationFrames: 30 } },
      { name: "validate", arguments: { targetRef: `shot:${shotId}` } },
    ];
    for (const call of calls) {
      await harness.client.request("tools/call", {
        name: call.name,
        arguments: call.arguments,
        _meta: { currentShotId: shotId },
      });
    }

    expect(transport.calls.length + transport.imageSequenceCalls.length).toBe(before);
  });

  it("the export seam is a structured process transport, not a shell/filter string", () => {
    const descriptor = harness.exportSeam.transport.describe();
    expect(descriptor.command).toBe("kino");
    expect(["stdio-cli", "in-memory"]).toContain(descriptor.kind);
    expect(descriptor).not.toHaveProperty("host");
    expect(descriptor).not.toHaveProperty("port");
    expect(descriptor).not.toHaveProperty("shell");
  });
});
