// FP24-audio-mix-mux-measure §10 — REAL kinocut + REAL media (node proof).
//
// Gated by `KINOCUT_E2E=1` so the default regression does not depend on a kinocut
// installation. When enabled it drives the production FP24 path against the REAL
// supported kinocut build (`KINOCUT_BIN`):
//   - builds a real H.264 MP4 and real WAVs through kinocut itself (`create-from-
//     images`, `audio-sequence`; no second FFmpeg call point, I-13);
//   - mixes narration + music into the rendered video through `mixAndMux`, and
//     checks the output carries exactly one video stream and one audio stream;
//   - measures the output through `probeAudioFacts` and checks the integrated
//     loudness is within the rule window, the true peak is under the rule ceiling,
//     and the A/V duration difference is within tolerance;
//   - drives the corrupt-audio negative to a structured ExportError.
//
// Env: KINOCUT_E2E=1 (required), KINOCUT_BIN (the supported build).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ExportError,
  createStdioKinocutTransport,
  mixAndMux,
  probeAudioFacts,
  resolveKinocutCommand,
} from "../src/index.js";
import type { KinocutRawResult } from "../src/index.js";
import { runBoundedProcess } from "../src/quota.js";
import { writeSolidPng } from "./helpers/png.js";

// Mirrors AUDIO_RULE_CONSTANTS from @motion/measurement-producers (the node's
// human-set audio rules; AI-20). Kept as literals here to avoid a cross-package
// test dependency.
const AUDIO_LOUDNESS_TARGET_LUFS = -16;
const AUDIO_LOUDNESS_TOLERANCE_LU = 2;
const AUDIO_TRUE_PEAK_MAX_DBTP = -1;
const AUDIO_CLIPPING_CEILING_DBFS = -0.1;

const enabled = process.env.KINOCUT_E2E === "1";
const FPS = 10;
const FRAME_COUNT = 30;
const boundOpts = { timeoutMs: 120_000, maxStdoutBytes: 8 * 1024 * 1024, maxStderrBytes: 8 * 1024 * 1024 };

let workDir = "";
let command = "";
let sourceVideo = "";

async function runKinocut(args: readonly string[]): Promise<KinocutRawResult> {
  const result = await runBoundedProcess(command, [...args], boundOpts);
  return {
    command,
    argv: [...args],
    kinocutVersion: null,
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut,
    stdoutBytes: result.stdoutBytes,
    stderrBytes: result.stderrBytes,
    wallClockMs: result.wallClockMs,
  };
}

beforeAll(async () => {
  if (!enabled) return;
  workDir = mkdtempSync(join(tmpdir(), "fp24-audio-e2e-"));
  command = process.env.KINOCUT_BIN?.trim() || resolveKinocutCommand();

  const frames: string[] = [];
  for (let i = 0; i < FRAME_COUNT; i++) {
    const png = join(workDir, `f${String(i).padStart(3, "0")}.png`);
    writeSolidPng(png, 320, 240, [(i * 7) % 256, (i * 13) % 256, (i * 23) % 256]);
    frames.push(png);
  }

  const createArgs = ["--format", "json", "create-from-images", "-f", String(FPS), "-o", join(workDir, "source.mp4"), ...frames];
  const created = await runKinocut(createArgs);
  if (created.exitCode !== 0) throw new Error(`create-from-images failed: ${created.stderr}`);
  sourceVideo = join(workDir, "source.mp4");

  await runKinocut([
    "--format", "json", "audio-sequence", "-o", join(workDir, "narration.wav"), "--sequence",
    JSON.stringify([
      { type: "tone", at: 0.2, duration: 0.4, freq: 440 },
      { type: "tone", at: 1.0, duration: 0.6, freq: 520 },
      { type: "tone", at: 2.0, duration: 0.6, freq: 660 },
    ]),
  ]);
  await runKinocut([
    "--format", "json", "audio-sequence", "-o", join(workDir, "music.wav"), "--sequence",
    JSON.stringify([{ type: "tone", at: 0.0, duration: 3.0, freq: 220 }]),
  ]);
  // A corrupt audio file: raw bytes named .wav (no ffmpeg used to create it).
  writeFileSync(join(workDir, "corrupt.wav"), Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 37) % 256)));
}, 180_000);

afterAll(() => {
  if (enabled && workDir) rmSync(workDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("FP24 real kinocut audio mix/mux/measure", () => {
  it("mixes narration + music into the rendered video: one video stream, one audio stream, measured in-rule", async () => {
    const transport = createStdioKinocutTransport({ command, tempDir: workDir });
    const output = join(workDir, "mixed.mp4");

    const result = await mixAndMux(
      {
        videoPath: sourceVideo,
        tracks: [
          { source: join(workDir, "narration.wav"), startSeconds: 0, gain: 1 },
          { source: join(workDir, "music.wav"), startSeconds: 0, gain: 0.2, fadeInSeconds: 0.5, fadeOutSeconds: 0.5 },
        ],
        outputPath: output,
        keepSourceAudio: false,
        audioBitrate: "192k",
      },
      { transport, allowedRoots: [workDir] },
    );
    expect(result.outputAudioTrackCount).toBe(1);
    expect(result.audioInputs).toHaveLength(2);

    const facts = await probeAudioFacts(output, { transport });
    expect(facts.audioTrackCount).toBe(1);
    expect(facts.loudnessLufs).not.toBeNull();
    expect(facts.truePeakDbtp).not.toBeNull();
    expect(facts.maxPeakLevelDb).not.toBeNull();

    // Loudness within the rule window; true peak under the rule ceiling.
    expect(Math.abs((facts.loudnessLufs as number) - AUDIO_LOUDNESS_TARGET_LUFS)).toBeLessThanOrEqual(
      AUDIO_LOUDNESS_TOLERANCE_LU,
    );
    expect(facts.truePeakDbtp as number).toBeLessThanOrEqual(AUDIO_TRUE_PEAK_MAX_DBTP);
    expect(facts.maxPeakLevelDb as number).toBeLessThan(AUDIO_CLIPPING_CEILING_DBFS);

    // A/V duration difference within the M8 tolerance max(12, 500/fps).
    expect(facts.videoDurationSeconds).not.toBeNull();
    expect(facts.audioDurationSeconds).not.toBeNull();
    const toleranceMs = Math.max(12, 500 / FPS);
    const avSyncMs = Math.abs(
      ((facts.audioDurationSeconds as number) - (facts.videoDurationSeconds as number)) * 1000,
    );
    expect(avSyncMs).toBeLessThanOrEqual(toleranceMs);
  }, 180_000);

  it("fails closed on a corrupt audio input", async () => {
    const transport = createStdioKinocutTransport({ command, tempDir: workDir });
    let error: unknown;
    try {
      await mixAndMux(
        {
          videoPath: sourceVideo,
          tracks: [{ source: join(workDir, "corrupt.wav"), startSeconds: 0, gain: 1 }],
          outputPath: join(workDir, "should_not_exist.mp4"),
        },
        { transport, allowedRoots: [workDir] },
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ExportError);
    expect(["KINOCUT_FAILED", "AUDIO_STREAM_MISSING"]).toContain((error as ExportError).code);
  }, 180_000);
});
