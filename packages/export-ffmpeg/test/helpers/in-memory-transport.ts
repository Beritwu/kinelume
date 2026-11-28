// Test-only in-memory kinocut transport. It records invocations and lets a test
// scripted response simulate success, failure, timeout, malformed output, or an
// artifact-probe result WITHOUT invoking kinocut, FFmpeg, or any process. It is
// never exported from the package root and is not part of the public API.
import type {
  KinocutAudioQualityInvocation,
  KinocutAudioWaveformInvocation,
  KinocutFrameExtractionInvocation,
  KinocutInvocation,
  KinocutMixAudioInvocation,
  KinocutProbeInvocation,
  KinocutRawResult,
  KinocutTransport,
  KinocutTransportDescriptor,
} from "../../src/contracts.js";
import {
  buildAudioQualityArgv,
  buildAudioWaveformArgv,
  buildMixAudioArgv,
} from "../../src/kinocut-transport.js";

/** A transport that also exposes the invocations it received. */
export interface InMemoryKinocutTransport extends KinocutTransport {
  readonly calls: KinocutInvocation[];
  readonly probeCalls: KinocutProbeInvocation[];
  readonly extractCalls: KinocutFrameExtractionInvocation[];
  readonly mixCalls: KinocutMixAudioInvocation[];
  readonly qualityCalls: KinocutAudioQualityInvocation[];
  readonly waveformCalls: KinocutAudioWaveformInvocation[];
  readonly descriptor: KinocutTransportDescriptor;
}

/** A valid kinocut `info` payload: a real, readable MP4 container. */
export const VALID_MP4_PROBE_STDOUT = JSON.stringify({
  success: true,
  data: {
    path: "<probed>",
    duration: 1.5,
    width: 64,
    height: 64,
    fps: 25,
    codec: "h264",
    audio_codec: null,
    bitrate: 22480,
    size_bytes: 2039,
    format: "mov,mp4,m4a,3gp,3g2,mj2",
    rotation: 0,
  },
});

/** A valid kinocut `info` payload: a real, readable WebM/Matroska container. */
export const VALID_WEBM_PROBE_STDOUT = JSON.stringify({
  success: true,
  data: {
    path: "<probed>",
    duration: 1.5,
    width: 64,
    height: 64,
    fps: 25,
    codec: "vp9",
    audio_codec: null,
    bitrate: 12000,
    size_bytes: 512,
    format: "matroska,webm",
    rotation: 0,
  },
});

/** The exact shape kinocut `info` returns for an unreadable/non-media artifact. */
export function invalidProbeStdout(message = "Not a valid video file"): string {
  return JSON.stringify({
    success: false,
    error: {
      type: "input_error",
      code: "invalid_input",
      message: `Input file error: <probed> — ${message}`,
    },
  });
}

/** A valid `kino video-quality-check` payload with measured audio levels (FP24). */
export const VALID_AUDIO_QUALITY_STDOUT = JSON.stringify({
  video: "<probed>",
  all_passed: true,
  checks: [
    { name: "brightness", passed: true, score: 90, message: "ok", details: {} },
    {
      name: "audio_levels",
      passed: true,
      score: 99,
      message: "Audio loudness is good (-16.2 LUFS)",
      details: { lufs: -16.23, true_peak: -11.88, loudness_range: 0.3, target_lufs: -16 },
    },
  ],
  recommendations: [],
});

/** A valid `kino audio-waveform` payload (FP24). */
export const VALID_AUDIO_WAVEFORM_STDOUT = JSON.stringify({
  success: true,
  duration: 3.066016,
  peaks: [
    { time: 0.19, level: -19.6 },
    { time: 1.5, level: -16.3 },
  ],
  mean_level: -20.2,
  max_level: -16.3,
  min_level: -40.1,
  silence_regions: [{ start: 2.91, end: 3.07 }],
  synthetic: false,
});

/** A valid `kino mix-audio` payload (FP24). */
export const VALID_MIX_AUDIO_STDOUT = JSON.stringify({
  success: true,
  operation: "mix_audio",
  duration: 3.066016,
  warnings: [],
});

/** Options for {@link createInMemoryKinocutTransport}. */
export interface InMemoryTransportOptions {
  readonly command?: string;
  readonly version?: string | null;
  readonly handler?: (
    invocation: KinocutInvocation,
  ) => Partial<KinocutRawResult> | Promise<Partial<KinocutRawResult>>;
  /**
   * Scriptable artifact-probe response. Defaults to a valid MP4 container, so
   * success-path unit tests only need to script content-level probe overrides.
   */
  readonly probeHandler?: (
    invocation: KinocutProbeInvocation,
  ) => Partial<KinocutRawResult> | Promise<Partial<KinocutRawResult>>;
  /**
   * Scriptable frame-extraction response. The default writes no file and reports
   * success; a test that exercises extraction supplies a handler that writes a
   * real PNG to `invocation.outputPath`.
   */
  readonly extractHandler?: (
    invocation: KinocutFrameExtractionInvocation,
  ) => Partial<KinocutRawResult> | Promise<Partial<KinocutRawResult>>;
  /** Scriptable mix+mux response (FP24). Defaults to a `success:true` envelope. */
  readonly mixHandler?: (
    invocation: KinocutMixAudioInvocation,
  ) => Partial<KinocutRawResult> | Promise<Partial<KinocutRawResult>>;
  /** Scriptable audio-quality response (FP24). Defaults to a measured payload. */
  readonly qualityHandler?: (
    invocation: KinocutAudioQualityInvocation,
  ) => Partial<KinocutRawResult> | Promise<Partial<KinocutRawResult>>;
  /** Scriptable audio-waveform response (FP24). Defaults to a measured payload. */
  readonly waveformHandler?: (
    invocation: KinocutAudioWaveformInvocation,
  ) => Partial<KinocutRawResult> | Promise<Partial<KinocutRawResult>>;
}

/** Build a scriptable, side-effect-free kinocut transport. */
export function createInMemoryKinocutTransport(
  options: InMemoryTransportOptions = {},
): InMemoryKinocutTransport {
  const calls: KinocutInvocation[] = [];
  const probeCalls: KinocutProbeInvocation[] = [];
  const extractCalls: KinocutFrameExtractionInvocation[] = [];
  const mixCalls: KinocutMixAudioInvocation[] = [];
  const qualityCalls: KinocutAudioQualityInvocation[] = [];
  const waveformCalls: KinocutAudioWaveformInvocation[] = [];
  const command = options.command ?? "kino";
  const descriptor: KinocutTransportDescriptor = { kind: "in-memory", command };

  return {
    calls,
    probeCalls,
    extractCalls,
    mixCalls,
    qualityCalls,
    waveformCalls,
    descriptor,
    describe(): KinocutTransportDescriptor {
      return descriptor;
    },
    async invoke(invocation: KinocutInvocation): Promise<KinocutRawResult> {
      calls.push(invocation);
      const base: KinocutRawResult = {
        command,
        argv: ["--format", "json", "edit", "<timeline>", "-o", invocation.outputPath],
        kinocutVersion: options.version ?? "1.16.0",
        exitCode: 0,
        stdout: "",
        stderr: "",
        timedOut: false,
        stdoutBytes: 0,
        stderrBytes: 0,
        wallClockMs: 1,
      };
      if (options.handler === undefined) return base;
      const partial = await options.handler(invocation);
      return { ...base, ...partial };
    },
    async probe(invocation: KinocutProbeInvocation): Promise<KinocutRawResult> {
      probeCalls.push(invocation);
      const stdout = VALID_MP4_PROBE_STDOUT;
      const base: KinocutRawResult = {
        command,
        argv: ["--format", "json", "info", invocation.inputPath],
        kinocutVersion: options.version ?? "1.16.0",
        exitCode: 0,
        stdout,
        stderr: "",
        timedOut: false,
        stdoutBytes: Buffer.byteLength(stdout, "utf8"),
        stderrBytes: 0,
        wallClockMs: 1,
      };
      if (options.probeHandler === undefined) return base;
      const partial = await options.probeHandler(invocation);
      return { ...base, ...partial };
    },
    async extractFrame(invocation: KinocutFrameExtractionInvocation): Promise<KinocutRawResult> {
      extractCalls.push(invocation);
      const stdout = JSON.stringify({
        success: true,
        output_path: invocation.outputPath,
        frame_path: invocation.outputPath,
        timestamp: invocation.timeSeconds,
      });
      const base: KinocutRawResult = {
        command,
        argv: ["--format", "json", "extract-frame", invocation.inputPath, "-t", String(invocation.timeSeconds), "-o", invocation.outputPath],
        kinocutVersion: options.version ?? "1.16.0",
        exitCode: 0,
        stdout,
        stderr: "",
        timedOut: false,
        stdoutBytes: Buffer.byteLength(stdout, "utf8"),
        stderrBytes: 0,
        wallClockMs: 1,
      };
      if (options.extractHandler === undefined) return base;
      const partial = await options.extractHandler(invocation);
      return { ...base, ...partial };
    },
    async mixAudio(invocation: KinocutMixAudioInvocation): Promise<KinocutRawResult> {
      mixCalls.push(invocation);
      const stdout = VALID_MIX_AUDIO_STDOUT;
      const base: KinocutRawResult = {
        command,
        argv: buildMixAudioArgv(
          invocation.videoPath,
          invocation.sounds,
          invocation.keepSourceAudio,
          invocation.audioBitrate,
          invocation.outputPath,
        ),
        kinocutVersion: options.version ?? "1.16.0",
        exitCode: 0,
        stdout,
        stderr: "",
        timedOut: false,
        stdoutBytes: Buffer.byteLength(stdout, "utf8"),
        stderrBytes: 0,
        wallClockMs: 1,
      };
      if (options.mixHandler === undefined) return base;
      const partial = await options.mixHandler(invocation);
      return { ...base, ...partial };
    },
    async audioQuality(invocation: KinocutAudioQualityInvocation): Promise<KinocutRawResult> {
      qualityCalls.push(invocation);
      const stdout = VALID_AUDIO_QUALITY_STDOUT;
      const base: KinocutRawResult = {
        command,
        argv: buildAudioQualityArgv(invocation.inputPath),
        kinocutVersion: options.version ?? "1.16.0",
        exitCode: 0,
        stdout,
        stderr: "",
        timedOut: false,
        stdoutBytes: Buffer.byteLength(stdout, "utf8"),
        stderrBytes: 0,
        wallClockMs: 1,
      };
      if (options.qualityHandler === undefined) return base;
      const partial = await options.qualityHandler(invocation);
      return { ...base, ...partial };
    },
    async audioWaveform(invocation: KinocutAudioWaveformInvocation): Promise<KinocutRawResult> {
      waveformCalls.push(invocation);
      const stdout = VALID_AUDIO_WAVEFORM_STDOUT;
      const base: KinocutRawResult = {
        command,
        argv: buildAudioWaveformArgv(invocation.inputPath, invocation.bins),
        kinocutVersion: options.version ?? "1.16.0",
        exitCode: 0,
        stdout,
        stderr: "",
        timedOut: false,
        stdoutBytes: Buffer.byteLength(stdout, "utf8"),
        stderrBytes: 0,
        wallClockMs: 1,
      };
      if (options.waveformHandler === undefined) return base;
      const partial = await options.waveformHandler(invocation);
      return { ...base, ...partial };
    },
  };
}
