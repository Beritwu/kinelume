// N05-04 FFmpeg On-Demand Export — the sole public entry point.
//
// `exportViaKinocut` is the ONLY supported way for any other package to obtain
// audio/video post-processing (I-13). It validates paths and quotas client-side,
// then delegates the actual FFmpeg work to kinocut over stdio. It calls no
// FFmpeg binary and builds no filtergraph string.
import { createDiagnostic, type DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import { readFileSync, statSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";

import {
  DEFAULT_EXPORT_TIMEOUT_MS,
  DEFAULT_MAX_STDERR_BYTES,
  DEFAULT_MAX_STDOUT_BYTES,
  PINNED_KINOCUT_PATCHED_SOURCE_SHA,
  type ContentHash,
  type ExportArtifact,
  type ExportFrameEvidence,
  type ExportRequest,
  type ExportResult,
  type ExportViaKinocutOptions,
  type ImageSequenceExportRequest,
  type KinocutExportOperation,
  type KinocutImageSequenceInvocation,
  type KinocutInvocation,
  type KinocutRawResult,
  type KinocutTimeline,
  type KinocutTrack,
  type KinocutTransport,
  type TimelineExportRequest,
} from "./contracts.js";
import { ExportError } from "./errors.js";
import { canonicalJsonStringify, isContentHash, sha256OfBuffer, sha256OfText } from "./hash.js";
import { createStdioKinocutTransport } from "./kinocut-transport.js";
import {
  assertNoSelfOverwrite,
  assertProducedArtifact,
  createPathPolicy,
  validateInputPath,
  validateOutputPath,
} from "./paths.js";

/** The subset of kinocut's `EditResult` JSON this client consumes. */
interface KinocutEditOutput {
  readonly success?: boolean;
  readonly output_path?: string;
  readonly duration?: number | null;
  readonly resolution?: string | null;
  readonly format?: string | null;
  readonly warnings?: readonly string[];
  readonly thumbnail_base64?: string | null;
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
  };
  readonly [key: string]: unknown;
}

function invalid(message: string): ExportError {
  return new ExportError("INVALID_REQUEST", message);
}

/** Collect every clip source path in a timeline, in document order. */
export function extractClipSources(timeline: KinocutTimeline): string[] {
  const sources: string[] = [];
  const tracks = timeline.tracks;
  if (!Array.isArray(tracks)) return sources;
  for (const track of tracks as readonly KinocutTrack[]) {
    const clips = track.clips;
    if (!Array.isArray(clips)) continue;
    for (const clip of clips) {
      if (clip && typeof clip.source === "string") {
        sources.push(clip.source);
      }
    }
  }
  return sources;
}

function assertValidOutputSpec(outputSpec: unknown): asserts outputSpec is {
  readonly outputPath: string;
} {
  if (outputSpec === null || typeof outputSpec !== "object") {
    throw invalid("request.outputSpec must be an object");
  }
  const candidate = outputSpec as { readonly outputPath?: unknown };
  if (typeof candidate.outputPath !== "string" || candidate.outputPath.length === 0) {
    throw invalid("request.outputSpec.outputPath must be a non-empty absolute path");
  }
}

function assertValidRequest(request: ExportRequest): void {
  if (request === null || typeof request !== "object") {
    throw invalid("request must be an object with `timeline` or `imageSequence`, plus `outputSpec`");
  }
  const timeline = (request as { readonly timeline?: unknown }).timeline;
  const imageSequence = (request as { readonly imageSequence?: unknown }).imageSequence;
  if ((timeline === undefined) === (imageSequence === undefined)) {
    throw invalid("request must carry exactly one of `timeline` or `imageSequence`");
  }
  if (timeline !== undefined && (timeline === null || typeof timeline !== "object")) {
    throw invalid("request.timeline must be an object");
  }
  if (imageSequence !== undefined) {
    if (imageSequence === null || typeof imageSequence !== "object") {
      throw invalid("request.imageSequence must be an object");
    }
    const frames = (imageSequence as { readonly frames?: unknown }).frames;
    if (!Array.isArray(frames) || frames.length === 0) {
      throw invalid("request.imageSequence.frames must be a non-empty ordered array");
    }
    for (const frame of frames) {
      if (frame === null || typeof frame !== "object") {
        throw invalid("request.imageSequence.frames entries must be objects");
      }
      const value = frame as { readonly path?: unknown; readonly contentHash?: unknown };
      if (typeof value.path !== "string" || value.path.length === 0) {
        throw invalid("request.imageSequence.frames[].path must be a non-empty path");
      }
      if (!isContentHash(value.contentHash)) {
        throw invalid("request.imageSequence.frames[].contentHash must be a `sha256:` address");
      }
    }
    const fps = (imageSequence as { readonly fps?: unknown }).fps;
    if (typeof fps !== "number" || !Number.isInteger(fps) || fps < 1 || fps > 60) {
      throw new ExportError(
        "IMAGE_SEQUENCE_FPS_UNSUPPORTED",
        `image-sequence v1 supports integer frame rates in [1, 60]; got ${JSON.stringify(fps)}`,
      );
    }
  }
  assertValidOutputSpec((request as { readonly outputSpec?: unknown }).outputSpec);
}

const MIME_BY_FORMAT: Readonly<Record<string, string>> = {
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  mov: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  gif: "image/gif",
  webp: "image/webp",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  aac: "audio/aac",
  m4a: "audio/mp4",
};

function mimeTypeFor(pathOrFormat: string): string {
  const ext = (extname(pathOrFormat).replace(/^\./, "") || pathOrFormat).toLowerCase();
  return MIME_BY_FORMAT[ext] ?? "application/octet-stream";
}

/** Formats this client accepts as a declared output container. */
const SUPPORTED_FORMATS: ReadonlySet<string> = new Set(Object.keys(MIME_BY_FORMAT));

/**
 * ffprobe container-family tokens per accepted format. Used to cross-check that
 * kinocut's probe of the artifact on disk agrees with the declared container,
 * so a "format lie" cannot pass. A format absent here is simply not family-
 * checked (the probe succeeding is still required).
 */
const CONTAINER_FAMILY: Readonly<Record<string, readonly string[]>> = {
  mp4: ["mp4", "mov", "m4a", "3gp", "3g2", "mj2"],
  m4v: ["mp4", "mov", "m4a", "3gp", "3g2", "mj2"],
  mov: ["mp4", "mov", "m4a", "3gp", "3g2", "mj2"],
  webm: ["webm", "matroska"],
  mkv: ["webm", "matroska"],
  gif: ["gif"],
  webp: ["webp"],
  png: ["png", "apng", "image2"],
  jpg: ["mjpeg", "jpeg", "image2"],
  jpeg: ["mjpeg", "jpeg", "image2"],
  wav: ["wav"],
  mp3: ["mp3"],
  aac: ["aac"],
  m4a: ["mp4", "mov", "m4a", "ipod"],
};

function normalizeFormat(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/** The container a path's extension implies, or `null` when it has none/unknown. */
function formatFromPath(path: string): string | null {
  const ext = normalizeFormat(extname(path).replace(/^\./, ""));
  return ext !== null && SUPPORTED_FORMATS.has(ext) ? ext : null;
}

function truncate(text: string, max = 2000): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}

function malformed(message: string, cause?: unknown): ExportError {
  return new ExportError("KINOCUT_MALFORMED_OUTPUT", message, {
    ...(cause === undefined ? {} : { cause }),
    diagnostic: createDiagnostic({
      phase: "encode",
      severity: "error",
      code: "KINOCUT_MALFORMED_OUTPUT",
      message,
    }),
  });
}

/**
 * Require a response that explicitly, unambiguously reports success and a
 * supported container format that agrees with the request and the output path.
 *
 * A missing `success` flag is NOT success: the old `success === false` check let
 * any payload without the flag (or with a non-boolean value) fall through and be
 * treated as a valid artifact.
 */
function assertSuccessfulResponse(parsed: KinocutEditOutput, expectedFormat: string | null): void {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw malformed("kinocut response is not a JSON object");
  }
  if (parsed.success === false) {
    throw new ExportError(
      "KINOCUT_FAILED",
      `kinocut reported failure: ${parsed.error?.message ?? "unknown error"}`,
      {
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: parsed.error?.code ?? "KINOCUT_FAILED",
          message: parsed.error?.message ?? "kinocut reported failure",
        }),
      },
    );
  }
  if (parsed.success !== true) {
    throw malformed(
      `kinocut response did not report success:true (got ${JSON.stringify(parsed.success)})`,
    );
  }
  const reported = normalizeFormat(parsed.format);
  if (reported === null) {
    throw malformed("kinocut response omitted a container format");
  }
  if (!SUPPORTED_FORMATS.has(reported)) {
    throw malformed(`kinocut reported an unsupported container format: ${reported}`);
  }
  if (expectedFormat !== null && reported !== expectedFormat) {
    throw malformed(`kinocut reported format "${reported}" but "${expectedFormat}" was requested`);
  }
}

/** Parse a probe (`kino info`) payload, failing closed on any unreadable shape. */
function parseProbeOutput(stdout: string): KinocutEditOutput {
  const trimmed = stdout.trim();
  const candidate = trimmed.startsWith("{")
    ? trimmed
    : trimmed.slice(Math.max(0, trimmed.indexOf("{")));
  try {
    return JSON.parse(candidate) as KinocutEditOutput;
  } catch (error) {
    throw new ExportError(
      "OUTPUT_INVALID",
      `artifact probe was not valid JSON: ${truncate(stdout, 500)}`,
      {
        cause: error,
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: "OUTPUT_INVALID",
          message: "artifact probe did not return valid JSON",
        }),
      },
    );
  }
}

function containerMatches(probedFormat: string, expectedFormat: string): boolean {
  const family = CONTAINER_FAMILY[expectedFormat];
  if (family === undefined) return true;
  const tokens = probedFormat
    .toLowerCase()
    .split(",")
    .map((token) => token.trim());
  return family.some((candidate) => tokens.includes(candidate));
}

function parseKinocutOutput(stdout: string): KinocutEditOutput {
  const trimmed = stdout.trim();
  const candidate = trimmed.startsWith("{")
    ? trimmed
    : trimmed.slice(Math.max(0, trimmed.indexOf("{")));
  try {
    return JSON.parse(candidate) as KinocutEditOutput;
  } catch (error) {
    throw new ExportError(
      "KINOCUT_MALFORMED_OUTPUT",
      `could not parse kinocut stdout as JSON: ${truncate(stdout, 500)}`,
      {
        cause: error,
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: "KINOCUT_MALFORMED_OUTPUT",
          message: "kinocut returned output that is not valid JSON",
        }),
      },
    );
  }
}

/** Identity fields a result records in place of a timeline hash. */
interface ExportIdentity {
  readonly operation: KinocutExportOperation;
  readonly timelineHash?: ContentHash;
  readonly frameListHash?: ContentHash;
}

function buildResult(
  raw: KinocutRawResult,
  parsed: KinocutEditOutput,
  bytes: Buffer,
  identity: ExportIdentity,
  inputBytes: number,
  realOutputPath: string,
): ExportResult {
  let sizeBytes = bytes.byteLength;
  try {
    sizeBytes = statSync(realOutputPath).size;
  } catch {
    // keep the buffer length as a fallback
  }

  const format = typeof parsed.format === "string" ? parsed.format : null;
  const artifact: ExportArtifact = {
    path: realOutputPath,
    contentHash: sha256OfBuffer(bytes),
    sizeBytes,
    mimeType: mimeTypeFor(format ?? realOutputPath),
    durationSeconds: typeof parsed.duration === "number" ? parsed.duration : null,
    resolution: typeof parsed.resolution === "string" ? parsed.resolution : null,
  };

  const diagnostics: DiagnosticEnvelope[] = [];
  for (const warning of parsed.warnings ?? []) {
    diagnostics.push(
      createDiagnostic({
        phase: "encode",
        severity: "warning",
        code: "KINOCUT_WARNING",
        message: warning,
      }),
    );
  }
  diagnostics.push(
    createDiagnostic({
      phase: "encode",
      severity: "info",
      code: "EXPORT_COMPLETED",
      message: `kinocut produced ${artifact.sizeBytes} bytes at ${realOutputPath}`,
    }),
  );

  let frameEvidence: ExportFrameEvidence | null = null;
  const thumbnail = parsed.thumbnail_base64;
  if (typeof thumbnail === "string" && thumbnail.length > 0) {
    const jpeg = Buffer.from(thumbnail, "base64");
    frameEvidence = {
      kind: "first-frame-thumbnail",
      encoding: "base64-jpeg",
      data: thumbnail,
      contentHash: sha256OfBuffer(jpeg),
    };
  }

  return {
    inputTimelineHash: identity.timelineHash ?? identity.frameListHash ?? "",
    invocation: {
      operation: identity.operation,
      command: raw.command,
      argv: raw.argv,
      kinocutVersion: raw.kinocutVersion,
      ...(identity.timelineHash !== undefined ? { timelineHash: identity.timelineHash } : {}),
      ...(identity.frameListHash !== undefined ? { frameListHash: identity.frameListHash } : {}),
      patchedSourceSha:
        raw.capabilities?.exactImageSequence === true ? PINNED_KINOCUT_PATCHED_SOURCE_SHA : null,
      capabilities: raw.capabilities ?? null,
    },
    output: artifact,
    resourceUsage: {
      wallClockMs: raw.wallClockMs,
      stdoutBytes: raw.stdoutBytes,
      stderrBytes: raw.stderrBytes,
      timelineBytes: inputBytes,
    },
    frameEvidence,
    diagnostics,
  };
}

/** Read the produced artifact, mapping a missing/unreadable file to a stable error. */
function readArtifactBytes(realOutputPath: string): Buffer {
  try {
    return readFileSync(realOutputPath);
  } catch (error) {
    throw new ExportError(
      "OUTPUT_UNREADABLE",
      `kinocut reported success but the output is unreadable: ${realOutputPath}`,
      {
        cause: error,
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: "OUTPUT_UNREADABLE",
          message: `output artifact is missing or unreadable: ${realOutputPath}`,
        }),
      },
    );
  }
}

/**
 * Prove the produced bytes are a real, readable media container by probing the
 * artifact through kinocut's `info` (ffprobe-backed) — the node's authorized
 * validation path. Fails closed on a missing/failing probe, an unreadable probe
 * payload, a probe that reports failure, or a probed container family that
 * disagrees with the declared format.
 */
async function assertContainerValid(
  transport: KinocutTransport,
  realOutputPath: string,
  expectedFormat: string | null,
  invocation: Pick<KinocutInvocation, "timeoutMs" | "maxStdoutBytes" | "maxStderrBytes">,
): Promise<void> {
  let raw: KinocutRawResult;
  try {
    raw = await transport.probe({
      operation: "probe",
      inputPath: realOutputPath,
      timeoutMs: invocation.timeoutMs,
      maxStdoutBytes: invocation.maxStdoutBytes,
      maxStderrBytes: invocation.maxStderrBytes,
    });
  } catch (error) {
    throw new ExportError(
      "OUTPUT_INVALID",
      `could not validate the exported artifact via kinocut probe: ${
        error instanceof Error ? error.message : String(error)
      }`,
      {
        cause: error,
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: "OUTPUT_INVALID",
          message: "artifact validation probe could not be run (failing closed)",
        }),
      },
    );
  }

  const fail = (message: string): never => {
    throw new ExportError("OUTPUT_INVALID", message, {
      diagnostic: createDiagnostic({
        phase: "encode",
        severity: "error",
        code: "OUTPUT_INVALID",
        message,
      }),
    });
  };

  if (raw.timedOut) {
    fail(`artifact validation probe exceeded the ${invocation.timeoutMs} ms budget`);
  }
  if (raw.exitCode !== 0) {
    fail(
      `artifact validation probe exited with code ${raw.exitCode}: ${truncate(
        raw.stderr || raw.stdout,
        500,
      )}`,
    );
  }

  const probe = parseProbeOutput(raw.stdout);
  if (probe === null || typeof probe !== "object" || Array.isArray(probe)) {
    fail("artifact validation probe returned no object");
  }
  if (probe.success !== true) {
    fail(
      `artifact validation probe did not report success: ${
        probe.error?.message ?? JSON.stringify(probe.success)
      }`,
    );
  }
  const data = probe.data;
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    fail("artifact validation probe reported success but carried no container data");
  }

  const probedFormat = (data as { format?: unknown }).format;
  if (typeof probedFormat === "string" && expectedFormat !== null) {
    if (!containerMatches(probedFormat, expectedFormat)) {
      fail(
        `artifact container "${probedFormat}" does not match the declared format "${expectedFormat}"`,
      );
    }
  }
}

/**
 * Export a kinocut JSON timeline on demand (one-shot), and return a receipt-
 * ready result.
 *
 * Steps: validate the request; path-lock the output and every clip source
 * (I-3); refuse self-overwrite; canonicalize and hash the timeline; invoke
 * kinocut through the transport with I-4 quotas; require an explicit
 * `success:true` with a matching supported format; read the artifact; reject an
 * empty file; validate the real container through kinocut's probe; map the
 * result into an {@link ExportResult}.
 *
 * @throws ExportError with a stable `code` on any failure (see
 *   {@link EXPORT_ERROR_CODES}).
 */
export async function exportViaKinocut(
  request: ExportRequest,
  options: ExportViaKinocutOptions = {},
): Promise<ExportResult> {
  assertValidRequest(request);

  if ((request as { readonly imageSequence?: unknown }).imageSequence !== undefined) {
    return exportImageSequenceViaKinocut(request as ImageSequenceExportRequest, options);
  }

  const { timeline, outputSpec } = request as TimelineExportRequest;
  // Keep the raw candidate so a literal ".." segment is detected by the policy;
  // `resolve` is used only to derive a clean default root from its directory.
  const requestedOutput = outputSpec.outputPath;

  const allowedRoots = options.allowedRoots ?? [dirname(resolve(requestedOutput))];
  // I-3 default-deny writes: the output must both live under an allowed root and
  // have an explicitly whitelisted container type. The whitelist is the same
  // set of containers this client accepts from kinocut (`SUPPORTED_FORMATS`).
  const policy = createPathPolicy(allowedRoots, [...SUPPORTED_FORMATS]);

  const realOutputPath = validateOutputPath(policy, requestedOutput);

  const clipSources = extractClipSources(timeline);
  const realInputs = clipSources.map((source) => validateInputPath(policy, source));
  assertNoSelfOverwrite(realOutputPath, realInputs);

  const canonicalTimeline = canonicalJsonStringify(timeline);
  const timelineHash = sha256OfText(canonicalTimeline);
  const timelineBytes = Buffer.byteLength(canonicalTimeline, "utf8");

  const transport: KinocutTransport =
    options.transport ??
    createStdioKinocutTransport(options.tempDir !== undefined ? { tempDir: options.tempDir } : {});

  const invocation: KinocutInvocation = {
    operation: "edit",
    timeline,
    timelineHash,
    outputPath: realOutputPath,
    timeoutMs: options.timeoutMs ?? DEFAULT_EXPORT_TIMEOUT_MS,
    maxStdoutBytes: options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES,
    maxStderrBytes: options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES,
  };

  const raw = await transport.invoke(invocation);

  if (raw.timedOut) {
    throw new ExportError(
      "KINOCUT_TIMEOUT",
      `kinocut exceeded the ${invocation.timeoutMs} ms wall-clock budget: ${truncate(raw.stderr, 500)}`,
      {
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: "KINOCUT_TIMEOUT",
          message: `kinocut exceeded the ${invocation.timeoutMs} ms wall-clock budget`,
        }),
      },
    );
  }

  if (raw.exitCode !== 0) {
    throw new ExportError(
      "KINOCUT_FAILED",
      `kinocut exited with code ${raw.exitCode}: ${truncate(raw.stderr || raw.stdout, 500)}`,
      {
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: "KINOCUT_FAILED",
          message: `kinocut exited with code ${raw.exitCode}`,
        }),
      },
    );
  }

  const parsed = parseKinocutOutput(raw.stdout);

  // The container the caller asked for: explicit outputSpec wins, then the
  // timeline's own export setting, then the output extension. The response's
  // declared format must be supported and agree with this.
  const expectedFormat =
    normalizeFormat(outputSpec.format) ??
    normalizeFormat(timeline.export?.format) ??
    formatFromPath(realOutputPath);

  assertSuccessfulResponse(parsed, expectedFormat);

  // FP30-FIX-02 §6 item 9(b): the produced file must be a regular file still inside
  // an allowed root (a same-user racer could have planted a link at the output path
  // before kinocut wrote through it). Removed on violation.
  assertProducedArtifact(policy, realOutputPath);

  const bytes = readArtifactBytes(realOutputPath);
  if (bytes.byteLength === 0) {
    throw new ExportError(
      "OUTPUT_EMPTY",
      `kinocut reported success but wrote an empty artifact: ${realOutputPath}`,
      {
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: "OUTPUT_EMPTY",
          message: `output artifact is empty: ${realOutputPath}`,
        }),
      },
    );
  }

  await assertContainerValid(transport, realOutputPath, expectedFormat, invocation);

  return buildResult(
    raw,
    parsed,
    bytes,
    { operation: "edit", timelineHash },
    timelineBytes,
    realOutputPath,
  );
}

/**
 * Export an ordered frame sequence at an exact integer frame rate through
 * kinocut's `create-from-images --list` (ACR-FACTORY-FP04-FIX-01-R2 §6 item 4).
 *
 * Steps: refuse a non-integer/out-of-range rate before anything runs; path-lock
 * the output and every frame (I-3); refuse self-overwrite; hash the ordered
 * frame content list as the input identity; invoke the typed transport
 * operation (which attests version + `exact-probe` + `exact-image-sequence`
 * before it runs anything); require explicit success and a matching supported
 * container; read and probe the produced artifact exactly as the timeline path
 * does.
 */
async function exportImageSequenceViaKinocut(
  request: ImageSequenceExportRequest,
  options: ExportViaKinocutOptions,
): Promise<ExportResult> {
  const { imageSequence, outputSpec } = request;
  // `assertValidRequest` already refused these, but keep the local narrowing
  // explicit so no future caller can reach the transport with a bad rate.
  if (!Number.isInteger(imageSequence.fps) || imageSequence.fps < 1 || imageSequence.fps > 60) {
    throw new ExportError(
      "IMAGE_SEQUENCE_FPS_UNSUPPORTED",
      `image-sequence v1 supports integer frame rates in [1, 60]; got ${imageSequence.fps}`,
    );
  }

  const requestedOutput = outputSpec.outputPath;
  const allowedRoots = options.allowedRoots ?? [dirname(resolve(requestedOutput))];
  const policy = createPathPolicy(allowedRoots, [...SUPPORTED_FORMATS]);
  const realOutputPath = validateOutputPath(policy, requestedOutput);

  const realFrames = imageSequence.frames.map((frame) => ({
    path: validateInputPath(policy, frame.path),
    contentHash: frame.contentHash,
  }));
  assertNoSelfOverwrite(
    realOutputPath,
    realFrames.map((frame) => frame.path),
  );

  // The ordered frame-content list is this operation's input identity (the
  // receipt's `timelineHash` slot); content addresses, not paths, so a moved
  // directory keeps the identity stable.
  const frameListHash = sha256OfText(
    canonicalJsonStringify(realFrames.map((frame) => frame.contentHash)),
  );
  const inputBytes = Buffer.byteLength(
    canonicalJsonStringify(realFrames.map((frame) => frame.contentHash)),
    "utf8",
  );

  const transport: KinocutTransport =
    options.transport ??
    createStdioKinocutTransport(options.tempDir !== undefined ? { tempDir: options.tempDir } : {});

  if (transport.imageSequence === undefined) {
    throw new ExportError(
      "KINOCUT_BUILD_UNSUPPORTED",
      "the configured kinocut transport does not implement the image-sequence operation",
    );
  }

  const invocation: KinocutImageSequenceInvocation = {
    operation: "image-sequence",
    framePaths: realFrames.map((frame) => frame.path),
    fps: imageSequence.fps,
    outputPath: realOutputPath,
    timeoutMs: options.timeoutMs ?? DEFAULT_EXPORT_TIMEOUT_MS,
    maxStdoutBytes: options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES,
    maxStderrBytes: options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES,
  };

  const raw = await transport.imageSequence(invocation);

  if (raw.timedOut) {
    throw new ExportError(
      "KINOCUT_TIMEOUT",
      `kinocut exceeded the ${invocation.timeoutMs} ms wall-clock budget: ${truncate(raw.stderr, 500)}`,
      {
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: "KINOCUT_TIMEOUT",
          message: `kinocut exceeded the ${invocation.timeoutMs} ms wall-clock budget`,
        }),
      },
    );
  }

  if (raw.exitCode !== 0) {
    throw new ExportError(
      "KINOCUT_FAILED",
      `kinocut exited with code ${raw.exitCode}: ${truncate(raw.stderr || raw.stdout, 500)}`,
      {
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: "KINOCUT_FAILED",
          message: `kinocut exited with code ${raw.exitCode}`,
        }),
      },
    );
  }

  const parsed = parseKinocutOutput(raw.stdout);
  const expectedFormat = normalizeFormat(outputSpec.format) ?? formatFromPath(realOutputPath);
  assertSuccessfulResponse(parsed, expectedFormat);
  assertProducedArtifact(policy, realOutputPath);

  const bytes = readArtifactBytes(realOutputPath);
  if (bytes.byteLength === 0) {
    throw new ExportError(
      "OUTPUT_EMPTY",
      `kinocut reported success but wrote an empty artifact: ${realOutputPath}`,
      {
        diagnostic: createDiagnostic({
          phase: "encode",
          severity: "error",
          code: "OUTPUT_EMPTY",
          message: `output artifact is empty: ${realOutputPath}`,
        }),
      },
    );
  }

  await assertContainerValid(transport, realOutputPath, expectedFormat, invocation);

  return buildResult(
    raw,
    parsed,
    bytes,
    { operation: "image-sequence", frameListHash },
    inputBytes,
    realOutputPath,
  );
}
