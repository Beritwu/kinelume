// FP24-audio-mix-mux-measure — typed mix+mux unit tests (ACR-FACTORY-FP24-001
// §6 items 2 and 4).
//
// The kinocut process is substituted by the in-memory transport; these tests
// exercise the client's typed composition, path policy, fail-closed branches and
// the declared-audio-no-stream gate. No FFmpeg and no process is spawned.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { mixAndMux } from "./mix-mux.js";
import { buildMixAudioArgv } from "./kinocut-transport.js";
import {
  createInMemoryKinocutTransport,
  VALID_MP4_PROBE_STDOUT,
} from "../test/helpers/in-memory-transport.js";

let dir: string;
let video: string;
let narration: string;
let output: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fp24-mix-"));
  video = join(dir, "video.mp4");
  narration = join(dir, "narration.wav");
  output = join(dir, "mixed.mp4");
  writeFileSync(video, Buffer.from("video-bytes"));
  writeFileSync(narration, Buffer.from("audio-bytes"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function audioPresentProbe(): string {
  return JSON.stringify({
    success: true,
    data: {
      path: "<probed>",
      duration: 3.0,
      width: 320,
      height: 240,
      fps: 30,
      codec: "h264",
      audio_codec: "aac",
      audio_sample_rate: 48000,
      bitrate: 189935,
      size_bytes: 72,
      format: "mov,mp4,m4a,3gp,3g2,mj2",
      rotation: 0,
    },
  });
}

describe("FP24 mixAndMux", () => {
  it("composes typed tracks, invokes kinocut mix-audio and reports the audio inputs + mux settings", async () => {
    const transport = createInMemoryKinocutTransport({
      mixHandler: (invocation) => {
        writeFileSync(invocation.outputPath, Buffer.from("mixed-bytes"));
        return {};
      },
      probeHandler: () => ({ stdout: audioPresentProbe() }),
    });

    const result = await mixAndMux(
      {
        videoPath: video,
        tracks: [
          { source: narration, startSeconds: 0, gain: 1, fadeInSeconds: 0.5, fadeOutSeconds: 0.5 },
        ],
        outputPath: output,
        keepSourceAudio: false,
        audioBitrate: "192k",
      },
      { transport, allowedRoots: [dir] },
    );

    expect(result.outputAudioTrackCount).toBe(1);
    expect(result.muxSettings).toEqual({ keepSourceAudio: false, audioBitrate: "192k", trackCount: 1 });
    expect(result.audioInputs[0]?.source).toBe(narration);
    expect(result.audioInputs[0]?.fadeInSeconds).toBe(0.5);
    // The typed track JSON is handed to kinocut's own --sounds contract.
    expect(result.invocation.operation).toBe("mix-audio");
    expect(result.invocation.argv).toContain("mix-audio");
    expect(result.invocation.argv).toContain("--sounds");
    // The client builds no FFmpeg filtergraph string (I-13): no "-vf"/"-filter_complex".
    expect(result.invocation.argv.join(" ")).not.toContain("-filter_complex");
    expect(transport.mixCalls).toHaveLength(1);
  });

  it("fails closed with AUDIO_STREAM_MISSING when the produced output has no audio stream", async () => {
    const transport = createInMemoryKinocutTransport({
      mixHandler: (invocation) => {
        writeFileSync(invocation.outputPath, Buffer.from("mixed-bytes"));
        return {};
      },
      // The default probe reports audio_codec:null (no audio stream).
      probeHandler: () => ({ stdout: VALID_MP4_PROBE_STDOUT }),
    });

    await expect(
      mixAndMux(
        {
          videoPath: video,
          tracks: [{ source: narration, startSeconds: 0, gain: 1 }],
          outputPath: output,
        },
        { transport, allowedRoots: [dir] },
      ),
    ).rejects.toMatchObject({ name: "ExportError", code: "AUDIO_STREAM_MISSING" });
  });

  it("rejects a request that declares no tracks (INVALID_REQUEST)", async () => {
    const transport = createInMemoryKinocutTransport();
    await expect(
      mixAndMux({ videoPath: video, tracks: [], outputPath: output }, { transport, allowedRoots: [dir] }),
    ).rejects.toMatchObject({ name: "ExportError", code: "INVALID_REQUEST" });
  });

  it("fails closed on a missing audio source (PATH_REJECTED) before invoking kinocut", async () => {
    const transport = createInMemoryKinocutTransport();
    await expect(
      mixAndMux(
        {
          videoPath: video,
          tracks: [{ source: join(dir, "missing.wav"), startSeconds: 0, gain: 1 }],
          outputPath: output,
        },
        { transport, allowedRoots: [dir] },
      ),
    ).rejects.toMatchObject({ name: "ExportError", code: "PATH_REJECTED" });
    expect(transport.mixCalls).toHaveLength(0);
  });

  it("fails closed when kinocut mix-audio exits non-zero", async () => {
    const transport = createInMemoryKinocutTransport({
      mixHandler: () => ({ exitCode: 1, stdout: "", stderr: "missing audio stream" }),
    });
    await expect(
      mixAndMux(
        { videoPath: video, tracks: [{ source: narration, startSeconds: 0, gain: 1 }], outputPath: output },
        { transport, allowedRoots: [dir] },
      ),
    ).rejects.toMatchObject({ name: "ExportError", code: "KINOCUT_FAILED" });
  });
});

describe("FP24 buildMixAudioArgv", () => {
  it("encodes the typed sound fields into kinocut's --sounds JSON without a filter string", () => {
    const argv = buildMixAudioArgv(
      "v.mp4",
      [{ source: "a.wav", startSeconds: 1.5, gain: 0.5, fadeInSeconds: 0.25 }],
      true,
      "256k",
      "o.mp4",
    );
    expect(argv[0]).toBe("--format");
    expect(argv).toContain("mix-audio");
    const soundsArg = argv[argv.indexOf("--sounds") + 1];
    expect(JSON.parse(soundsArg as string)).toEqual([
      { path: "a.wav", start: 1.5, volume: 0.5, fade_in: 0.25 },
    ]);
    expect(argv).toContain("--keep-source");
    expect(argv).toEqual(expect.arrayContaining(["--audio-bitrate", "256k", "-o", "o.mp4"]));
  });
});
