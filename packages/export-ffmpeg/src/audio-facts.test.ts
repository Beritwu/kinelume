// FP24-audio-mix-mux-measure — audio fact producer reads (ACR-FACTORY-FP24-001
// §6 item 3). The kinocut process is substituted by the in-memory transport.
import { describe, expect, it } from "vitest";

import { probeAudioFacts } from "./audio-facts.js";
import { createInMemoryKinocutTransport } from "../test/helpers/in-memory-transport.js";

function audioInfo(): string {
  return JSON.stringify({
    success: true,
    data: {
      path: "<probed>",
      duration: 3.066016,
      width: 320,
      height: 240,
      fps: 30,
      codec: "h264",
      audio_codec: "aac",
      audio_sample_rate: 48000,
      bitrate: 189935,
      size_bytes: 72793,
      format: "mov,mp4,m4a,3gp,3g2,mj2",
      rotation: 0,
      frame_count: 92,
      frame_count_source: "decoded",
      r_frame_rate: "30/1",
      avg_frame_rate: "30/1",
    },
  });
}

function noAudioInfo(): string {
  return JSON.stringify({
    success: true,
    data: {
      path: "<probed>",
      duration: 3.066016,
      width: 320,
      height: 240,
      fps: 30,
      codec: "h264",
      audio_codec: null,
      bitrate: 23663,
      size_bytes: 9069,
      format: "mov,mp4,m4a,3gp,3g2,mj2",
      rotation: 0,
      frame_count: 92,
      frame_count_source: "decoded",
      r_frame_rate: "30/1",
      avg_frame_rate: "30/1",
    },
  });
}

describe("FP24 probeAudioFacts", () => {
  it("reads loudness, true peak, peak level, silence and A/V durations through kinocut", async () => {
    const transport = createInMemoryKinocutTransport({
      probeHandler: () => ({ stdout: audioInfo() }),
    });
    const facts = await probeAudioFacts("/tmp/mixed.mp4", { transport });

    expect(facts.audioTrackCount).toBe(1);
    expect(facts.loudnessLufs).toBe(-16.23);
    expect(facts.truePeakDbtp).toBe(-11.88);
    expect(facts.maxPeakLevelDb).toBe(-16.3);
    expect(facts.silenceRanges).toEqual([{ startSeconds: 2.91, endSeconds: 3.07 }]);
    expect(facts.videoDurationSeconds).toBeCloseTo(92 / 30, 6);
    expect(facts.audioDurationSeconds).toBe(3.066016);
  });

  it("reports no audio and skips the audio reads when the artifact has no audio stream", async () => {
    const transport = createInMemoryKinocutTransport({
      probeHandler: () => ({ stdout: noAudioInfo() }),
    });
    const facts = await probeAudioFacts("/tmp/video-only.mp4", { transport });

    expect(facts.audioTrackCount).toBe(0);
    expect(facts.loudnessLufs).toBeNull();
    expect(facts.truePeakDbtp).toBeNull();
    expect(transport.qualityCalls).toHaveLength(0);
    expect(transport.waveformCalls).toHaveLength(0);
  });

  it("fails closed when the quality read exits non-zero", async () => {
    const transport = createInMemoryKinocutTransport({
      probeHandler: () => ({ stdout: audioInfo() }),
      qualityHandler: () => ({ exitCode: 1, stdout: "", stderr: "boom" }),
    });
    await expect(probeAudioFacts("/tmp/mixed.mp4", { transport })).rejects.toMatchObject({
      name: "ExportError",
      code: "AUDIO_MEASUREMENT_FAILED",
    });
  });

  it("fails closed when the info read exits non-zero", async () => {
    const transport = createInMemoryKinocutTransport({
      probeHandler: () => ({ exitCode: 1, stdout: "", stderr: "not a media file" }),
    });
    await expect(probeAudioFacts("/tmp/mixed.mp4", { transport })).rejects.toMatchObject({
      name: "ExportError",
      code: "AUDIO_MEASUREMENT_FAILED",
    });
  });
});
