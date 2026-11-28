// FP51-FIX-01 part B §10 test 8: a frame-measurement failure keeps the
// container and audio facts and reports the frame-fed checks `n/a` with its
// structured reason. A fake transport is allowed HERE ONLY (not production
// proof); the real fixture/stack evidence lives in the app-level suites.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type {
  KinocutFrameExtractionInvocation,
  KinocutRawResult,
  KinocutTransport,
} from "@motion/export-ffmpeg";
import type { DeliveryExpectedSpec } from "@motion/verifier";

import { evaluateArtifact } from "../../src/index.js";

const FRAME_COUNT = 720;
const FPS = 30;

const SPEC: DeliveryExpectedSpec = {
  width: 1280,
  height: 720,
  frameRate: { numerator: FPS, denominator: 1 },
  frameCount: FRAME_COUNT,
  video: { codec: "h264" },
  audio: { required: true, expectedTrackCount: 1 },
  durationSeconds: FRAME_COUNT / FPS,
};

const INFO_STDOUT = JSON.stringify({
  success: true,
  data: {
    path: "/tmp/fp51fix.mp4",
    duration: FRAME_COUNT / FPS,
    width: 1280,
    height: 720,
    fps: FPS,
    codec: "h264",
    audio_codec: "aac",
    audio_sample_rate: 48000,
    bitrate: 1000,
    size_bytes: 4096,
    format: "mov,mp4,m4a,3gp,3g2,mj2",
    rotation: 0,
    frame_count: FRAME_COUNT,
    frame_count_source: "decoded",
    r_frame_rate: "30/1",
    avg_frame_rate: "30/1",
  },
});

const QUALITY_STDOUT = JSON.stringify({
  video: "/tmp/fp51fix.mp4",
  all_passed: true,
  checks: [
    {
      name: "audio_levels",
      passed: true,
      score: 99,
      message: "ok",
      details: { lufs: -16.2, true_peak: -1.5, loudness_range: 0.3, target_lufs: -16 },
    },
  ],
  recommendations: [],
});

const WAVEFORM_STDOUT = JSON.stringify({
  success: true,
  duration: FRAME_COUNT / FPS,
  peaks: [{ time: 0.1, level: -18 }],
  mean_level: -18,
  max_level: -3,
  min_level: -40,
  silence_regions: [],
  synthetic: false,
});

function raw(overrides: Partial<KinocutRawResult> = {}): KinocutRawResult {
  return {
    command: "kino",
    argv: [],
    kinocutVersion: "1.16.1",
    exitCode: 0,
    stdout: "",
    stderr: "",
    timedOut: false,
    stdoutBytes: 0,
    stderrBytes: 0,
    wallClockMs: 1,
    capabilities: { exactProbe: true },
    ...overrides,
  };
}

interface FakeTransport extends KinocutTransport {
  readonly extractCalls: KinocutFrameExtractionInvocation[];
}

function fakeTransport(options: {
  readonly probeFails?: boolean;
  readonly extractFails?: boolean;
  readonly frameCount?: number;
} = {}): FakeTransport {
  const extractCalls: KinocutFrameExtractionInvocation[] = [];
  return {
    extractCalls,
    describe: () => ({ kind: "in-memory", command: "kino" }),
    async probe() {
      if (options.probeFails === true) {
        throw new Error("kinocut probe unavailable");
      }
      if (options.frameCount === undefined) {
        return raw({ stdout: INFO_STDOUT });
      }
      const info = JSON.parse(INFO_STDOUT) as { data: Record<string, unknown> };
      info.data["frame_count"] = options.frameCount;
      return raw({ stdout: JSON.stringify(info) });
    },
    async extractFrame(invocation: KinocutFrameExtractionInvocation) {
      extractCalls.push(invocation);
      if (options.extractFails === true) {
        return raw({ exitCode: 1, stderr: "extract-frame failed" });
      }
      return raw();
    },
    async invoke() {
      throw new Error("invoke is not used by the producers");
    },
    async mixAudio() {
      throw new Error("mix-audio is not used by the producers");
    },
    async audioQuality() {
      return raw({ stdout: QUALITY_STDOUT });
    },
    async audioWaveform() {
      return raw({ stdout: WAVEFORM_STDOUT });
    },
  };
}

type TestRequest = Parameters<typeof evaluateArtifact>[0];

let workRoot = "";
let artifactPath = "";

beforeAll(() => {
  workRoot = mkdtempSync(join(tmpdir(), "fp51fix-b-"));
  artifactPath = join(workRoot, "fp51fix.mp4");
  writeFileSync(artifactPath, Buffer.from("fake-mp4-fixture-for-the-fake-transport"));
});

afterAll(() => {
  rmSync(workRoot, { recursive: true, force: true });
});

function request(overrides: Partial<TestRequest> = {}): TestRequest {
  return {
    artifactPath,
    allowedRoots: [workRoot],
    frameRate: { numerator: FPS, denominator: 1 },
    expectedSpec: SPEC,
    workDirectory: join(workRoot, "work"),
    ...overrides,
  };
}

describe("FP51-FIX-01 part B �?frame failure keeps container/audio facts", () => {
  it("over 600 frames: frames null with FRAME_COUNT_OVER_LIMIT, container/audio kept, frame checks n/a", async () => {
    const transport = fakeTransport();
    const evaluation = await evaluateArtifact(request(), { transport });

    expect(evaluation.facts, evaluation.unavailableReason ?? "").not.toBeNull();
    const facts = evaluation.facts;
    if (facts === null) throw new Error("facts must exist");
    expect(facts.frames).toBeNull();
    expect(facts.frameUnavailableReason).toContain("FRAME_COUNT_OVER_LIMIT");
    expect(facts.container.frameCount).toBe(FRAME_COUNT);
    expect(facts.container.videoCodec).toBe("h264");
    expect(facts.audio.audioTrackCount).toBe(1);
    expect(facts.audio.loudnessLufs).toBe(-16.2);
    expect(transport.extractCalls).toHaveLength(0);

    for (const checkId of ["D12", "M9", "P5"]) {
      const coverage = evaluation.coverage.find((entry) => entry.checkId === checkId);
      expect(coverage?.status, checkId).toBe("n/a");
      expect(coverage?.reason, checkId).toContain("FRAME_COUNT_OVER_LIMIT");
      const entry = evaluation.registryEntries.find((candidate) => candidate.id === checkId);
      expect(entry?.confidence, checkId).toBe("n/a");
      expect(entry?.confidence, checkId).not.toBe("clean");
    }
    for (const checkId of ["D3", "D6", "D10"]) {
      const coverage = evaluation.coverage.find((entry) => entry.checkId === checkId);
      expect(coverage?.status, checkId).toBe("produced");
    }
    expect(evaluation.registryEntries.find((entry) => entry.id === "D3")?.confidence).toBe("clean");
  });

  it("a frame extraction failure also keeps the container and audio facts", async () => {
    const transport = fakeTransport({ extractFails: true, frameCount: 10 });
    const evaluation = await evaluateArtifact(
      request({ expectedSpec: { ...SPEC, frameCount: 10, durationSeconds: 10 / FPS } }),
      { transport },
    );
    expect(evaluation.facts, evaluation.unavailableReason ?? "").not.toBeNull();
    const facts = evaluation.facts;
    if (facts === null) throw new Error("facts must exist");
    expect(facts.frames).toBeNull();
    expect(facts.frameUnavailableReason).toContain("FRAME_EXTRACTION_FAILED");
    expect(facts.container.frameCount).toBe(10);
    expect(facts.audio.audioTrackCount).toBe(1);
    expect(transport.extractCalls.length).toBeGreaterThan(0);
  });

  it("an unreachable container probe is a structured unavailable evaluation, never a throw", async () => {
    const transport = fakeTransport({ probeFails: true });
    const evaluation = await evaluateArtifact(request(), { transport });
    expect(evaluation.facts).toBeNull();
    expect(evaluation.unavailableReason).toContain("CONTAINER_PROBE_FAILED");
    const d3 = evaluation.coverage.find((entry) => entry.checkId === "D3");
    expect(d3?.status).toBe("unavailable");
    expect(d3?.reason).toBe(evaluation.unavailableReason);
  });
});
