// FP24-audio-mix-mux-measure — the typed mix+mux operation (kinocut `mix-audio`).
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP24-audio-mix-mux-measure.md §6/§9.
//   - docs/construction/architecture-changes/ACR-FACTORY-FP24-001.md §6 items 2
//     and 4 (typed mix/mux through kinocut; declared audio with no audio stream
//     in the output fails closed).
//
// The client composes only TYPED data (a video path plus typed sound tracks) and
// hands it to kinocut; it never builds an FFmpeg argument or filtergraph string
// (I-13). `kino mix-audio` mixes the tracks and copies the picture, so audio is
// added to an already-rendered video without a second FFmpeg contact surface.
import { readFileSync, statSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";

import { createDiagnostic, type DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";

import {
  DEFAULT_EXPORT_TIMEOUT_MS,
  DEFAULT_MAX_STDERR_BYTES,
  DEFAULT_MAX_STDOUT_BYTES,
  type ExportArtifact,
  type ExportResourceUsage,
  type KinocutRawResult,
  type KinocutSoundTrack,
  type KinocutTransport,
} from "./contracts.js";
import { ExportError } from "./errors.js";
import { sha256OfBuffer } from "./hash.js";
import { createStdioKinocutTransport } from "./kinocut-transport.js";
import { assertNoSelfOverwrite, createPathPolicy, validateInputPath, validateOutputPath } from "./paths.js";

/** The `mix-audio` result subset this client consumes. */
interface KinocutMixAudioOutput {
  readonly success?: unknown;
  readonly output_path?: unknown;
  readonly duration?: unknown;
  readonly operation?: unknown;
  readonly warnings?: readonly unknown[];
  readonly error?: { readonly code?: unknown; readonly message?: unknown };
}

/** Input to {@link mixAndMux}. */
export interface AudioMixRequest {
  /** Absolute path of the already-rendered video the audio is muxed into. */
  readonly videoPath: string;
  /** The typed tracks to mix; at least one (an audio document was declared). */
  readonly tracks: readonly KinocutSoundTrack[];
  /** Absolute path of the produced artifact. */
  readonly outputPath: string;
  /** Keep the source video's existing audio and mix into it. Defaults to false. */
  readonly keepSourceAudio?: boolean;
  /** Optional AAC bitrate hint, e.g. `192k`. */
  readonly audioBitrate?: string;
}

/** Structured description of the mix+mux invocation, for the delivery receipt. */
export interface AudioMixInvocationSummary {
  readonly operation: "mix-audio";
  readonly command: string;
  /** Structured argv (never a shell string; I-13). */
  readonly argv: readonly string[];
  readonly kinocutVersion: string | null;
}

/** One audio input recorded on the receipt (AI-12 provenance). */
export interface AudioMixInputSummary {
  readonly source: string;
  readonly startSeconds: number;
  readonly gain: number;
  readonly fadeInSeconds: number | null;
  readonly fadeOutSeconds: number | null;
}

/** The mux settings recorded on the receipt (AI-13). */
export interface AudioMuxSettings {
  readonly keepSourceAudio: boolean;
  readonly audioBitrate: string | null;
  readonly trackCount: number;
}

/** Result of {@link mixAndMux}. */
export interface AudioMixResult {
  readonly output: ExportArtifact;
  readonly invocation: AudioMixInvocationSummary;
  readonly audioInputs: readonly AudioMixInputSummary[];
  readonly muxSettings: AudioMuxSettings;
  readonly resourceUsage: ExportResourceUsage;
  /** The number of audio streams the produced output actually carries. */
  readonly outputAudioTrackCount: number;
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** Options for {@link mixAndMux}. */
export interface MixAndMuxOptions {
  readonly transport?: KinocutTransport;
  readonly allowedRoots?: readonly string[];
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  readonly tempDir?: string;
  readonly now?: () => number;
}

const MIME_BY_FORMAT: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
};

const SUPPORTED_FORMATS: ReadonlySet<string> = new Set(Object.keys(MIME_BY_FORMAT));

function invalid(message: string): ExportError {
  return new ExportError("INVALID_REQUEST", message);
}

function truncate(text: string, max = 500): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function parseJson(stdout: string): KinocutMixAudioOutput {
  const trimmed = stdout.trim();
  const candidate = trimmed.startsWith("{")
    ? trimmed
    : trimmed.slice(Math.max(0, trimmed.indexOf("{")));
  try {
    return JSON.parse(candidate) as KinocutMixAudioOutput;
  } catch (error) {
    throw new ExportError("KINOCUT_MALFORMED_OUTPUT", `mix-audio output was not valid JSON: ${truncate(stdout)}`, {
      cause: error,
    });
  }
}

function assertValidRequest(request: AudioMixRequest): void {
  if (request === null || typeof request !== "object") {
    throw invalid("request must be an object with `videoPath`, `tracks` and `outputPath`");
  }
  if (typeof request.videoPath !== "string" || request.videoPath.length === 0) {
    throw invalid("request.videoPath must be a non-empty absolute path");
  }
  if (typeof request.outputPath !== "string" || request.outputPath.length === 0) {
    throw invalid("request.outputPath must be a non-empty absolute path");
  }
  if (!Array.isArray(request.tracks) || request.tracks.length === 0) {
    throw invalid(
      "request.tracks must be a non-empty array: a mix is only requested when audio was declared",
    );
  }
  for (const [index, track] of request.tracks.entries()) {
    if (track === null || typeof track !== "object" || typeof track.source !== "string" || track.source.length === 0) {
      throw invalid(`request.tracks[${index}].source must be a non-empty path`);
    }
    if (typeof track.startSeconds !== "number" || !Number.isFinite(track.startSeconds) || track.startSeconds < 0) {
      throw invalid(`request.tracks[${index}].startSeconds must be a finite number >= 0`);
    }
    if (typeof track.gain !== "number" || !Number.isFinite(track.gain) || track.gain < 0) {
      throw invalid(`request.tracks[${index}].gain must be a finite number >= 0`);
    }
  }
}

function mimeTypeFor(path: string): string {
  const ext = extname(path).replace(/^\./, "").toLowerCase();
  return MIME_BY_FORMAT[ext] ?? "application/octet-stream";
}

/** Parse a `kino info` payload into the subset this module needs. */
function parseProbeAudioTrackCount(stdout: string): number {
  const trimmed = stdout.trim();
  const candidate = trimmed.startsWith("{")
    ? trimmed
    : trimmed.slice(Math.max(0, trimmed.indexOf("{")));
  let parsed: { success?: unknown; data?: unknown };
  try {
    parsed = JSON.parse(candidate) as { success?: unknown; data?: unknown };
  } catch (error) {
    throw new ExportError("OUTPUT_INVALID", "output validation probe was not valid JSON", { cause: error });
  }
  if (parsed.success !== true || parsed.data === null || typeof parsed.data !== "object") {
    throw new ExportError("OUTPUT_INVALID", "output validation probe carried no container data");
  }
  const codec = (parsed.data as { audio_codec?: unknown }).audio_codec;
  return typeof codec === "string" && codec.length > 0 ? 1 : 0;
}

/**
 * Mix typed audio tracks into an already-rendered video and prove the produced
 * artifact carries an audio stream.
 *
 * Steps: validate; path-lock the output, the video and every track source (I-3);
 * refuse self-overwrite; invoke `kino mix-audio` with I-4 quotas; require an
 * explicit `success:true`; read the artifact; reject an empty file; probe the
 * output and **fail closed with `AUDIO_STREAM_MISSING` when no audio stream is
 * present**, because the caller declared audio (ACR-FACTORY-FP24-001 §6 item 4).
 *
 * @throws ExportError with a stable `code` on any failure.
 */
export async function mixAndMux(
  request: AudioMixRequest,
  options: MixAndMuxOptions = {},
): Promise<AudioMixResult> {
  assertValidRequest(request);

  const allowedRoots = options.allowedRoots ?? [dirname(resolve(request.outputPath))];
  const policy = createPathPolicy(allowedRoots, [...SUPPORTED_FORMATS]);

  const realOutputPath = validateOutputPath(policy, request.outputPath);
  const realVideoPath = validateInputPath(policy, request.videoPath);
  const realTrackPaths = request.tracks.map((track) => validateInputPath(policy, track.source));
  assertNoSelfOverwrite(realOutputPath, [realVideoPath, ...realTrackPaths]);

  const tracks: readonly KinocutSoundTrack[] = request.tracks.map((track, index) => ({
    source: realTrackPaths[index] as string,
    startSeconds: track.startSeconds,
    gain: track.gain,
    ...(track.fadeInSeconds !== undefined ? { fadeInSeconds: track.fadeInSeconds } : {}),
    ...(track.fadeOutSeconds !== undefined ? { fadeOutSeconds: track.fadeOutSeconds } : {}),
  }));

  const keepSourceAudio = request.keepSourceAudio === true;
  const timeoutMs = options.timeoutMs ?? DEFAULT_EXPORT_TIMEOUT_MS;
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;

  const transport: KinocutTransport =
    options.transport ??
    createStdioKinocutTransport(options.tempDir !== undefined ? { tempDir: options.tempDir } : {});

  const raw = await transport.mixAudio({
    operation: "mix-audio",
    videoPath: realVideoPath,
    sounds: tracks,
    keepSourceAudio,
    ...(request.audioBitrate !== undefined ? { audioBitrate: request.audioBitrate } : {}),
    outputPath: realOutputPath,
    timeoutMs,
    maxStdoutBytes,
    maxStderrBytes,
  });

  if (raw.timedOut) {
    throw new ExportError("KINOCUT_TIMEOUT", `mix-audio exceeded the ${timeoutMs} ms wall-clock budget`);
  }
  if (raw.exitCode !== 0) {
    throw new ExportError(
      "KINOCUT_FAILED",
      `mix-audio exited with code ${raw.exitCode}: ${truncate(raw.stderr || raw.stdout)}`,
    );
  }

  const parsed = parseJson(raw.stdout);
  if (parsed.success !== true) {
    throw new ExportError(
      "KINOCUT_FAILED",
      `mix-audio did not report success: ${
        typeof parsed.error?.message === "string" ? parsed.error.message : JSON.stringify(parsed.success)
      }`,
    );
  }

  const bytes = readArtifactBytes(realOutputPath);
  if (bytes.byteLength === 0) {
    throw new ExportError("OUTPUT_EMPTY", `mix-audio reported success but wrote an empty artifact`);
  }

  const outputAudioTrackCount = await probeAudioTrackCount(
    transport,
    realOutputPath,
    timeoutMs,
    maxStdoutBytes,
    maxStderrBytes,
  );
  if (outputAudioTrackCount === 0) {
    throw new ExportError(
      "AUDIO_STREAM_MISSING",
      `audio was declared (${tracks.length} track(s)) but the produced artifact ` +
        `${realOutputPath} carries no audio stream; failing closed (ACR-FACTORY-FP24-001 §6 item 4).`,
    );
  }

  let sizeBytes = bytes.byteLength;
  try {
    sizeBytes = statSync(realOutputPath).size;
  } catch {
    // keep the buffer length as a fallback
  }

  const artifact: ExportArtifact = {
    path: realOutputPath,
    contentHash: sha256OfBuffer(bytes),
    sizeBytes,
    mimeType: mimeTypeFor(realOutputPath),
    durationSeconds: typeof parsed.duration === "number" ? parsed.duration : null,
    resolution: null,
  };

  const diagnostics: DiagnosticEnvelope[] = [];
  for (const warning of parsed.warnings ?? []) {
    if (typeof warning === "string") {
      diagnostics.push(
        createDiagnostic({ phase: "encode", severity: "warning", code: "KINOCUT_WARNING", message: warning }),
      );
    }
  }
  diagnostics.push(
    createDiagnostic({
      phase: "encode",
      severity: "info",
      code: "AUDIO_MIX_COMPLETED",
      message: `kinocut mixed ${tracks.length} audio track(s) into ${realOutputPath}`,
    }),
  );

  return {
    output: artifact,
    invocation: {
      operation: "mix-audio",
      command: raw.command,
      argv: raw.argv,
      kinocutVersion: raw.kinocutVersion,
    },
    audioInputs: tracks.map((track) => ({
      source: track.source,
      startSeconds: track.startSeconds,
      gain: track.gain,
      fadeInSeconds: track.fadeInSeconds ?? null,
      fadeOutSeconds: track.fadeOutSeconds ?? null,
    })),
    muxSettings: {
      keepSourceAudio,
      audioBitrate: request.audioBitrate ?? null,
      trackCount: tracks.length,
    },
    resourceUsage: {
      wallClockMs: raw.wallClockMs,
      stdoutBytes: raw.stdoutBytes,
      stderrBytes: raw.stderrBytes,
      timelineBytes: 0,
    },
    outputAudioTrackCount,
    diagnostics,
  };
}

function readArtifactBytes(path: string): Buffer {
  try {
    return readFileSync(path);
  } catch (error) {
    throw new ExportError("OUTPUT_UNREADABLE", `mix-audio reported success but the output is unreadable: ${path}`, {
      cause: error,
    });
  }
}

async function probeAudioTrackCount(
  transport: KinocutTransport,
  realOutputPath: string,
  timeoutMs: number,
  maxStdoutBytes: number,
  maxStderrBytes: number,
): Promise<number> {
  let raw: KinocutRawResult;
  try {
    raw = await transport.probe({
      operation: "probe",
      inputPath: realOutputPath,
      timeoutMs,
      maxStdoutBytes,
      maxStderrBytes,
    });
  } catch (error) {
    throw new ExportError("OUTPUT_INVALID", `could not validate the mixed artifact via kinocut probe`, {
      cause: error,
    });
  }
  if (raw.timedOut || raw.exitCode !== 0) {
    throw new ExportError(
      "OUTPUT_INVALID",
      `mixed-artifact probe failed (exit ${raw.exitCode}): ${truncate(raw.stderr || raw.stdout)}`,
    );
  }
  return parseProbeAudioTrackCount(raw.stdout);
}
