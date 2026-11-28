// CLOSURE-S2 — FFmpeg full-MP4 encoding, BGM auto-ducking and integrity gates.
//
// This module is the render-api's video export boundary. It:
//   1. resolves the local `ffmpeg` / `ffprobe` binaries (env, pinned toolchain,
//      then PATH) and spawns them with argv arrays only — never `shell: true`;
//   2. encodes a rendered PNG sequence at the exact project fps into a temporary
//      H.264 / yuv420p / +faststart MP4;
//   3. optionally mixes narration + auto-ducked BGM using
//      `buildBgmAutoDuckingFilter` from `@motion/export-ffmpeg` (the one audio
//      ducking implementation — never re-invented here);
//   4. proves the temporary MP4 is fully decodable with
//      `ffmpeg -v error -xerror -i <tmp> -f null -` (zero stderr, exit 0);
//   5. proves the stream facts with `ffprobe` (exact width/height/frame count,
//      positive duration within a tight tolerance, and an AAC audio stream when
//      audio was supplied).
//
// Any failure raises a fail-closed `RenderApiError`, so an invalid MP4 is never
// published into the CAS.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, existsSync, lstatSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { buildBgmAutoDuckingFilter } from "@motion/export-ffmpeg";

import { RenderApiError, type NormalizedRenderAudioConfig } from "./contracts.js";

/** Env var overriding the resolved `ffmpeg` binary. */
export const FFMPEG_BIN_ENV = "FFMPEG_BIN";

/** Env var overriding the resolved `ffprobe` binary. */
export const FFPROBE_BIN_ENV = "FFPROBE_BIN";

/** Pinned toolchain bin directory (see `~/.svgvideo.env`). */
export const SVGVIDEO_TOOLCHAIN_BIN_DIR = join(homedir(), ".cache", "svgvideo-toolchain", "bin");

/** Default encode wall-clock budget. */
export const DEFAULT_ENCODE_TIMEOUT_MS = 300_000;

/** Default probe/decode wall-clock budget. */
export const DEFAULT_VERIFY_TIMEOUT_MS = 120_000;

/** Ceiling on captured process output (diagnostics only). */
const MAX_CAPTURED_BYTES = 8 * 1024 * 1024;

/** Default frame file pattern (native renderer convention). */
export const DEFAULT_FRAME_PATTERN = "frame-%06d.png";

function isExecutable(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveBinary(
  name: string,
  envName: string,
  explicit: string | undefined,
  pathEnv: string,
): string | null {
  const candidates: string[] = [];
  if (explicit !== undefined && explicit.length > 0) candidates.push(explicit);
  const fromEnv = process.env[envName];
  if (fromEnv !== undefined && fromEnv.trim().length > 0) candidates.push(fromEnv.trim());
  candidates.push(join(SVGVIDEO_TOOLCHAIN_BIN_DIR, name));
  for (const directory of pathEnv.split(delimiter)) {
    if (directory.length === 0) continue;
    candidates.push(join(directory, name));
  }
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

/** Resolve the `ffmpeg` binary (env → pinned toolchain → PATH). */
export function resolveFfmpegBinary(explicit?: string): string | null {
  return resolveBinary("ffmpeg", FFMPEG_BIN_ENV, explicit, process.env["PATH"] ?? "");
}

/** Resolve the `ffprobe` binary (env → pinned toolchain → PATH). */
export function resolveFfprobeBinary(explicit?: string): string | null {
  return resolveBinary("ffprobe", FFPROBE_BIN_ENV, explicit, process.env["PATH"] ?? "");
}

/**
 * Fail closed unless every supplied audio path is an absolute regular file that
 * is not a symlink. Called at the HTTP boundary before a job is accepted and
 * again by the worker before encoding (defence in depth).
 */
export function assertAudioInputFiles(audio: NormalizedRenderAudioConfig | null): void {
  if (audio === null) return;
  const tracks: ReadonlyArray<readonly [string, string | null]> = [
    ["narrationPath", audio.narrationPath],
    ["bgmPath", audio.bgmPath],
  ];
  for (const [key, path] of tracks) {
    if (path === null) continue;
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(path);
    } catch {
      throw new RenderApiError(
        "INVALID_AUDIO_INPUT",
        400,
        `"audio.${key}" does not exist or is not readable: ${JSON.stringify(path)}.`,
      );
    }
    if (stats.isSymbolicLink()) {
      throw new RenderApiError(
        "INVALID_AUDIO_INPUT",
        400,
        `"audio.${key}" must not be a symlink: ${JSON.stringify(path)}.`,
      );
    }
    if (!stats.isFile()) {
      throw new RenderApiError(
        "INVALID_AUDIO_INPUT",
        400,
        `"audio.${key}" must be a regular file: ${JSON.stringify(path)}.`,
      );
    }
  }
}

/** Options for {@link encodeAndVerifyMp4}. */
export interface EncodeAndVerifyMp4Options {
  /** Directory holding the rendered PNG sequence. */
  readonly frameDir: string;
  /** Exact project frames per second. */
  readonly fps: number;
  /** Exact expected output width in pixels. */
  readonly width: number;
  /** Exact expected output height in pixels. */
  readonly height: number;
  /** Exact expected number of frames. */
  readonly expectedFrameCount: number;
  /** Directory the temporary MP4 is written into (usually the staging dir). */
  readonly tempDir: string;
  /** First frame number of the sequence; defaults to 0. */
  readonly startNumber?: number;
  /** `printf`-style frame pattern; defaults to `frame-%06d.png`. */
  readonly framePattern?: string;
  /** Optional narration/BGM payload. */
  readonly audio?: NormalizedRenderAudioConfig | null;
  /** Explicit `ffmpeg` binary (otherwise resolved). */
  readonly ffmpegBinary?: string;
  /** Explicit `ffprobe` binary (otherwise resolved). */
  readonly ffprobeBinary?: string;
  /** Encode budget; defaults to 300 s. */
  readonly timeoutMs?: number;
}

/** Stream facts proven by `ffprobe`. */
export interface Mp4FfprobeSummary {
  readonly width: number;
  readonly height: number;
  readonly frameCount: number;
  readonly durationSec: number;
  readonly videoCodec: string;
  readonly audioCodec: string | null;
  readonly hasAudio: boolean;
}

/** A verified MP4 in the staging directory. */
export interface Mp4Verification {
  readonly mp4Path: string;
  /** Canonical `sha256:<64 lowercase hex>` of the verified bytes. */
  readonly sha256: string;
  /** Byte size of the verified MP4. */
  readonly bytes: number;
  readonly ffprobe: Mp4FfprobeSummary;
  readonly decodeVerified: true;
}

interface ProcessResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

function runProcess(
  command: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<ProcessResult> {
  return new Promise<ProcessResult>((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, [...args], { shell: false, stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_CAPTURED_BYTES) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURED_BYTES) stderr += chunk.toString("utf8");
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    });
  });
}

function tail(text: string, limit = 4000): string {
  const trimmed = text.trim();
  return trimmed.length <= limit ? trimmed : trimmed.slice(trimmed.length - limit);
}

function exportFailure(message: string): RenderApiError {
  return new RenderApiError("VIDEO_EXPORT_FAILED", 500, message);
}

function verifyFailure(message: string): RenderApiError {
  return new RenderApiError("VIDEO_EXPORT_FAILED", 500, message);
}

function positiveInteger(value: unknown): number | null {
  // ffprobe emits `nb_frames` / `nb_read_frames` as decimal strings.
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value)
        : Number.NaN;
  if (!Number.isInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

function parseJsonObject(text: string, label: string): Readonly<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw verifyFailure(`${label} did not emit valid JSON.`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw verifyFailure(`${label} did not emit a JSON object.`);
  }
  return parsed as Readonly<Record<string, unknown>>;
}

function sha256OfBytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function buildEncodeArgs(options: EncodeAndVerifyMp4Options, outputPath: string): string[] {
  const framePattern = options.framePattern ?? DEFAULT_FRAME_PATTERN;
  const startNumber = options.startNumber ?? 0;
  const audio = options.audio ?? null;
  const narration = audio?.narrationPath ?? null;
  const bgm = audio?.bgmPath ?? null;
  const durationSec = options.expectedFrameCount / options.fps;

  const args: string[] = [
    "-hide_banner",
    "-v",
    "error",
    "-y",
    "-framerate",
    String(options.fps),
    "-start_number",
    String(startNumber),
    "-i",
    join(options.frameDir, framePattern),
  ];

  if (narration !== null) args.push("-i", narration);
  if (bgm !== null) args.push("-i", bgm);

  const narrationIndex = narration === null ? null : 1;
  const bgmIndex = bgm === null ? null : narration === null ? 1 : 2;

  const mapArgs: string[] = ["-map", "0:v:0"];
  if (narration !== null && bgm !== null && narrationIndex !== null && bgmIndex !== null) {
    const ducked = buildBgmAutoDuckingFilter(
      (audio?.speechWindows ?? []).map((window) => ({
        startMs: Math.round(window.startSec * 1000),
        endMs: Math.round(window.endSec * 1000),
      })),
      {
        duckDb: audio?.duckDb ?? -12,
        releaseFrames: audio?.releaseFrames ?? 15,
        fps: options.fps,
      },
    );
    args.push(
      "-filter_complex",
      `[${bgmIndex}:a]${ducked.filter}[bgmduck];` +
        `[${narrationIndex}:a][bgmduck]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0[aout]`,
    );
    mapArgs.push("-map", "[aout]");
  } else if (narration !== null) {
    mapArgs.push("-map", "1:a:0");
  } else if (bgm !== null && bgmIndex !== null) {
    mapArgs.push("-map", `${bgmIndex}:a:0`);
  }

  args.push(
    "-frames:v",
    String(options.expectedFrameCount),
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-r",
    String(options.fps),
  );

  if (narration !== null || bgm !== null) {
    args.push("-c:a", "aac", "-b:a", "192k", "-t", durationSec.toFixed(6));
  }

  args.push(...mapArgs, outputPath);
  return args;
}

/**
 * Encode the rendered PNG sequence to MP4 and prove the result with
 * `ffmpeg -xerror` + `ffprobe`, failing closed on any discrepancy.
 */
export async function encodeAndVerifyMp4(
  options: EncodeAndVerifyMp4Options,
): Promise<Mp4Verification> {
  if (!Number.isInteger(options.expectedFrameCount) || options.expectedFrameCount <= 0) {
    throw new RenderApiError("BAD_REQUEST", 400, "expectedFrameCount must be a positive integer.");
  }
  if (!(options.fps > 0) || !Number.isFinite(options.fps)) {
    throw new RenderApiError("BAD_REQUEST", 400, "fps must be a positive finite number.");
  }

  const ffmpeg = resolveFfmpegBinary(options.ffmpegBinary);
  const ffprobe = resolveFfprobeBinary(options.ffprobeBinary);
  if (ffmpeg === null) {
    throw new RenderApiError(
      "FFMPEG_UNAVAILABLE",
      500,
      `could not resolve an ffmpeg binary (set ${FFMPEG_BIN_ENV} or install ffmpeg on PATH).`,
    );
  }
  if (ffprobe === null) {
    throw new RenderApiError(
      "FFMPEG_UNAVAILABLE",
      500,
      `could not resolve an ffprobe binary (set ${FFPROBE_BIN_ENV} or install ffprobe on PATH).`,
    );
  }

  const outputPath = join(options.tempDir, "output.tmp.mp4");
  const timeoutMs = options.timeoutMs ?? DEFAULT_ENCODE_TIMEOUT_MS;
  const expectedDurationSec = options.expectedFrameCount / options.fps;

  const encode = await runProcess(ffmpeg, buildEncodeArgs(options, outputPath), timeoutMs);
  if (encode.timedOut) {
    throw exportFailure(`ffmpeg encode exceeded its ${timeoutMs} ms budget.`);
  }
  if (encode.code !== 0) {
    throw exportFailure(
      `ffmpeg encode failed with exit code ${String(encode.code)}: ${tail(encode.stderr)}`,
    );
  }
  if (!existsSync(outputPath)) {
    throw exportFailure("ffmpeg reported success but produced no output.tmp.mp4.");
  }
  const outputStats = await stat(outputPath);
  if (!outputStats.isFile() || outputStats.size <= 0) {
    throw exportFailure("ffmpeg produced an empty or non-regular output.tmp.mp4.");
  }

  // 1) Full-stream decode gate.
  const decode = await runProcess(
    ffmpeg,
    ["-v", "error", "-xerror", "-i", outputPath, "-f", "null", "-"],
    options.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS,
  );
  if (decode.timedOut) {
    throw verifyFailure("ffmpeg -xerror decode check timed out.");
  }
  if (decode.code !== 0) {
    throw verifyFailure(
      `ffmpeg -xerror decode check failed with exit code ${String(decode.code)}: ${tail(decode.stderr)}`,
    );
  }
  if (decode.stderr.trim().length > 0) {
    throw verifyFailure(`ffmpeg -xerror decode check emitted errors: ${tail(decode.stderr)}`);
  }

  // 2) Exact stream-fact gate.
  const probe = await runProcess(
    ffprobe,
    [
      "-v",
      "error",
      "-count_frames",
      "-count_packets",
      "-show_format",
      "-show_streams",
      "-of",
      "json",
      outputPath,
    ],
    options.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS,
  );
  if (probe.timedOut) {
    throw verifyFailure("ffprobe timed out.");
  }
  if (probe.code !== 0) {
    throw verifyFailure(
      `ffprobe failed with exit code ${String(probe.code)}: ${tail(probe.stderr)}`,
    );
  }
  const probed = parseJsonObject(probe.stdout, "ffprobe");
  const streams = Array.isArray(probed["streams"])
    ? (probed["streams"] as ReadonlyArray<Readonly<Record<string, unknown>>>)
    : [];
  const format =
    probed["format"] !== null && typeof probed["format"] === "object"
      ? (probed["format"] as Readonly<Record<string, unknown>>)
      : {};
  const videoStream = streams.find((stream) => stream["codec_type"] === "video");
  if (videoStream === undefined) {
    throw verifyFailure("ffprobe found no video stream in the encoded MP4.");
  }

  const width = Number(videoStream["width"]);
  const height = Number(videoStream["height"]);
  if (width !== options.width || height !== options.height) {
    throw verifyFailure(
      `encoded video is ${width}x${height}, expected ${options.width}x${options.height}.`,
    );
  }
  const videoCodec = String(videoStream["codec_name"] ?? "");
  if (videoCodec !== "h264") {
    throw verifyFailure(`encoded video codec is ${JSON.stringify(videoCodec)}, expected h264.`);
  }
  const frameCount =
    positiveInteger(videoStream["nb_frames"]) ??
    positiveInteger(videoStream["nb_read_frames"]) ??
    positiveInteger(videoStream["nb_read_packets"]);
  if (frameCount !== options.expectedFrameCount) {
    throw verifyFailure(
      `encoded video has ${String(frameCount)} frames, expected ${options.expectedFrameCount}.`,
    );
  }
  const durationSec = Number(format["duration"]);
  const toleranceSec = Math.max(0.08, 1.5 / options.fps);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw verifyFailure(`encoded video reports a non-positive duration ${String(durationSec)}.`);
  }
  if (Math.abs(durationSec - expectedDurationSec) > toleranceSec) {
    throw verifyFailure(
      `encoded video duration ${durationSec.toFixed(6)}s differs from the expected ` +
        `${expectedDurationSec.toFixed(6)}s by more than ${toleranceSec.toFixed(3)}s.`,
    );
  }

  const audioRequested =
    options.audio !== null &&
    options.audio !== undefined &&
    (options.audio.narrationPath !== null || options.audio.bgmPath !== null);
  const audioStream = streams.find((stream) => stream["codec_type"] === "audio");
  if (audioRequested) {
    if (audioStream === undefined) {
      throw verifyFailure("audio was supplied but the encoded MP4 has no audio stream.");
    }
    const audioCodec = String(audioStream["codec_name"] ?? "");
    if (audioCodec !== "aac") {
      throw verifyFailure(`encoded audio codec is ${JSON.stringify(audioCodec)}, expected aac.`);
    }
    const audioDuration = Number(audioStream["duration"] ?? format["duration"]);
    if (!Number.isFinite(audioDuration) || audioDuration <= 0) {
      throw verifyFailure("the encoded audio stream has no positive duration.");
    }
  }

  const bytes = new Uint8Array(await readFile(outputPath));
  if (bytes.byteLength !== outputStats.size) {
    throw verifyFailure("the encoded MP4 changed size between verification and hashing.");
  }

  return {
    mp4Path: outputPath,
    sha256: sha256OfBytes(bytes),
    bytes: bytes.byteLength,
    ffprobe: {
      width,
      height,
      frameCount: frameCount as number,
      durationSec,
      videoCodec,
      audioCodec: audioStream === undefined ? null : String(audioStream["codec_name"] ?? ""),
      hasAudio: audioStream !== undefined,
    },
    decodeVerified: true,
  };
}
