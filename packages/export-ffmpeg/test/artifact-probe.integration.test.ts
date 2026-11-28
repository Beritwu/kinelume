// FP05-kinocut-artifact-probe §10 — REAL kinocut + REAL media (the node's proof).
//
// Gated by `KINOCUT_E2E=1` (same convention as the N05-04 e2e suite) so the
// default regression does not depend on a kinocut/ffmpeg installation. When
// enabled it:
//   - builds real H.264 + AAC MP4s with ffmpeg (media generator, never product
//     code), including a 24000/1001 constant-rate clip and a variable-frame-rate
//     clip;
//   - runs the production factory against the REAL supported kinocut build
//     (`KINOCUT_BIN`), asserting a rational frame rate and the exact decoded
//     frame count against an independent `ffprobe -count_frames` oracle (the
//     oracle is a test-only reference, not a product call site — I-13 holds);
//   - drives every fail-closed branch (zero-byte / truncated / corrupt /
//     audio-only / missing / outside-root / unsupported build) and the I-4
//     timeout + process-tree cleanup.
//
// Env:
//   KINOCUT_E2E=1          enable (required)
//   KINOCUT_BIN            the supported build (version 1.16.1 + --exact)
//   KINOCUT_BIN_NO_EXACT   an optional stock build lacking --exact (negative)
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  PINNED_KINOCUT_VERSION,
  createKinocutArtifactProbe,
  createStdioKinocutTransport,
  type KinocutArtifactProbeOptions,
  type KinocutRawResult,
  type KinocutTransport,
} from "../src/index.js";
// `runBoundedProcess` is deliberately not re-exported from the package root (it
// is a generic arbitrary-process primitive); the package's own tests deep-import
// it, exactly as `quota.test.ts` does.
import { runBoundedProcess } from "../src/quota.js";
import { isProcessAlive } from "./helpers/process-alive.js";

const enabled = process.env.KINOCUT_E2E === "1";
const supportedBin = process.env.KINOCUT_BIN?.trim() ?? "";
const noExactBin = process.env.KINOCUT_BIN_NO_EXACT?.trim() ?? "";

const workDir = mkdtempSync(join(tmpdir(), "fp05-probe-e2e-"));
const cfrPath = join(workDir, "cfr-23976.mp4");
const vfrPath = join(workDir, "vfr.mp4");
const audioOnlyPath = join(workDir, "audio-only.m4a");

function run(bin: string, args: readonly string[], timeoutMs = 120_000) {
  return spawnSync(bin, [...args], { encoding: "buffer", timeout: timeoutMs });
}

function haveFfmpeg(): boolean {
  try {
    const probe = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
    const ffprobe = spawnSync("ffprobe", ["-version"], { encoding: "utf8" });
    return probe.status === 0 && ffprobe.status === 0;
  } catch {
    return false;
  }
}

/** Independent oracle: the decoded video frame count via `ffprobe -count_frames`. */
function oracleFrameCount(path: string): number {
  const result = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-count_frames",
      "-show_entries",
      "stream=nb_read_frames",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      path,
    ],
    { encoding: "utf8" },
  );
  return Number.parseInt(result.stdout.trim(), 10);
}

function buildMedia(): void {
  if (!haveFfmpeg()) {
    throw new Error("ffmpeg/ffprobe are required for the FP05 proof run");
  }
  // 24000/1001 H.264 + AAC.
  const cfr = run("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=1280x720:rate=24000/1001:duration=2",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=2",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    cfrPath,
  ]);
  if (cfr.status !== 0) throw new Error(`ffmpeg cfr failed: ${String(cfr.stderr)}`);
  // Variable-frame-rate: drop 2 of every 3 frames at encode time.
  const vfr = run("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=640x360:rate=30:duration=3",
    "-vf",
    "select='not(mod(n,3))'",
    "-fps_mode",
    "vfr",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    vfrPath,
  ]);
  if (vfr.status !== 0) throw new Error(`ffmpeg vfr failed: ${String(vfr.stderr)}`);
  // Audio-only (no video stream): the audio-only shape the probe must reject.
  const audioOnly = run("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=2",
    "-c:a",
    "aac",
    audioOnlyPath,
  ]);
  if (audioOnly.status !== 0) throw new Error(`ffmpeg audio-only failed: ${String(audioOnly.stderr)}`);
}

const REQUEST_BASE = {
  projectId: "fp05-proof",
  shotId: null,
  expectedSpec: {
    width: 1280,
    height: 720,
    frameRate: { numerator: 24000, denominator: 1001 },
    frameCount: 47,
    video: { codec: "h264" },
    audio: { required: true },
    durationSeconds: 2,
  },
} as const;

function makeProbe(
  command: string,
  resolveArtifactPath: (request: unknown) => string,
  overrides: Partial<KinocutArtifactProbeOptions> = {},
) {
  return createKinocutArtifactProbe(createStdioKinocutTransport({ command, tempDir: workDir }), {
    resolveArtifactPath: resolveArtifactPath as KinocutArtifactProbeOptions["resolveArtifactPath"],
    allowedRoots: [workDir],
    ...overrides,
  });
}

function requestFor(targetRef: string) {
  return { ...REQUEST_BASE, targetRef } as const;
}

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe.skipIf(!enabled || supportedBin === "" || !haveFfmpeg())(
  "FP05 REAL kinocut artifact probe (proof)",
  () => {
    it("measures a rational frame rate and the exact decoded frame count on a 24000/1001 clip", async () => {
      buildMedia();
      const probe = makeProbe(supportedBin, () => cfrPath);
      const result = await probe(requestFor(`artifact:${"0".repeat(64)}`));

      const oracle = oracleFrameCount(cfrPath);
      expect(result.facts.frameCount).toBe(oracle);
      expect(result.facts.frameRate).toEqual({ numerator: 24000, denominator: 1001 });
      expect(result.facts.width).toBe(1280);
      expect(result.facts.height).toBe(720);
      expect(result.facts.video.codec).toBe("h264");
      expect(result.facts.audioTracks.length).toBe(1);
      expect(result.facts.audioTracks[0]?.codec).toBe("aac");
      expect(result.facts.integrity.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(result.renderedArtifactRef.casRef).toBe(result.facts.integrity.contentHash);
      expect(result.renderedArtifactRef.note).toContain(`kinocut=${PINNED_KINOCUT_VERSION}`);
      expect(result.renderedArtifactRef.note).toContain("capability=exact-probe");
      expect(result.renderedArtifactRef.note).toContain("vfr_suspected=false");
      process.stdout.write(
        `[FP05-E2E] cfr frameCount=${result.facts.frameCount} oracle=${oracle} ` +
          `frameRate=${JSON.stringify(result.facts.frameRate)} note=${result.renderedArtifactRef.note}\n`,
      );
    }, 240_000);

    it("measures a variable-frame-rate clip and flags the VFR suspicion", async () => {
      const probe = makeProbe(supportedBin, () => vfrPath);
      const result = await probe(requestFor(`artifact:${"1".repeat(64)}`));

      const oracle = oracleFrameCount(vfrPath);
      expect(result.facts.frameCount).toBe(oracle);
      expect(result.facts.frameRate).not.toBeNull();
      expect(result.renderedArtifactRef.note).toContain("vfr_suspected=true");
      process.stdout.write(
        `[FP05-E2E] vfr frameCount=${result.facts.frameCount} oracle=${oracle} ` +
          `note=${result.renderedArtifactRef.note}\n`,
      );
    }, 240_000);

    it("fails closed on a zero-byte, truncated, corrupt, audio-only, missing or outside-root artifact", async () => {
      const zero = join(workDir, "zero.mp4");
      writeFileSync(zero, Buffer.alloc(0));
      await expect(
        makeProbe(supportedBin, () => zero)(requestFor(`artifact:${"2".repeat(64)}`)),
      ).rejects.toMatchObject({ code: "PROBE_FAILED" });

      const truncated = join(workDir, "truncated.mp4");
      writeFileSync(truncated, readFileSync(cfrPath).subarray(0, 64));
      await expect(
        makeProbe(supportedBin, () => truncated)(requestFor(`artifact:${"3".repeat(64)}`)),
      ).rejects.toMatchObject({ code: "PROBE_FAILED" });

      const corrupt = join(workDir, "corrupt.mp4");
      writeFileSync(corrupt, Buffer.from("THIS-IS-NOT-A-MEDIA-CONTAINER"));
      await expect(
        makeProbe(supportedBin, () => corrupt)(requestFor(`artifact:${"4".repeat(64)}`)),
      ).rejects.toMatchObject({ code: "PROBE_FAILED" });

      // A real audio-only file (no video stream) is the audio-only shape: a
      // structured failure with no video facts, never a fabricated width/codec.
      await expect(
        makeProbe(supportedBin, () => audioOnlyPath)(requestFor(`artifact:${"9".repeat(64)}`)),
      ).rejects.toMatchObject({ code: "PROBE_FAILED" });

      const missing = join(workDir, "missing.mp4");
      await expect(
        makeProbe(supportedBin, () => missing)(requestFor(`artifact:${"5".repeat(64)}`)),
      ).rejects.toMatchObject({ code: "PATH_REJECTED" });

      const outside = mkdtempSync(join(tmpdir(), "fp05-probe-outside-"));
      try {
        const outsideFile = join(outside, "delivery.mp4");
        writeFileSync(outsideFile, readFileSync(cfrPath));
        await expect(
          makeProbe(supportedBin, () => outsideFile)(requestFor(`artifact:${"6".repeat(64)}`)),
        ).rejects.toMatchObject({ code: "PATH_REJECTED" });
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    }, 240_000);

    it.skipIf(noExactBin === "")(
      "fails closed on a stock build that lacks the --exact capability",
      async () => {
        const probe = makeProbe(noExactBin, () => cfrPath);
        await expect(probe(requestFor(`artifact:${"7".repeat(64)}`))).rejects.toMatchObject({
          code: "KINOCUT_BUILD_UNSUPPORTED",
        });
      },
      120_000,
    );

    it("bounds the exact probe: a killed probe leaves no orphaned process-tree child", async () => {
      const pidFile = join(workDir, "grandchild.pid");
      const script = [
        'const { spawn } = require("node:child_process");',
        'const fs = require("node:fs");',
        'const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
        "fs.writeFileSync(process.argv[1], String(gc.pid));",
        "setInterval(() => {}, 1000);",
      ].join("\n");
      const hanging: KinocutTransport = {
        describe: () => ({ kind: "in-memory", command: process.execPath }),
        invoke: () => Promise.reject(new Error("unused")),
        extractFrame: () => Promise.reject(new Error("unused")),
        mixAudio: () => Promise.reject(new Error("unused")),
        audioQuality: () => Promise.reject(new Error("unused")),
        audioWaveform: () => Promise.reject(new Error("unused")),
        async probe(invocation): Promise<KinocutRawResult> {
          const bounded = await runBoundedProcess(process.execPath, ["-e", script, pidFile], {
            timeoutMs: invocation.timeoutMs,
            maxStdoutBytes: invocation.maxStdoutBytes,
            maxStderrBytes: invocation.maxStderrBytes,
          });
          return {
            command: process.execPath,
            argv: [],
            kinocutVersion: PINNED_KINOCUT_VERSION,
            capabilities: { exactProbe: true },
            exitCode: bounded.exitCode,
            stdout: bounded.stdout,
            stderr: bounded.stderr,
            timedOut: bounded.timedOut,
            stdoutBytes: bounded.stdoutBytes,
            stderrBytes: bounded.stderrBytes,
            wallClockMs: bounded.wallClockMs,
          };
        },
      };
      const probe = createKinocutArtifactProbe(hanging, {
        resolveArtifactPath: () => cfrPath,
        allowedRoots: [workDir],
        exactTimeoutMs: 800,
      });

      await expect(probe(requestFor(`artifact:${"8".repeat(64)}`))).rejects.toMatchObject({
        code: "KINOCUT_TIMEOUT",
      });

      const grandchildPid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10);
      expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true);
      const deadline = Date.now() + 10_000;
      while (isProcessAlive(grandchildPid) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(isProcessAlive(grandchildPid)).toBe(false);
    }, 120_000);

    it("the proof test source injects no probe and no expectedSpec-as-facts", () => {
      const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
      expect(/artifactProbe\s*:/.test(source)).toBe(false);
      expect(existsSync(cfrPath)).toBe(true);
    });
  },
);
