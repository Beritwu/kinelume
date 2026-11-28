// FP24-audio-mix-mux-measure — audio measurement producer tests
// (ACR-FACTORY-FP24-001 §6 items 3 and 4; AI-14/AI-20).
//
// The kinocut process is substituted by a scripted in-memory transport; these
// tests prove the producer maps kinocut's measurements into typed facts (and the
// clipping rule projection), registers the audio checks as produced, and feeds
// the facts into the existing verifier gates. No FFmpeg and no process is spawned.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type {
  KinocutRawResult,
  KinocutTransport,
} from "@motion/export-ffmpeg";
import type { DeliveryExpectedSpec } from "@motion/verifier";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { produceArtifactFacts, evaluateArtifact } from "./index.js";

const PIN = "1.16.1";

function raw(partial: Partial<KinocutRawResult>): KinocutRawResult {
  return {
    command: "kino",
    argv: [],
    kinocutVersion: PIN,
    capabilities: { exactProbe: true },
    exitCode: 0,
    stdout: "",
    stderr: "",
    timedOut: false,
    stdoutBytes: 0,
    stderrBytes: 0,
    wallClockMs: 1,
    ...partial,
  };
}

function infoStdout(audioCodec: string | null): string {
  return JSON.stringify({
    success: true,
    data: {
      path: "<probed>",
      duration: 3.066016,
      width: 320,
      height: 240,
      fps: 30,
      codec: "h264",
      audio_codec: audioCodec,
      audio_sample_rate: 48000,
      bitrate: 189935,
      size_bytes: 72793,
      format: "mov,mp4,m4a,3gp,3g2,mj2",
      rotation: 0,
      frame_count: 0,
      frame_count_source: "decoded",
      r_frame_rate: "30/1",
      avg_frame_rate: "30/1",
    },
  });
}

function qualityStdout(lufs: number, truePeak: number): string {
  return JSON.stringify({
    video: "<probed>",
    checks: [
      {
        name: "audio_levels",
        passed: true,
        score: 99,
        message: "ok",
        details: { lufs, true_peak: truePeak, loudness_range: 0.3, target_lufs: -16 },
      },
    ],
  });
}

function waveformStdout(maxLevel: number, duration: number): string {
  return JSON.stringify({
    success: true,
    duration,
    peaks: [{ time: 0.2, level: maxLevel }],
    mean_level: -20,
    max_level: maxLevel,
    min_level: -40,
    silence_regions: [{ start: 2.91, end: 3.07 }],
    synthetic: false,
  });
}

interface Scripted {
  readonly audioCodec?: string | null;
  readonly lufs?: number;
  readonly truePeak?: number;
  readonly maxLevel?: number;
  readonly audioDuration?: number;
  readonly qualityExit?: number;
}

function scriptedTransport(script: Scripted = {}): KinocutTransport {
  return {
    describe: () => ({ kind: "in-memory", command: "kino" }),
    invoke: () => Promise.reject(new Error("invoke is not used")),
    async probe(): Promise<KinocutRawResult> {
      return raw({ stdout: infoStdout(script.audioCodec === undefined ? "aac" : script.audioCodec) });
    },
    async mixAudio(): Promise<KinocutRawResult> {
      return raw({});
    },
    async audioQuality(): Promise<KinocutRawResult> {
      if (script.qualityExit !== undefined && script.qualityExit !== 0) {
        return raw({ exitCode: script.qualityExit, stdout: "", stderr: "boom" });
      }
      return raw({ stdout: qualityStdout(script.lufs ?? -16.23, script.truePeak ?? -11.88) });
    },
    async audioWaveform(): Promise<KinocutRawResult> {
      return raw({ stdout: waveformStdout(script.maxLevel ?? -16.3, script.audioDuration ?? 3.0) });
    },
    extractFrame: () => Promise.reject(new Error("extractFrame is not used")),
  };
}

const EXPECTED_SPEC: DeliveryExpectedSpec = {
  width: 320,
  height: 240,
  frameRate: { numerator: 30, denominator: 1 },
  frameCount: 0,
  video: { codec: "h264" },
  audio: { required: true },
  durationSeconds: 3.066016,
};

let dir: string;
let artifactPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fp24-audio-producer-"));
  artifactPath = join(dir, "mixed.mp4");
  writeFileSync(artifactPath, Buffer.from("artifact-bytes"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function request() {
  return {
    artifactPath,
    allowedRoots: [dir],
    frameRate: { numerator: 30, denominator: 1 },
    expectedSpec: EXPECTED_SPEC,
    workDirectory: dir,
  };
}

describe("FP24 audio measurement producer", () => {
  it("maps kinocut measurements into typed audio facts", async () => {
    const facts = await produceArtifactFacts(request(), { transport: scriptedTransport() });
    expect(facts.audio.audioTrackCount).toBe(1);
    expect(facts.audio.loudnessLufs).toBe(-16.23);
    expect(facts.audio.truePeakDbtp).toBe(-11.88);
    expect(facts.audio.maxPeakLevelDb).toBe(-16.3);
    expect(facts.audio.clipping).toBe(false);
    expect(facts.audio.clippingCeilingDbfs).toBe(-0.1);
    expect(facts.audio.silenceRanges).toEqual([{ startSeconds: 2.91, endSeconds: 3.07 }]);
    expect(facts.audio.loudnessMode).toBe("measured");
  });

  it("derives the clip flag from the rule ceiling, not a model", async () => {
    const facts = await produceArtifactFacts(request(), {
      transport: scriptedTransport({ maxLevel: 0.0 }),
    });
    expect(facts.audio.clipping).toBe(true);
  });

  it("reports audioTrackCount=0 and no loudness when the artifact has no audio", async () => {
    const facts = await produceArtifactFacts(request(), {
      transport: scriptedTransport({ audioCodec: null }),
    });
    expect(facts.audio.audioTrackCount).toBe(0);
    expect(facts.audio.loudnessLufs).toBeNull();
    expect(facts.audio.loudnessMode).toBe("none");
  });

  it("fails closed with AUDIO_MEASUREMENT_FAILED when a kinocut audio read fails", async () => {
    await expect(
      produceArtifactFacts(request(), { transport: scriptedTransport({ qualityExit: 1 }) }),
    ).rejects.toMatchObject({ name: "MeasurementProducerError", code: "AUDIO_MEASUREMENT_FAILED" });
  });

  it("feeds the measured audio facts into the verifier gates via evaluateArtifact", async () => {
    const evaluation = await evaluateArtifact(request(), { transport: scriptedTransport() });
    expect(evaluation.facts?.audio.loudnessLufs).toBe(-16.23);
    const byId = new Map(evaluation.coverage.map((entry) => [entry.checkId, entry]));
    for (const id of ["D7", "D10", "D11", "M8"]) {
      expect(byId.get(id)?.status, id).toBe("produced");
    }
    // The delivery gate ran with the measured loudness (advisory without a profile).
    const d10 = evaluation.delivery?.results.find((r) => r.checkId === "D10");
    expect(d10?.diagnostic.message).toContain("-16.23");
    // M8 ran with the A/V duration facts.
    const m8 = evaluation.motionSafety?.results.find((r) => r.checkId === "M8");
    expect(m8).toBeDefined();
  });
});
