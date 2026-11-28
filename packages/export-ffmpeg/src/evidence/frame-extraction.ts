// FP13-inspection-evidence-artifacts — bounded kinocut frame extraction.
//
// ACR-FACTORY-FP13-001 §6 item 1 / node §6: `extractFrames(artifact, indexes |
// times)` decodes frames through the kinocut transport ONLY (I-13: this client
// never spawns `ffmpeg`/`ffprobe`), writes each PNG into a bounded work
// directory under an allowed output root, and returns each frame by
// path/size/hash (AI-18: no raw bytes cross JSON/MCP).
//
// Every branch is fail-closed with a structured {@link ExportError}:
//   * index/time outside the probed frame range → FRAME_INDEX_OUT_OF_RANGE;
//   * kinocut extraction non-zero/timeout/missing output → FRAME_EXTRACTION_FAILED
//     (this is how a truncated/corrupt source fails);
//   * an output path outside the allowed roots or with a non-whitelisted type →
//     PATH_REJECTED;
//   * total output bytes over the I-4 ceiling → EVIDENCE_OUTPUT_LIMIT.
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import {
  DEFAULT_MAX_STDERR_BYTES,
  DEFAULT_MAX_STDOUT_BYTES,
  type KinocutFrameExtractionInvocation,
  type KinocutRawResult,
  type KinocutTransport,
} from "../contracts.js";
import { ExportError } from "../errors.js";
import { sha256OfBuffer } from "../hash.js";
import { createStdioKinocutTransport } from "../kinocut-transport.js";
import { createPathPolicy, validateInputPath, validateOutputPath } from "../paths.js";

/** Default outer wall-clock budget for one frame extraction (I-4). */
export const DEFAULT_FRAME_EXTRACTION_TIMEOUT_MS = 120_000;

/** Default total-output byte ceiling for one extraction batch (I-4). */
export const DEFAULT_EVIDENCE_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Request for {@link extractFrames}. Provide `indexes`, `times`, or both. */
export interface ExtractFramesRequest {
  /** Absolute path of the rendered video artifact to extract from. */
  readonly artifactPath: string;
  /** Frames per second used to convert an integer index to a timestamp. */
  readonly fps: number;
  /** Frame indexes to extract (integer, `0 <= index < frameCount`). */
  readonly indexes?: readonly number[];
  /** Frame timestamps in seconds to extract. */
  readonly times?: readonly number[];
  /** Known frame count; when omitted it is derived from the kinocut probe. */
  readonly frameCount?: number;
  /** Directory the PNG frames are written into (must exist or be creatable under a root). */
  readonly outputDir: string;
  /** Allowed path roots (I-3); the artifact and every frame must live under one. */
  readonly allowedRoots: readonly string[];
  /** Per-extraction timeout; defaults to {@link DEFAULT_FRAME_EXTRACTION_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** Total output byte ceiling (I-4); defaults to {@link DEFAULT_EVIDENCE_OUTPUT_BYTES}. */
  readonly maxOutputBytes?: number;
  /** stdout byte ceiling; defaults to {@link DEFAULT_MAX_STDOUT_BYTES}. */
  readonly maxStdoutBytes?: number;
  /** stderr byte ceiling; defaults to {@link DEFAULT_MAX_STDERR_BYTES}. */
  readonly maxStderrBytes?: number;
}

/** One extracted frame, referenced by path/size/hash (never by bytes). */
export interface ExtractedFrame {
  /** The requested index, or `null` when the frame was requested by timestamp. */
  readonly index: number | null;
  /** The timestamp used, in seconds. */
  readonly timeSeconds: number;
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/** Facts about the probed source artifact. */
export interface ExtractedArtifactFacts {
  readonly path: string;
  readonly fps: number;
  readonly frameCount: number;
  readonly durationSeconds: number;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/** Result of {@link extractFrames}. */
export interface ExtractFramesResult {
  readonly artifact: ExtractedArtifactFacts;
  readonly frames: readonly ExtractedFrame[];
  readonly totalBytes: number;
}

/** Options for {@link extractFrames}. */
export interface ExtractFramesOptions {
  /** Transport override; defaults to the local kinocut stdio CLI. */
  readonly transport?: KinocutTransport;
  /** Directory for the transient kinocut files. */
  readonly tempDir?: string;
  /** Injectable clock (ms). */
  readonly now?: () => number;
}

function invalid(message: string): ExportError {
  return new ExportError("INVALID_REQUEST", message);
}

/** Find and parse the JSON object kinocut prints (it may be preceded by a blank line). */
function parseEnvelope(stdout: string): Record<string, unknown> {
  const start = stdout.indexOf("{");
  if (start < 0) return {};
  try {
    const parsed = JSON.parse(stdout.slice(start)) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

interface RequestedFrame {
  readonly index: number | null;
  readonly timeSeconds: number;
  readonly fileName: string;
}

function collectRequested(request: ExtractFramesRequest, frameCount: number, duration: number): RequestedFrame[] {
  const requested: RequestedFrame[] = [];
  for (const index of request.indexes ?? []) {
    if (!Number.isInteger(index) || index < 0) {
      throw invalid(`frame index must be a non-negative integer, got ${String(index)}`);
    }
    if (index >= frameCount) {
      throw new ExportError(
        "FRAME_INDEX_OUT_OF_RANGE",
        `frame index ${index} is outside [0, ${frameCount}) for ${request.artifactPath}`,
      );
    }
    requested.push({ index, timeSeconds: index / request.fps, fileName: `frame-${index}.png` });
  }
  for (const time of request.times ?? []) {
    if (typeof time !== "number" || !Number.isFinite(time) || time < 0) {
      throw invalid(`frame time must be a non-negative finite number, got ${String(time)}`);
    }
    if (duration > 0 && time > duration + 1 / (request.fps * 2 + 1)) {
      throw new ExportError(
        "FRAME_INDEX_OUT_OF_RANGE",
        `frame time ${time}s is outside the ${duration}s duration of ${request.artifactPath}`,
      );
    }
    requested.push({
      index: null,
      timeSeconds: time,
      fileName: `frame-t${Math.round(time * 1000)}.png`,
    });
  }
  if (requested.length === 0) {
    throw invalid("extractFrames requires at least one index or time");
  }
  return requested;
}

/**
 * Extract frames from `request.artifactPath` through the kinocut transport.
 *
 * @throws ExportError with a stable `code` on any failure.
 */
export async function extractFrames(
  request: ExtractFramesRequest,
  options: ExtractFramesOptions = {},
): Promise<ExtractFramesResult> {
  if (request === null || typeof request !== "object") {
    throw invalid("extractFrames request must be an object");
  }
  if (typeof request.fps !== "number" || !Number.isFinite(request.fps) || request.fps <= 0) {
    throw invalid(`extractFrames fps must be a positive number, got ${String(request.fps)}`);
  }
  if (typeof request.outputDir !== "string" || request.outputDir.length === 0) {
    throw invalid("extractFrames outputDir must be a non-empty absolute path");
  }

  const timeoutMs = request.timeoutMs ?? DEFAULT_FRAME_EXTRACTION_TIMEOUT_MS;
  const maxOutputBytes = request.maxOutputBytes ?? DEFAULT_EVIDENCE_OUTPUT_BYTES;
  const maxStdoutBytes = request.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  const maxStderrBytes = request.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;

  const policy = createPathPolicy(request.allowedRoots, ["png"]);
  const realArtifactPath = validateInputPath(policy, request.artifactPath);

  const transport =
    options.transport ??
    createStdioKinocutTransport(options.tempDir !== undefined ? { tempDir: options.tempDir } : {});

  // A cheap `kino info` probe bounds the requested range before any extraction,
  // and fails the whole call closed for a truncated/corrupt source.
  let probeRaw: KinocutRawResult;
  try {
    probeRaw = await transport.probe({
      operation: "probe",
      inputPath: realArtifactPath,
      timeoutMs,
      maxStdoutBytes,
      maxStderrBytes,
    });
  } catch (error) {
    throw new ExportError(
      "PROBE_FAILED",
      `could not probe ${realArtifactPath} before extraction: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
  if (probeRaw.timedOut || probeRaw.exitCode !== 0) {
    throw new ExportError(
      "PROBE_FAILED",
      `kinocut probe of ${realArtifactPath} failed (exit ${probeRaw.exitCode}): ${probeRaw.stderr || probeRaw.stdout}`,
    );
  }
  const probeEnvelope = parseEnvelope(probeRaw.stdout);
  const data =
    probeEnvelope["data"] !== null && typeof probeEnvelope["data"] === "object"
      ? (probeEnvelope["data"] as Record<string, unknown>)
      : {};
  if (probeEnvelope["success"] !== true) {
    throw new ExportError(
      "PROBE_FAILED",
      `kinocut probe did not report success for ${realArtifactPath}`,
    );
  }
  const durationSeconds = asFiniteNumber(data["duration"]) ?? 0;
  const probedFps = asFiniteNumber(data["fps"]);
  const frameCount =
    request.frameCount ??
    (probedFps !== null && durationSeconds > 0 ? Math.round(durationSeconds * probedFps) : 0);
  if (frameCount <= 0) {
    throw new ExportError(
      "PROBE_FAILED",
      `could not determine a positive frame count for ${realArtifactPath}`,
    );
  }

  const requested = collectRequested(request, frameCount, durationSeconds);

  mkdirSync(request.outputDir, { recursive: true });

  const frames: ExtractedFrame[] = [];
  let totalBytes = 0;
  for (const item of requested) {
    const outputPath = validateOutputPath(policy, join(request.outputDir, item.fileName));
    if (existsSync(outputPath)) {
      rmSync(outputPath, { force: true });
    }
    const invocation: KinocutFrameExtractionInvocation = {
      operation: "extract-frame",
      inputPath: realArtifactPath,
      outputPath,
      timeSeconds: item.timeSeconds,
      timeoutMs,
      maxStdoutBytes,
      maxStderrBytes,
    };
    const raw = await transport.extractFrame(invocation);
    if (raw.timedOut) {
      throw new ExportError(
        "KINOCUT_TIMEOUT",
        `frame extraction at ${item.timeSeconds}s exceeded the ${timeoutMs} ms budget`,
      );
    }
    const envelope = parseEnvelope(raw.stdout);
    if (raw.exitCode !== 0 || envelope["success"] === false) {
      const message =
        typeof (envelope["error"] as { message?: unknown } | undefined)?.message === "string"
          ? String((envelope["error"] as { message?: unknown }).message)
          : raw.stderr || raw.stdout;
      throw new ExportError(
        "FRAME_EXTRACTION_FAILED",
        `kinocut extract-frame failed at ${item.timeSeconds}s: ${message}`,
      );
    }
    if (!existsSync(outputPath)) {
      throw new ExportError(
        "FRAME_EXTRACTION_FAILED",
        `kinocut reported success but wrote no frame at ${outputPath}`,
      );
    }
    const sizeBytes = statSync(outputPath).size;
    if (sizeBytes <= 0) {
      throw new ExportError("FRAME_EXTRACTION_FAILED", `extracted frame is empty: ${outputPath}`);
    }
    totalBytes += sizeBytes;
    if (totalBytes > maxOutputBytes) {
      throw new ExportError(
        "EVIDENCE_OUTPUT_LIMIT",
        `extracted frames exceed the ${maxOutputBytes}-byte I-4 output ceiling`,
      );
    }
    const sha256 = sha256OfBuffer(readFileSync(outputPath));
    frames.push({ index: item.index, timeSeconds: item.timeSeconds, path: outputPath, sizeBytes, sha256 });
  }

  const artifactBytes = statSync(realArtifactPath).size;
  return {
    artifact: {
      path: realArtifactPath,
      fps: request.fps,
      frameCount,
      durationSeconds,
      sizeBytes: artifactBytes,
      sha256: sha256OfBuffer(readFileSync(realArtifactPath)),
    },
    frames,
    totalBytes,
  };
}
