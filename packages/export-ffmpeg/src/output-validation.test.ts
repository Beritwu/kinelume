// N05-04-FIX-01 — "exit-success ⇒ valid artifact" boundary.
//
// Finding: `exportViaKinocut` accepted exit-code 0 responses without requiring
// `success === true`, without checking the reported format against the request,
// and without proving the written bytes are a real, readable media container.
// An empty file or arbitrary non-media bytes were therefore returned as a valid
// content-addressed export artifact (§9/§10/§11 of the node contract).
//
// These tests drive the real public API (`exportViaKinocut`) and assert every
// erroneous-success shape is rejected. The media-container check is delegated to
// kinocut's `info` probe through the transport seam (never a raw ffprobe call,
// per I-13); the in-memory transport scripts both the fake `edit` response and
// the probe response.
import { Buffer } from "node:buffer";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ExportError } from "./errors.js";
import { exportViaKinocut } from "./export-kinocut.js";
import type { KinocutTimeline } from "./contracts.js";
import {
  createInMemoryKinocutTransport,
  invalidProbeStdout,
  VALID_WEBM_PROBE_STDOUT,
} from "../test/helpers/in-memory-transport.js";

let dir: string;
let input: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "n05-04-fix-01-"));
  input = join(dir, "in.mp4");
  writeFileSync(input, "SOURCE");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function timeline(source: string): KinocutTimeline {
  return {
    width: 64,
    height: 64,
    tracks: [{ type: "video", clips: [{ source }] }],
    export: { format: "mp4", quality: "high" },
  };
}

/** An `edit` handler that writes `bytes` and returns a scripted stdout payload. */
function editHandler(bytes: Buffer | string, stdout: unknown) {
  return (invocation: { outputPath: string }) => {
    writeFileSync(invocation.outputPath, bytes);
    return { stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout) };
  };
}

function request(output: string, format?: string) {
  return {
    timeline: timeline(input),
    outputSpec: format === undefined ? { outputPath: output } : { outputPath: output, format },
  };
}

describe("N05-04-FIX-01 — response schema", () => {
  it("rejects a valid-JSON response that omits success:true", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler("NOT-EMPTY", {
        output_path: output,
        duration: 1.5,
        resolution: "64x64",
        format: "mp4",
      }),
    });

    await expect(
      exportViaKinocut(request(output, "mp4"), { transport, allowedRoots: [dir] }),
    ).rejects.toMatchObject({ code: "KINOCUT_MALFORMED_OUTPUT" });
  });

  it("rejects success:true with an unsupported format", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler("NOT-EMPTY", {
        success: true,
        output_path: output,
        format: "exe",
      }),
    });

    await expect(
      exportViaKinocut(request(output, "mp4"), { transport, allowedRoots: [dir] }),
    ).rejects.toMatchObject({ code: "KINOCUT_MALFORMED_OUTPUT" });
  });

  it("rejects success:true whose format disagrees with the requested format", async () => {
    const output = join(dir, "out.webm");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler("NOT-EMPTY", {
        success: true,
        output_path: output,
        format: "mp4",
      }),
    });

    await expect(
      exportViaKinocut(request(output, "webm"), { transport, allowedRoots: [dir] }),
    ).rejects.toMatchObject({ code: "KINOCUT_MALFORMED_OUTPUT" });
  });

  it("rejects success:true whose format disagrees with the output extension", async () => {
    const output = join(dir, "out.webm");
    const noFormatTimeline: KinocutTimeline = {
      width: 64,
      height: 64,
      tracks: [{ type: "video", clips: [{ source: input }] }],
    };
    const transport = createInMemoryKinocutTransport({
      handler: editHandler("NOT-EMPTY", {
        success: true,
        output_path: output,
        format: "mp4",
      }),
    });

    await expect(
      exportViaKinocut(
        { timeline: noFormatTimeline, outputSpec: { outputPath: output } },
        { transport, allowedRoots: [dir] },
      ),
    ).rejects.toMatchObject({ code: "KINOCUT_MALFORMED_OUTPUT" });
  });
});

describe("N05-04-FIX-01 — artifact content", () => {
  it("rejects a zero-byte artifact even when kinocut reports success:true", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler(Buffer.alloc(0), {
        success: true,
        output_path: output,
        format: "mp4",
      }),
    });

    await expect(
      exportViaKinocut(request(output, "mp4"), { transport, allowedRoots: [dir] }),
    ).rejects.toMatchObject({ code: "OUTPUT_EMPTY" });
  });

  it("rejects arbitrary non-media bytes when the authorized probe rejects them", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler("FAKE-VIDEO-BYTES", {
        success: true,
        output_path: output,
        format: "mp4",
      }),
      probeHandler: () => ({ exitCode: 1, stdout: invalidProbeStdout("Not a valid video file") }),
    });

    await expect(
      exportViaKinocut(request(output, "mp4"), { transport, allowedRoots: [dir] }),
    ).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("rejects a truncated/corrupt container when the probe reports no video stream", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler(Buffer.from([0, 0, 0, 24, 102, 116, 121, 112]), {
        success: true,
        output_path: output,
        format: "mp4",
      }),
      probeHandler: () => ({ exitCode: 1, stdout: invalidProbeStdout("No video stream found") }),
    });

    await expect(
      exportViaKinocut(request(output, "mp4"), { transport, allowedRoots: [dir] }),
    ).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("rejects when the probe response itself is malformed", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler("NOT-EMPTY", {
        success: true,
        output_path: output,
        format: "mp4",
      }),
      probeHandler: () => ({ stdout: "not json at all" }),
    });

    await expect(
      exportViaKinocut(request(output, "mp4"), { transport, allowedRoots: [dir] }),
    ).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("fails closed when the probe exits non-zero (external tool failure)", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler("NOT-EMPTY", {
        success: true,
        output_path: output,
        format: "mp4",
      }),
      probeHandler: () => ({ exitCode: 127, stdout: "", stderr: "kino: command not found" }),
    });

    await expect(
      exportViaKinocut(request(output, "mp4"), { transport, allowedRoots: [dir] }),
    ).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });

  it("rejects a container whose real format disagrees with the reported format (format lie)", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler("NOT-EMPTY", {
        success: true,
        output_path: output,
        format: "mp4",
      }),
      probeHandler: () => ({ stdout: VALID_WEBM_PROBE_STDOUT }),
    });

    await expect(
      exportViaKinocut(request(output, "mp4"), { transport, allowedRoots: [dir] }),
    ).rejects.toMatchObject({ code: "OUTPUT_INVALID" });
  });
});

describe("N05-04-FIX-01 — valid artifact and probe boundary", () => {
  it("accepts a valid artifact when the authorized probe confirms the container", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler("REAL-ENOUGH-BYTES", {
        success: true,
        output_path: output,
        duration: 1.5,
        resolution: "64x64",
        format: "mp4",
      }),
    });

    const result = await exportViaKinocut(request(output, "mp4"), {
      transport,
      allowedRoots: [dir],
    });

    expect(result.output.mimeType).toBe("video/mp4");
    expect(result.output.sizeBytes).toBeGreaterThan(0);
    expect(result.output.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(transport.calls).toHaveLength(1);
    expect(transport.probeCalls).toHaveLength(1);
  });

  it("sends the probe through the transport as structured argv, never a shell", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler("REAL-ENOUGH-BYTES", {
        success: true,
        output_path: output,
        format: "mp4",
      }),
    });

    await exportViaKinocut(request(output, "mp4"), { transport, allowedRoots: [dir] });

    expect(transport.probeCalls).toHaveLength(1);
    const call = transport.probeCalls[0]!;
    expect(call.operation).toBe("probe");
    expect(call.inputPath).toBe(output);
    expect(call.timeoutMs).toBeGreaterThan(0);
    expect(call.maxStdoutBytes).toBeGreaterThan(0);
    // No shell-like string is ever constructed around the probe invocation.
    expect(transport.probeCalls[0]).not.toHaveProperty("shell");
    expect(transport.probeCalls[0]).not.toHaveProperty("commandLine");
  });

  it("maps every rejection to a structured ExportError with an encode diagnostic", async () => {
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({
      handler: editHandler(Buffer.alloc(0), {
        success: true,
        output_path: output,
        format: "mp4",
      }),
    });

    const promise = exportViaKinocut(request(output, "mp4"), { transport, allowedRoots: [dir] });
    await expect(promise).rejects.toBeInstanceOf(ExportError);
    await expect(promise).rejects.toMatchObject({
      code: "OUTPUT_EMPTY",
      diagnostic: { phase: "encode", severity: "error" },
    });
  });
});
