// FP24-audio-mix-mux-measure — the audio fact producer's kinocut reads.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP24-audio-mix-mux-measure.md §6/§9.
//   - docs/construction/architecture-changes/ACR-FACTORY-FP24-001.md §6 item 3
//     (measurement producers for integrated loudness, true peak, clipping,
//     silence and A/V duration sync, output `{loudnessLufs, truePeakDb, clipping,
//     silenceRanges, avSyncMs}`).
//
// This module MEASURES raw facts through kinocut only (I-13) and never judges
// them (AI-15): it spawns no `ffmpeg`/`ffprobe` and holds no threshold. The
// delivery decision stays in `@motion/verifier`; the rule thresholds live in
// `@motion/measurement-producers` (AI-20).
import {
  DEFAULT_EXPORT_TIMEOUT_MS,
  DEFAULT_MAX_STDERR_BYTES,
  DEFAULT_MAX_STDOUT_BYTES,
  type KinocutRawResult,
  type KinocutTransport,
} from "./contracts.js";
import { ExportError } from "./errors.js";
import { createStdioKinocutTransport } from "./kinocut-transport.js";

/** A closed audio silence interval in seconds. */
export interface AudioSilenceRange {
  readonly startSeconds: number;
  readonly endSeconds: number;
}

/**
 * Raw audio facts measured from one artifact through kinocut.
 *
 * Nullable members are "not measurable" and must degrade the dependent check to
 * `not-applicable`, never to a fabricated value.
 */
export interface KinocutAudioFacts {
  /** Number of audio streams the artifact carries (0 = no audio). */
  readonly audioTrackCount: number;
  /** The container duration in seconds (`info`). */
  readonly durationSeconds: number;
  /** Video-stream duration in seconds (`frame_count / fps`), or null. */
  readonly videoDurationSeconds: number | null;
  /** Audio-stream duration in seconds (`audio-waveform`), or null. */
  readonly audioDurationSeconds: number | null;
  /** Integrated loudness in LUFS, or null. */
  readonly loudnessLufs: number | null;
  /** True peak in dBTP, or null. */
  readonly truePeakDbtp: number | null;
  /** Maximum per-bin peak level in dBFS (clipping source), or null. */
  readonly maxPeakLevelDb: number | null;
  /** Silence ranges in seconds. */
  readonly silenceRanges: readonly AudioSilenceRange[];
  /** The kinocut executable actually used (single token, never a shell line). */
  readonly executable: string;
  /** The observed kinocut version string, or null. */
  readonly kinocutVersion: string | null;
}

/** Options for {@link probeAudioFacts}. */
export interface ProbeAudioFactsOptions {
  readonly transport?: KinocutTransport;
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly tempDir?: string;
  readonly now?: () => number;
}

function truncate(text: string, max = 500): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function parseJsonObject(stdout: string, label: string): Record<string, unknown> {
  const trimmed = stdout.trim();
  const candidate = trimmed.startsWith("{")
    ? trimmed
    : trimmed.slice(Math.max(0, trimmed.indexOf("{")));
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    throw new ExportError("AUDIO_MEASUREMENT_FAILED", `${label} did not return a JSON object: ${truncate(stdout)}`, {
      cause: error,
    });
  }
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function readQuality(
  transport: KinocutTransport,
  inputPath: string,
  timeoutMs: number,
  maxStdoutBytes: number,
  maxStderrBytes: number,
): Promise<{ loudnessLufs: number | null; truePeakDbtp: number | null }> {
  const raw: KinocutRawResult = await transport.audioQuality({
    operation: "quality-check",
    inputPath,
    timeoutMs,
    maxStdoutBytes,
    maxStderrBytes,
  });
  if (raw.timedOut || raw.exitCode !== 0) {
    throw new ExportError(
      "AUDIO_MEASUREMENT_FAILED",
      `video-quality-check failed (exit ${raw.exitCode}): ${truncate(raw.stderr || raw.stdout)}`,
    );
  }
  const parsed = parseJsonObject(raw.stdout, "video-quality-check");
  const checks = Array.isArray(parsed["checks"]) ? (parsed["checks"] as unknown[]) : [];
  const audioLevels = checks.find(
    (check): check is { name?: unknown; details?: { lufs?: unknown; true_peak?: unknown } } =>
      check !== null && typeof check === "object" && (check as { name?: unknown }).name === "audio_levels",
  );
  const details = audioLevels?.details ?? {};
  return { loudnessLufs: finiteOrNull(details.lufs), truePeakDbtp: finiteOrNull(details.true_peak) };
}

async function readWaveform(
  transport: KinocutTransport,
  inputPath: string,
  timeoutMs: number,
  maxStdoutBytes: number,
  maxStderrBytes: number,
): Promise<{ duration: number | null; maxLevel: number | null; silence: readonly AudioSilenceRange[] }> {
  const raw: KinocutRawResult = await transport.audioWaveform({
    operation: "audio-waveform",
    inputPath,
    bins: 50,
    timeoutMs,
    maxStdoutBytes,
    maxStderrBytes,
  });
  if (raw.timedOut || raw.exitCode !== 0) {
    throw new ExportError(
      "AUDIO_MEASUREMENT_FAILED",
      `audio-waveform failed (exit ${raw.exitCode}): ${truncate(raw.stderr || raw.stdout)}`,
    );
  }
  const parsed = parseJsonObject(raw.stdout, "audio-waveform");
  const silenceRaw = Array.isArray(parsed["silence_regions"]) ? (parsed["silence_regions"] as unknown[]) : [];
  const silence: AudioSilenceRange[] = [];
  for (const region of silenceRaw) {
    if (region !== null && typeof region === "object") {
      const start = finiteOrNull((region as { start?: unknown }).start);
      const end = finiteOrNull((region as { end?: unknown }).end);
      if (start !== null && end !== null) {
        silence.push({ startSeconds: start, endSeconds: end });
      }
    }
  }
  return { duration: finiteOrNull(parsed["duration"]), maxLevel: finiteOrNull(parsed["max_level"]), silence };
}

/**
 * Measure the raw audio facts of one artifact through kinocut.
 *
 * Uses `kino info --exact` (container/stream facts), `kino video-quality-check`
 * (integrated loudness and true peak) and `kino audio-waveform` (peak level and
 * silence regions). Fails closed with `AUDIO_MEASUREMENT_FAILED` if a required
 * read cannot be reached; it never fabricates a fact.
 */
export async function probeAudioFacts(
  inputPath: string,
  options: ProbeAudioFactsOptions = {},
): Promise<KinocutAudioFacts> {
  if (typeof inputPath !== "string" || inputPath.length === 0) {
    throw new ExportError("INVALID_REQUEST", "probeAudioFacts requires a non-empty inputPath");
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_EXPORT_TIMEOUT_MS;
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
  const transport: KinocutTransport =
    options.transport ??
    createStdioKinocutTransport(options.tempDir !== undefined ? { tempDir: options.tempDir } : {});

  const infoRaw = await transport.probe({
    operation: "probe",
    inputPath,
    exact: true,
    timeoutMs,
    maxStdoutBytes,
    maxStderrBytes,
  });
  if (infoRaw.timedOut || infoRaw.exitCode !== 0) {
    throw new ExportError(
      "AUDIO_MEASUREMENT_FAILED",
      `info --exact failed (exit ${infoRaw.exitCode}): ${truncate(infoRaw.stderr || infoRaw.stdout)}`,
    );
  }
  const info = parseJsonObject(infoRaw.stdout, "info");
  if (info["success"] !== true || info["data"] === null || typeof info["data"] !== "object") {
    throw new ExportError("AUDIO_MEASUREMENT_FAILED", "info reported no container data");
  }
  const data = info["data"] as Record<string, unknown>;
  const audioCodec = data["audio_codec"];
  const audioTrackCount = typeof audioCodec === "string" && audioCodec.length > 0 ? 1 : 0;
  const durationSeconds = finiteOrNull(data["duration"]) ?? 0;
  const frameCount = finiteOrNull(data["frame_count"]);
  const fps = finiteOrNull(data["fps"]);
  const videoDurationSeconds =
    frameCount !== null && fps !== null && fps > 0 ? frameCount / fps : null;

  if (audioTrackCount === 0) {
    return {
      audioTrackCount: 0,
      durationSeconds,
      videoDurationSeconds,
      audioDurationSeconds: null,
      loudnessLufs: null,
      truePeakDbtp: null,
      maxPeakLevelDb: null,
      silenceRanges: [],
      executable: infoRaw.command,
      kinocutVersion: infoRaw.kinocutVersion,
    };
  }

  const quality = await readQuality(transport, inputPath, timeoutMs, maxStdoutBytes, maxStderrBytes);
  const waveform = await readWaveform(transport, inputPath, timeoutMs, maxStdoutBytes, maxStderrBytes);

  return {
    audioTrackCount,
    durationSeconds,
    videoDurationSeconds,
    audioDurationSeconds: waveform.duration,
    loudnessLufs: quality.loudnessLufs,
    truePeakDbtp: quality.truePeakDbtp,
    maxPeakLevelDb: waveform.maxLevel,
    silenceRanges: waveform.silence,
    executable: infoRaw.command,
    kinocutVersion: infoRaw.kinocutVersion,
  };
}
