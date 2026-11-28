// FP04-FIX-01 鈥?image-sequence operation unit contract.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP04-FIX-01-R2.md
// 搂6 items 3-4 and node 搂10 item 6. Everything here injects a fake transport;
// the real frame-exact behaviour is proved in the sibling .integration suite.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  attestExactImageSequence,
  attestExactProbe,
  buildImageSequenceArgv,
  buildEditArgv,
  formatImageSequenceList,
} from "../../src/kinocut-transport.js";
import { exportViaKinocut } from "../../src/export-kinocut.js";
import { sha256OfBuffer, sha256OfText } from "../../src/hash.js";
import type {
  ImageSequenceFrame,
  KinocutImageSequenceInvocation,
  KinocutProbeInvocation,
  KinocutRawResult,
  KinocutTransport,
} from "../../src/contracts.js";

// The exact `--help` surfaces of the two builds (captured 2026-10-19).
const PATCHED_INFO_HELP = [
  "usage: kino info [-h] [--exact] input",
  "",
  "options:",
  "  -h, --help  show this help message and exit",
  "  --exact     Also report the decoded frame count and raw",
  "              r_frame_rate/avg_frame_rate (decodes the whole stream; slower)",
].join("\n");

const PATCHED_IMAGES_HELP = [
  "usage: kino create-from-images [-h] [-f FPS] [--list FILE] [-o OUTPUT]",
  "                               [inputs ...]",
  "",
  "positional arguments:",
  "  inputs                Input image files (alternative to --list)",
  "",
  "options:",
  "  -h, --help            show this help message and exit",
  "  -f FPS, --fps FPS     Frames per second: positive integer, decimal, or",
  "                        rational num/den (default: 30)",
  "  --list FILE           UTF-8 file with one absolute image path per line",
  "                        (alternative to inputs)",
  "  -o OUTPUT, --output OUTPUT",
  "                        Output video file path",
].join("\n");

// Stock 1.16.1 (the build S0 blocked on): no --list, float fps only.
const STOCK_IMAGES_HELP = [
  "usage: kino create-from-images [-h] [-f FPS] [-o OUTPUT]",
  "                               [inputs ...]",
  "options:",
  "  -f FPS, --fps FPS     Frames per second (default: 30)",
  "  -o OUTPUT, --output OUTPUT",
].join("\n");

function frameFor(dir: string, index: number): ImageSequenceFrame {
  return {
    path: join(dir, `frame-${String(index).padStart(5, "0")}.png`),
    contentHash: sha256OfText(`frame-${index}`),
  };
}

interface FakeTransport {
  readonly transport: KinocutTransport;
  readonly calls: KinocutImageSequenceInvocation[];
}

function makeFakeTransport(
  options: { readonly withImageSequence?: boolean; readonly outputFormat?: string } = {},
): FakeTransport {
  const calls: KinocutImageSequenceInvocation[] = [];
  const outputFormat = options.outputFormat ?? "mp4";
  const transport: KinocutTransport = {
    describe: () => ({ kind: "in-memory", command: "fake-kino" }),
    invoke: () => Promise.reject(new Error("edit is not used by this test")),
    extractFrame: () => Promise.reject(new Error("unused")),
    mixAudio: () => Promise.reject(new Error("unused")),
    audioQuality: () => Promise.reject(new Error("unused")),
    audioWaveform: () => Promise.reject(new Error("unused")),
    async probe(invocation: KinocutProbeInvocation): Promise<KinocutRawResult> {
      return {
        command: "fake-kino",
        argv: ["--format", "json", "info", invocation.inputPath],
        kinocutVersion: "1.16.1",
        capabilities: { exactProbe: true, exactImageSequence: true },
        exitCode: 0,
        stdout: JSON.stringify({
          success: true,
          data: { format: "mov,mp4,m4a,3gp,3g2,mj2" },
        }),
        stderr: "",
        timedOut: false,
        stdoutBytes: 0,
        stderrBytes: 0,
        wallClockMs: 1,
      };
    },
    ...(options.withImageSequence === false
      ? {}
      : {
          async imageSequence(
            invocation: KinocutImageSequenceInvocation,
          ): Promise<KinocutRawResult> {
            calls.push(invocation);
            const bytes = Buffer.from("fake-image-sequence-output");
            writeFileSync(invocation.outputPath, bytes);
            return {
              command: "fake-kino",
              argv: ["--format", "json", "create-from-images", "--list", "<list>"],
              kinocutVersion: "1.16.1",
              capabilities: { exactProbe: true, exactImageSequence: true },
              exitCode: 0,
              stdout: JSON.stringify({
                success: true,
                output_path: invocation.outputPath,
                duration: 0.2,
                resolution: "64x64",
                format: outputFormat,
                operation: "create_from_images",
                warnings: [],
                thumbnail_base64: null,
              }),
              stderr: "",
              timedOut: false,
              stdoutBytes: 0,
              stderrBytes: 0,
              wallClockMs: 2,
            };
          },
        }),
  };
  return { transport, calls };
}

describe("FP04-FIX-01 image-sequence argv and list file", () => {
  it("builds a structured argv that carries only the list file, never frame paths", () => {
    const argv = buildImageSequenceArgv("C:\\scratch\\frames.txt", 30, "C:\\out\\seq.mp4");
    expect(argv).toEqual([
      "--format",
      "json",
      "create-from-images",
      "--list",
      "C:\\scratch\\frames.txt",
      "-f",
      "30",
      "-o",
      "C:\\out\\seq.mp4",
    ]);
    expect(argv.some((token) => token.endsWith(".png"))).toBe(false);
  });

  it("keeps the legacy edit argv unchanged", () => {
    expect(buildEditArgv("C:\\out\\seq.mp4", "C:\\scratch\\timeline.json")).toEqual([
      "--format",
      "json",
      "edit",
      "C:\\scratch\\timeline.json",
      "-o",
      "C:\\out\\seq.mp4",
    ]);
  });

  it("writes one absolute path per line in render order", () => {
    const prefix = process.platform === "win32" ? "C:\\frames\\" : "/tmp/frames/";
    const p0 = `${prefix}00000.png`;
    const p1 = `${prefix}00001.png`;
    const p2 = `${prefix}00002.png`;
    const body = formatImageSequenceList([p0, p1, p2]);
    expect(body).toBe(`${p0}\n${p1}\n${p2}\n`);
    expect(body.split("\n")).toHaveLength(4);
  });

  it("refuses a relative path, a line break and an empty list before writing", () => {
    expect(() => formatImageSequenceList(["frames/00000.png"])).toThrowError(/not absolute/);
    expect(() => formatImageSequenceList(["C:\\frames\\a\nb.png"])).toThrowError(/line break/);
    expect(() => formatImageSequenceList([])).toThrowError(/at least one frame/);
  });
});

describe("FP04-FIX-01 supported-build capability attestation", () => {
  it("attests the patched build on its real help text", () => {
    expect(attestExactProbe(PATCHED_INFO_HELP, 0)).toBe(true);
    expect(attestExactImageSequence(PATCHED_IMAGES_HELP, 0)).toBe(true);
  });

  it("refuses the stock 1.16.1 build (same version string, no exact-image-sequence)", () => {
    expect(attestExactImageSequence(STOCK_IMAGES_HELP, 0)).toBe(false);
  });

  it("refuses forged/partial capability surfaces", () => {
    // Only --list, no rational rate form.
    expect(attestExactImageSequence(PATCHED_IMAGES_HELP.replace(/rational num\/den/, ""), 0)).toBe(
      false,
    );
    // Only the rational wording, no list file.
    expect(attestExactImageSequence(PATCHED_IMAGES_HELP.replaceAll("--list", "--images"), 0)).toBe(
      false,
    );
    // The right text from a command that failed to run is not attestation.
    expect(attestExactImageSequence(PATCHED_IMAGES_HELP, 2)).toBe(false);
    expect(attestExactProbe(PATCHED_INFO_HELP, 2)).toBe(false);
  });
});

describe("FP04-FIX-01 image-sequence export refusal and identity", () => {
  it.each([0, -1, 61, 29.97, Number.NaN])("refuses fps %s before any kinocut call", async (fps) => {
    const dir = mkdtempSync(join(tmpdir(), "fp04fix01-unit-"));
    try {
      const frames = [frameFor(dir, 0)];
      writeFileSync(frames[0]!.path, "png");
      const fake = makeFakeTransport();
      await expect(
        exportViaKinocut(
          {
            imageSequence: { frames, fps },
            outputSpec: { outputPath: join(dir, "out.mp4"), format: "mp4" },
          },
          { transport: fake.transport, allowedRoots: [dir], tempDir: dir },
        ),
      ).rejects.toMatchObject({ code: "IMAGE_SEQUENCE_FPS_UNSUPPORTED" });
      expect(fake.calls).toHaveLength(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a frame outside the allowed roots before kinocut runs", async () => {
    const inside = mkdtempSync(join(tmpdir(), "fp04fix01-unit-in-"));
    const outside = mkdtempSync(join(tmpdir(), "fp04fix01-unit-out-"));
    try {
      const frame = join(outside, "frame-00000.png");
      writeFileSync(frame, "png");
      const fake = makeFakeTransport();
      await expect(
        exportViaKinocut(
          {
            imageSequence: {
              frames: [{ path: frame, contentHash: sha256OfText("frame") }],
              fps: 30,
            },
            outputSpec: { outputPath: join(inside, "out.mp4"), format: "mp4" },
          },
          { transport: fake.transport, allowedRoots: [inside], tempDir: inside },
        ),
      ).rejects.toMatchObject({ code: "PATH_REJECTED" });
      expect(fake.calls).toHaveLength(0);
    } finally {
      rmSync(inside, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("records the ordered frame-list identity and the image-sequence operation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fp04fix01-unit-ok-"));
    try {
      const frames = [frameFor(dir, 0), frameFor(dir, 1), frameFor(dir, 2)];
      for (const frame of frames) writeFileSync(frame.path, "png");
      const fake = makeFakeTransport();
      const result = await exportViaKinocut(
        {
          imageSequence: { frames, fps: 30 },
          outputSpec: { outputPath: join(dir, "out.mp4"), format: "mp4" },
        },
        { transport: fake.transport, allowedRoots: [dir], tempDir: dir },
      );

      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0]!.fps).toBe(30);
      expect(fake.calls[0]!.framePaths).toEqual(frames.map((frame) => frame.path));
      expect(result.invocation.operation).toBe("image-sequence");
      expect(result.invocation.timelineHash).toBeUndefined();
      expect(result.invocation.frameListHash).toBe(
        sha256OfText(JSON.stringify(frames.map((frame) => frame.contentHash))),
      );
      expect(result.inputTimelineHash).toBe(result.invocation.frameListHash);
      expect(result.invocation.capabilities?.exactImageSequence).toBe(true);
      expect(result.invocation.patchedSourceSha).toBe("5fd7ce56b993b3ebe1ba4e6658450f8a6a75bc97");
      expect(result.output.contentHash).toBe(
        sha256OfBuffer(Buffer.from("fake-image-sequence-output")),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the transport has no image-sequence operation", async () => {
    const dir = mkdtempSync(join(tmpdir(), "fp04fix01-unit-missing-"));
    try {
      const frame = frameFor(dir, 0);
      writeFileSync(frame.path, "png");
      const fake = makeFakeTransport({ withImageSequence: false });
      await expect(
        exportViaKinocut(
          {
            imageSequence: { frames: [frame], fps: 30 },
            outputSpec: { outputPath: join(dir, "out.mp4"), format: "mp4" },
          },
          { transport: fake.transport, allowedRoots: [dir], tempDir: dir },
        ),
      ).rejects.toMatchObject({ code: "KINOCUT_BUILD_UNSUPPORTED" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
