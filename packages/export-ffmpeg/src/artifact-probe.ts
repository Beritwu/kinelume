// FP05-kinocut-artifact-probe — production artifact-probe factory.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP05-kinocut-artifact-probe.md §6/§9/§10.
//   - docs/construction/architecture-changes/ACR-FACTORY-FP05-001.md §6 items 1-5
//     (ellipsis) and ACR-FACTORY-FP05-FIX-01.md §6 (the binding version, which
//     amends the supported-build rule to a (version, capability) pair and adds
//     the opt-in exact probe).
//   - ARCHITECTURE.md §3 I-4 (bounded media subprocess) and I-13 (kinocut is the
//     sole FFmpeg call point). This module never spawns `ffmpeg`/`ffprobe`; it
//     reaches the container facts only through the injected `KinocutTransport`.
//
// What this factory closes: the zero-argument production root previously shipped
// `unavailableArtifactProbe`, so `validate` refused in production. This factory
// maps a real `kino --format json info <file> --exact` observation to the N06-02
// `DeliveryArtifactFacts` schema, under the supported-build gate, failing closed
// on every branch that cannot measure a fact.
//
// Non-negotiables carried from the ACRs:
//   - Supported build is a PAIR: observed `--version` string == the pin AND the
//     `exact-probe` capability. Either missing/mismatching fails closed.
//   - `frameCount` comes only from `frame_count` with `frame_count_source` ===
//     "decoded"; `duration x fps` is NEVER a substitute.
//   - `frameRate` is the raw `r_frame_rate` parsed to a rational without
//     rounding; an absent/unparseable rate is `frameRate: null` (the delivery
//     gate decides), never fabricated.
//   - Facts come only from the real Kinocut CLI, never from `expectedSpec` or a
//     harness injection.
//   - Every call is bounded (outer timeout, stdout/stderr byte caps, process-tree
//     termination via the shared `runBoundedProcess` inside the transport).
import { readFileSync, statSync } from "node:fs";

import type { ArtifactProbePort, ArtifactProbeRequest, ArtifactProbeResult } from "@motion/core";
import type {
  AudioTrackSpec,
  DeliveryArtifactFacts,
  FrameRate,
  VideoStreamSpec,
} from "@motion/verifier";

import {
  DEFAULT_EXACT_PROBE_TIMEOUT_MS,
  DEFAULT_MAX_STDERR_BYTES,
  DEFAULT_MAX_STDOUT_BYTES,
  KINOCUT_EXACT_TIMEOUT_ENV,
  PINNED_KINOCUT_VERSION,
  type KinocutRawResult,
  type KinocutTransport,
} from "./contracts.js";
import { ExportError, type ExportErrorCode } from "./errors.js";
import { sha256OfBuffer } from "./hash.js";
import { createPathPolicy, validateInputPath } from "./paths.js";

/** The subset of the `kino --format json info` payload this factory consumes. */
interface KinocutInfoData {
  readonly duration?: unknown;
  readonly width?: unknown;
  readonly height?: unknown;
  readonly codec?: unknown;
  readonly audio_codec?: unknown;
  readonly audio_sample_rate?: unknown;
  readonly format?: unknown;
  readonly frame_count?: unknown;
  readonly frame_count_source?: unknown;
  readonly r_frame_rate?: unknown;
  readonly avg_frame_rate?: unknown;
  readonly [key: string]: unknown;
}

/** Parsed `kino --format json info` envelope. */
interface KinocutInfoOutput {
  readonly success?: unknown;
  readonly data?: unknown;
  readonly error?: {
    readonly code?: unknown;
    readonly message?: unknown;
  };
}

/**
 * Options for {@link createKinocutArtifactProbe}.
 *
 * `resolveArtifactPath` is the one seam the ACR abbreviates as
 * `createKinocutArtifactProbe(transport)`: the adapter package must not read the
 * project store (boundary rule C), yet the frozen `targetRef` grammar
 * (`artifact:<hash>` / `shot:<id>`) carries no filesystem path. The composition
 * root supplies the resolver; the factory owns the gate, the argv and the
 * mapping.
 */
export interface KinocutArtifactProbeOptions {
  /** Resolve the request target to a candidate absolute artifact path. */
  readonly resolveArtifactPath: (request: ArtifactProbeRequest) => string | Promise<string>;
  /** Allowed path roots the resolved artifact must live under (I-3). */
  readonly allowedRoots: readonly string[];
  /** Exact-probe outer wall-clock timeout in ms; env-overridable default. */
  readonly exactTimeoutMs?: number;
  /** stdout byte ceiling; defaults to {@link DEFAULT_MAX_STDOUT_BYTES}. */
  readonly maxStdoutBytes?: number;
  /** stderr byte ceiling; defaults to {@link DEFAULT_MAX_STDERR_BYTES}. */
  readonly maxStderrBytes?: number;
}

function probeError(code: ExportErrorCode, message: string, cause?: unknown): ExportError {
  return new ExportError(code, message, cause === undefined ? {} : { cause });
}

/** Resolve the exact-probe outer timeout (explicit > env > safe default). */
export function resolveExactProbeTimeoutMs(explicit?: number): number {
  if (typeof explicit === "number" && Number.isSafeInteger(explicit) && explicit > 0) {
    return explicit;
  }
  const raw = process.env[KINOCUT_EXACT_TIMEOUT_ENV];
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_EXACT_PROBE_TIMEOUT_MS;
}

/**
 * Parse a raw ffprobe-style rate string into a rational, without rounding.
 *
 * `"24000/1001"` -> `{ numerator: 24000, denominator: 1001 }`. A `null`, a
 * non-string, a non-`n/d` shape, a non-integer component, or a non-positive
 * numerator/denominator yields `null` (the delivery gate owns the decision).
 */
export function parseRationalFrameRate(value: unknown): FrameRate | null {
  if (typeof value !== "string") return null;
  const match = /^(\d+)\/(\d+)$/.exec(value.trim());
  if (match === null) return null;
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  if (
    !Number.isSafeInteger(numerator) ||
    !Number.isSafeInteger(denominator) ||
    numerator <= 0 ||
    denominator <= 0
  ) {
    return null;
  }
  return { numerator, denominator };
}

function requireFiniteNonNegative(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw probeError("PROBE_FAILED", `kinocut info did not report a usable ${label}`);
  }
  return value;
}

function requireVideoCodec(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw probeError("PROBE_FAILED", "kinocut info did not report a video codec");
  }
  return value;
}

/**
 * Derive the decoded frame count, failing closed on anything but a real decoded
 * count. `duration x fps` is never used (ACR-FACTORY-FP05-FIX-01 §6 item 4).
 */
function decodeFrameCount(data: KinocutInfoData): number {
  const source = data.frame_count_source;
  if (source !== "decoded") {
    throw probeError(
      "PROBE_FRAME_COUNT_UNMEASURED",
      `kinocut info frame_count is not a decoded count (frame_count_source=${JSON.stringify(source)})`,
    );
  }
  const count = data.frame_count;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
    throw probeError(
      "PROBE_FRAME_COUNT_UNMEASURED",
      `kinocut info reported no usable decoded frame_count (got ${JSON.stringify(count)})`,
    );
  }
  return count;
}

function parseAudioTracks(data: KinocutInfoData): readonly AudioTrackSpec[] {
  const codec = data.audio_codec;
  if (typeof codec !== "string" || codec.trim().length === 0) {
    return [];
  }
  const sampleRate = data.audio_sample_rate;
  return [
    typeof sampleRate === "number" && Number.isFinite(sampleRate) && sampleRate > 0
      ? { codec, sampleRate }
      : { codec },
  ];
}

function mapFacts(input: {
  readonly data: KinocutInfoData;
  readonly contentHash: string;
  readonly sizeBytes: number;
  readonly videoDurationSeconds: number | null;
}): DeliveryArtifactFacts {
  const { data } = input;
  const width = requireFiniteNonNegative(data.width, "width");
  const height = requireFiniteNonNegative(data.height, "height");
  const durationSeconds = requireFiniteNonNegative(data.duration, "duration");
  const video: VideoStreamSpec = { codec: requireVideoCodec(data.codec) };

  return {
    width,
    height,
    frameRate: parseRationalFrameRate(data.r_frame_rate),
    frameCount: decodeFrameCount(data),
    video,
    audioTracks: parseAudioTracks(data),
    durationSeconds,
    videoDurationSeconds: input.videoDurationSeconds,
    audioDurationSeconds: null,
    integrity: {
      readable: true,
      sizeBytes: input.sizeBytes,
      contentHash: input.contentHash,
    },
    // Loudness/true-peak/silence/black-segment/perceptual facts belong to FP12;
    // this probe reports "not measured" (`null`) rather than inventing a value
    // (FP51: an empty array would mean "measured and clean").
    loudnessLufs: null,
    truePeakDbtp: null,
    silenceSegments: null,
    blackSegments: null,
    maskingWarnings: null,
  };
}

/** Build the human-readable measurement evidence note carried on the ref. */
function buildEvidenceNote(input: {
  readonly raw: KinocutRawResult;
  readonly data: KinocutInfoData;
}): string {
  const { raw, data } = input;
  const container = typeof data.format === "string" ? data.format : "";
  const rFrameRate = typeof data.r_frame_rate === "string" ? data.r_frame_rate : "";
  const avgFrameRate = typeof data.avg_frame_rate === "string" ? data.avg_frame_rate : "";
  const vfrSuspected = rFrameRate !== avgFrameRate && avgFrameRate.length > 0;
  return [
    `kinocut=${raw.kinocutVersion ?? "null"}`,
    "capability=exact-probe",
    `executable=${raw.command}`,
    `container=${container}`,
    `r_frame_rate=${rFrameRate}`,
    `avg_frame_rate=${avgFrameRate}`,
    `vfr_suspected=${vfrSuspected}`,
  ].join("; ");
}

function parseInfoOutput(raw: KinocutRawResult): KinocutInfoData {
  const trimmed = raw.stdout.trim();
  const candidate = trimmed.startsWith("{")
    ? trimmed
    : trimmed.slice(Math.max(0, trimmed.indexOf("{")));
  let parsed: KinocutInfoOutput;
  try {
    parsed = JSON.parse(candidate) as KinocutInfoOutput;
  } catch (error) {
    throw probeError(
      "PROBE_FAILED",
      `artifact probe did not return valid JSON (exit ${raw.exitCode})`,
      error,
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw probeError("PROBE_FAILED", "artifact probe returned no JSON object");
  }
  if (parsed.success !== true) {
    throw probeError(
      "PROBE_FAILED",
      `artifact probe did not report success: ${
        typeof parsed.error?.message === "string"
          ? parsed.error.message
          : JSON.stringify(parsed.success)
      }`,
    );
  }
  const data = parsed.data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw probeError(
      "PROBE_FAILED",
      "artifact probe reported success but carried no container data",
    );
  }
  return data as KinocutInfoData;
}

/**
 * Enforce the supported-build gate: the observed `--version` string must equal
 * the pin AND the `exact-probe` capability must be attested. Either missing or
 * mismatching fails closed with a structured error and no facts
 * (ACR-FACTORY-FP05-FIX-01 §6 item 1).
 */
function assertSupportedBuild(raw: KinocutRawResult): void {
  if (raw.kinocutVersion !== PINNED_KINOCUT_VERSION) {
    throw probeError(
      "KINOCUT_BUILD_UNSUPPORTED",
      `unsupported kinocut build: observed version ${JSON.stringify(raw.kinocutVersion)} is not the pinned ${JSON.stringify(PINNED_KINOCUT_VERSION)}`,
    );
  }
  if (raw.capabilities?.exactProbe !== true) {
    throw probeError(
      "KINOCUT_BUILD_UNSUPPORTED",
      `unsupported kinocut build: the exact-probe capability (kino info --help contains --exact) is not attested`,
    );
  }
}

async function runExactProbe(
  transport: KinocutTransport,
  inputPath: string,
  options: KinocutArtifactProbeOptions,
): Promise<KinocutRawResult> {
  try {
    return await transport.probe({
      operation: "probe",
      inputPath,
      exact: true,
      timeoutMs: resolveExactProbeTimeoutMs(options.exactTimeoutMs),
      maxStdoutBytes: options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES,
      maxStderrBytes: options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES,
    });
  } catch (error) {
    if (error instanceof ExportError) {
      if (error.code === "KINOCUT_FAILED") {
        throw probeError(
          "PROBE_UNAVAILABLE",
          `kinocut could not be started for the artifact probe: ${error.message}`,
          error,
        );
      }
      // Timeout / output-limit are already structured and carry no facts.
      throw error;
    }
    throw probeError(
      "PROBE_UNAVAILABLE",
      `kinocut artifact probe could not be run: ${
        error instanceof Error ? error.message : String(error)
      }`,
      error,
    );
  }
}

/**
 * Create the production artifact-probe: a real kinocut `info --exact` read
 * mapped to the N06-02 fact schema under the supported-build gate.
 *
 * @throws ExportError, at call time, with a stable `code` on every fail-closed
 *   branch (see {@link EXPORT_ERROR_CODES}); it never returns fabricated facts.
 */
export function createKinocutArtifactProbe(
  transport: KinocutTransport,
  options: KinocutArtifactProbeOptions,
): ArtifactProbePort {
  const policy = createPathPolicy(options.allowedRoots);

  return async (request: ArtifactProbeRequest): Promise<ArtifactProbeResult> => {
    const candidate = await options.resolveArtifactPath(request);

    // I-3: realpath + prefix lock + symlink refusal + sensitive-dir blacklist,
    // and (via validateInputPath) a missing file fails closed.
    let realPath: string;
    try {
      realPath = validateInputPath(policy, candidate);
    } catch (error) {
      if (error instanceof ExportError && error.code === "PATH_REJECTED") {
        throw error;
      }
      throw probeError(
        "PROBE_FAILED",
        `artifact path could not be validated: ${error instanceof Error ? error.message : String(error)}`,
        error,
      );
    }

    let sizeBytes: number;
    let contentHash: string;
    try {
      sizeBytes = statSync(realPath).size;
      contentHash = sha256OfBuffer(readFileSync(realPath));
    } catch (error) {
      throw probeError("PROBE_FAILED", `artifact is missing or unreadable: ${realPath}`, error);
    }

    const raw = await runExactProbe(transport, realPath, options);

    if (raw.timedOut) {
      throw probeError(
        "KINOCUT_TIMEOUT",
        `artifact probe exceeded the ${resolveExactProbeTimeoutMs(options.exactTimeoutMs)} ms budget`,
      );
    }

    // The build gate runs before the exit-code check so an unsupported build is
    // reported as such (a stock build rejects `--exact` at argument parsing).
    assertSupportedBuild(raw);

    if (raw.exitCode !== 0) {
      throw probeError(
        "PROBE_FAILED",
        `artifact probe exited with code ${raw.exitCode}: ${(raw.stderr || raw.stdout).slice(0, 500)}`,
      );
    }

    const data = parseInfoOutput(raw);

    const facts = mapFacts({
      data,
      contentHash,
      sizeBytes,
      // kinocut `info` reports a single container duration; per-stream
      // durations are not measured and are reported as null, not fabricated.
      videoDurationSeconds: null,
    });

    return {
      renderedArtifactRef: {
        casRef: contentHash,
        note: buildEvidenceNote({ raw, data }),
      },
      facts,
    };
  };
}
