// N05-04 §10 tests — client request construction, path validation, quotas.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildEditArgv } from "./kinocut-transport.js";
import { ExportError } from "./errors.js";
import { exportViaKinocut } from "./export-kinocut.js";
import type { KinocutTimeline } from "./contracts.js";
import { createInMemoryKinocutTransport } from "../test/helpers/in-memory-transport.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "n05-04-export-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function timelineWith(source: string): KinocutTimeline {
  return {
    width: 64,
    height: 64,
    tracks: [{ type: "video", clips: [{ source }] }],
    export: { format: "mp4", quality: "high" },
  };
}

function successHandler() {
  return (invocation: { outputPath: string }) => {
    writeFileSync(invocation.outputPath, "FAKE-VIDEO-BYTES");
    return {
      stdout: JSON.stringify({
        success: true,
        output_path: invocation.outputPath,
        duration: 1.5,
        resolution: "64x64",
        format: "mp4",
        warnings: ["low bitrate requested"],
        thumbnail_base64: Buffer.from("JPEG-FRAME").toString("base64"),
      }),
    };
  };
}

describe("exportViaKinocut — success path", () => {
  it("returns a receipt-ready result with content-addressed output", async () => {
    const input = join(dir, "in.mp4");
    writeFileSync(input, "SOURCE");
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({ handler: successHandler() });

    const result = await exportViaKinocut(
      { timeline: timelineWith(input), outputSpec: { outputPath: output } },
      { transport, allowedRoots: [dir] },
    );

    expect(result.inputTimelineHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(result.output.path).toBe(output);
    expect(result.output.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(result.output.sizeBytes).toBe("FAKE-VIDEO-BYTES".length);
    expect(result.output.mimeType).toBe("video/mp4");
    expect(result.output.durationSeconds).toBe(1.5);
    expect(result.output.resolution).toBe("64x64");
    expect(result.invocation.operation).toBe("edit");
    expect(result.invocation.kinocutVersion).toBe("1.16.0");
    expect(result.frameEvidence?.encoding).toBe("base64-jpeg");
    expect(result.frameEvidence?.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(result.resourceUsage.timelineBytes).toBeGreaterThan(0);
    expect(result.diagnostics.map((d) => d.code)).toContain("EXPORT_COMPLETED");
    expect(result.diagnostics.map((d) => d.code)).toContain("KINOCUT_WARNING");
    expect(transport.calls).toHaveLength(1);
  });

  it("requests kinocut with a structured argv array, never a shell or filter string", async () => {
    const input = join(dir, "in.mp4");
    writeFileSync(input, "SOURCE");
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({ handler: successHandler() });

    const result = await exportViaKinocut(
      { timeline: timelineWith(input), outputSpec: { outputPath: output } },
      { transport, allowedRoots: [dir] },
    );

    const argv = buildEditArgv(output, "timeline.json");
    expect(Array.isArray(argv)).toBe(true);
    expect(argv).toContain("edit");
    expect(result.invocation.argv).toEqual(expect.any(Array));
    const joined = result.invocation.argv.join(" ");
    expect(joined).not.toContain("|");
    expect(joined).not.toContain("-vf");
    expect(joined).not.toContain("filter");
    expect(result.invocation.command).not.toContain(" ");
    // The invocation carries no shell-like command string field at all.
    expect(result.invocation).not.toHaveProperty("shell");
    expect(result.invocation).not.toHaveProperty("commandLine");
  });

  it("hashes structurally equal timelines identically regardless of key order", async () => {
    const input = join(dir, "in.mp4");
    writeFileSync(input, "SOURCE");
    const output = join(dir, "out.mp4");
    const transport = createInMemoryKinocutTransport({ handler: successHandler() });

    const a = await exportViaKinocut(
      { timeline: timelineWith(input), outputSpec: { outputPath: output } },
      { transport, allowedRoots: [dir] },
    );
    rmSync(output, { force: true });
    const b = await exportViaKinocut(
      {
        timeline: {
          export: { quality: "high", format: "mp4" },
          tracks: [{ clips: [{ source: input }], type: "video" }],
          height: 64,
          width: 64,
        },
        outputSpec: { outputPath: output },
      },
      { transport, allowedRoots: [dir] },
    );
    expect(a.inputTimelineHash).toBe(b.inputTimelineHash);
  });
});

describe("exportViaKinocut — kinocut failure mapping", () => {
  it("maps a wall-clock timeout to KINOCUT_TIMEOUT with an encode diagnostic", async () => {
    const input = join(dir, "in.mp4");
    writeFileSync(input, "SOURCE");
    const transport = createInMemoryKinocutTransport({
      handler: () => ({ timedOut: true, stderr: "still running" }),
    });

    const promise = exportViaKinocut(
      { timeline: timelineWith(input), outputSpec: { outputPath: join(dir, "o.mp4") } },
      { transport, allowedRoots: [dir], timeoutMs: 50 },
    );

    await expect(promise).rejects.toMatchObject({
      code: "KINOCUT_TIMEOUT",
      diagnostic: { phase: "encode", severity: "error" },
    });
  });

  it("maps a non-zero exit to KINOCUT_FAILED", async () => {
    const input = join(dir, "in.mp4");
    writeFileSync(input, "SOURCE");
    const transport = createInMemoryKinocutTransport({
      handler: () => ({ exitCode: 2, stderr: "boom" }),
    });

    const promise = exportViaKinocut(
      { timeline: timelineWith(input), outputSpec: { outputPath: join(dir, "o.mp4") } },
      { transport, allowedRoots: [dir] },
    );

    await expect(promise).rejects.toMatchObject({ code: "KINOCUT_FAILED" });
  });

  it("maps unparsable stdout to KINOCUT_MALFORMED_OUTPUT", async () => {
    const input = join(dir, "in.mp4");
    writeFileSync(input, "SOURCE");
    const transport = createInMemoryKinocutTransport({
      handler: () => ({ stdout: "not json at all" }),
    });

    const promise = exportViaKinocut(
      { timeline: timelineWith(input), outputSpec: { outputPath: join(dir, "o.mp4") } },
      { transport, allowedRoots: [dir] },
    );

    await expect(promise).rejects.toMatchObject({ code: "KINOCUT_MALFORMED_OUTPUT" });
  });

  it("maps a success:false payload to KINOCUT_FAILED", async () => {
    const input = join(dir, "in.mp4");
    writeFileSync(input, "SOURCE");
    const transport = createInMemoryKinocutTransport({
      handler: () => ({
        stdout: JSON.stringify({
          success: false,
          error: { code: "invalid_parameter", message: "bad timeline" },
        }),
      }),
    });

    const promise = exportViaKinocut(
      { timeline: timelineWith(input), outputSpec: { outputPath: join(dir, "o.mp4") } },
      { transport, allowedRoots: [dir] },
    );

    await expect(promise).rejects.toMatchObject({ code: "KINOCUT_FAILED" });
  });
});

describe("exportViaKinocut — path validation (I-3)", () => {
  it("rejects an output path carrying a literal .. segment before calling kinocut", async () => {
    const transport = createInMemoryKinocutTransport();
    const evil = `${dir}${sep}..${sep}evil.mp4`;

    const promise = exportViaKinocut(
      { timeline: { tracks: [] }, outputSpec: { outputPath: evil } },
      { transport, allowedRoots: [dir] },
    );

    await expect(promise).rejects.toMatchObject({ code: "PATH_REJECTED" });
    expect(transport.calls).toHaveLength(0);
  });

  it("rejects a clip source carrying a literal .. segment", async () => {
    const transport = createInMemoryKinocutTransport();
    const evilSource = `${dir}${sep}..${sep}in.mp4`;

    const promise = exportViaKinocut(
      {
        timeline: timelineWith(evilSource),
        outputSpec: { outputPath: join(dir, "o.mp4") },
      },
      { transport, allowedRoots: [dir] },
    );

    await expect(promise).rejects.toMatchObject({ code: "PATH_REJECTED" });
    expect(transport.calls).toHaveLength(0);
  });

  it("rejects an output outside every allowed root", async () => {
    const input = join(dir, "in.mp4");
    writeFileSync(input, "SOURCE");
    const transport = createInMemoryKinocutTransport();

    const promise = exportViaKinocut(
      {
        timeline: timelineWith(input),
        outputSpec: { outputPath: join(tmpdir(), "outside-n05-04.mp4") },
      },
      { transport, allowedRoots: [dir] },
    );

    await expect(promise).rejects.toMatchObject({ code: "PATH_REJECTED" });
    expect(transport.calls).toHaveLength(0);
  });

  it("rejects an output that would overwrite its own input", async () => {
    const input = join(dir, "in.mp4");
    writeFileSync(input, "SOURCE");
    const transport = createInMemoryKinocutTransport();

    const promise = exportViaKinocut(
      { timeline: timelineWith(input), outputSpec: { outputPath: input } },
      { transport, allowedRoots: [dir] },
    );

    await expect(promise).rejects.toMatchObject({ code: "PATH_REJECTED" });
    expect(transport.calls).toHaveLength(0);
  });

  it("rejects a malformed request with INVALID_REQUEST", async () => {
    const transport = createInMemoryKinocutTransport();
    const promise = exportViaKinocut(
      { timeline: { tracks: [] }, outputSpec: { outputPath: "" } },
      { transport, allowedRoots: [dir] },
    );
    await expect(promise).rejects.toBeInstanceOf(ExportError);
    await expect(promise).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  });
});
