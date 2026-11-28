// I-12 (CAPABILITY-CONDITIONAL) — 跨语言边界为进程 + 协议.
//
// ARCHITECTURE.md §3 I-12, verbatim: "跨语言边界为进程 + 协议：优先进程间而非进程内
// FFI；反序列化设资源上限与 schema 校验".
//
// Observable surface: the one FFmpeg call point is a *process* transport
// (`stdio-cli`), not in-process FFI — the production transport descriptor names a
// single executable (`kino`) and carries no host/port/CORS, and the per-call
// invocation carries explicit deserialization limits (timeout + stdout/stderr byte
// ceilings). The deserialization schema/resource caps themselves are unit-verified
// by N04/N09 (`packages/export-ffmpeg/src/quota.ts`).
//
// INTERFACE_QUESTION (recorded in COVERAGE.md): v1 introduces no Rust boundary
// (`ARCHITECTURE.md` §1), so the original Rust sub-clause is not applicable; the
// applicable cross-process boundary is `export-ffmpeg` ↔ kinocut, asserted here.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createStdioKinocutTransport } from "../../../packages/export-ffmpeg/src/index.js";
import { startSecurityHarness, type SecurityHarness } from "../harness/harness.js";
import { toolCallOutcome } from "../harness/rpc-client.js";

let harness: SecurityHarness;

beforeEach(async () => {
  harness = await startSecurityHarness();
});

afterEach(async () => {
  await harness.close();
});

describe("I-12 — the FFmpeg boundary is an out-of-process protocol, not in-process FFI", () => {
  it("the production transport is a stdio process descriptor with no network surface", () => {
    const descriptor = createStdioKinocutTransport({ command: "kino" }).describe();
    expect(descriptor.kind).toBe("stdio-cli");
    expect(descriptor.command).toBe("kino");
    expect(descriptor).not.toHaveProperty("host");
    expect(descriptor).not.toHaveProperty("port");
    expect(descriptor).not.toHaveProperty("cors");
  });

  it("the assembled process routes FFmpeg through one process seam with resource caps", async () => {
    const descriptor = harness.exportSeam.transport.describe();
    expect(["stdio-cli", "in-memory"]).toContain(descriptor.kind);
    expect(descriptor).not.toHaveProperty("host");
    expect(descriptor).not.toHaveProperty("port");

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
    expect(invocation?.timeoutMs).toBeGreaterThan(0);
    expect(invocation?.maxStdoutBytes).toBeGreaterThan(0);
    expect(invocation?.maxStderrBytes).toBeGreaterThan(0);
  });
});
