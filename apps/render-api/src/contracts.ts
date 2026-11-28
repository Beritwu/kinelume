// M2-01 Headless Render API — shared contracts, validation and error model.
//
// Pure module: it fixes the request/response vocabulary exchanged over HTTP and
// inside the queue/worker pool, and validates a raw `POST /v1/jobs` body into a
// deterministic normalized request. No filesystem, database or network I/O
// happens here, so both the HTTP layer and the persistent queue can depend on it
// without a cycle.

import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";

import {
  BLENDER_STAGE_PACK_IDS,
  BLENDER_STAGE_PRESETS,
  getBlenderStagePack,
  type BlenderStagePackId,
  type BlenderStagePreset,
} from "@motion/renderer-blender";

/** Aspect presets accepted by `POST /v1/jobs`. */
export const ASPECT_PRESETS = ["16:9", "9:16", "1:1"] as const;

/** Compile-time union of the supported aspect presets. */
export type AspectPreset = (typeof ASPECT_PRESETS)[number];

/** Execution backends `POST /v1/jobs` can dispatch to. */
export const RENDER_BACKENDS = ["native", "blender"] as const;

/** Compile-time union of {@link RENDER_BACKENDS}. */
export type RenderBackend = (typeof RENDER_BACKENDS)[number];

/** True when `value` is a known render backend. */
export function isRenderBackend(value: unknown): value is RenderBackend {
  return typeof value === "string" && (RENDER_BACKENDS as readonly string[]).includes(value);
}

/** The base dimensions of each preset at `scale: 1`. */
export const ASPECT_BASE_DIMENSIONS: Readonly<
  Record<AspectPreset, { readonly width: number; readonly height: number }>
> = Object.freeze({
  "16:9": { width: 1920, height: 1080 },
  "9:16": { width: 1080, height: 1920 },
  "1:1": { width: 1080, height: 1080 },
});

/** Lowest accepted render dimension in pixels. */
export const MIN_RENDER_DIMENSION = 16;

/** Highest accepted render dimension in pixels. */
export const MAX_RENDER_DIMENSION = 7680;

/** Lowest accepted scale factor applied to an aspect preset. */
export const MIN_ASPECT_SCALE = 0.01;

/** Highest accepted scale factor applied to an aspect preset. */
export const MAX_ASPECT_SCALE = 4;

/** Default frames per second. */
export const DEFAULT_FPS = 30;

/** Default number of still frames rendered per job. */
export const DEFAULT_FRAME_COUNT = 1;

/** Ceiling on still frames rendered by one job. */
export const MAX_FRAME_COUNT = 300;

/** Default duration (in frames) of the deterministic scene clock. */
export const DEFAULT_DURATION_IN_FRAMES = 30;

/** Ceiling on `durationInFrames`. */
export const MAX_DURATION_IN_FRAMES = 100_000;

/** Default job priority (higher is claimed first). */
export const DEFAULT_PRIORITY = 0;

/** Lowest accepted job priority. */
export const MIN_PRIORITY = -1000;

/** Highest accepted job priority. */
export const MAX_PRIORITY = 1000;

/** Default seed handed to the deterministic frame clock. */
export const DEFAULT_RENDER_SEED = "render-api-default";

/** Output modes a job may request. `mp4` is the production default. */
export const OUTPUT_MODES = ["mp4", "frames"] as const;

/** Compile-time union of {@link OUTPUT_MODES}. */
export type OutputMode = (typeof OUTPUT_MODES)[number];

/** Production video export is the default; `frames` is opt-in inspection. */
export const DEFAULT_OUTPUT_MODE: OutputMode = "mp4";

/** True when `value` is a known output mode. */
export function isOutputMode(value: unknown): value is OutputMode {
  return typeof value === "string" && (OUTPUT_MODES as readonly string[]).includes(value);
}

/** A pinned asset (Library V2 package / style pack) recorded in the manifest. */
export interface AssetPin {
  /** Stable library item id, e.g. `vcg.art.cel-anime`. */
  readonly id: string;
  /** Pinned descriptor/content version. */
  readonly version: string;
  /** `sha256:<hex>` or other content digest, recorded verbatim. */
  readonly digest: string;
}

/** One half-open speech window in seconds, used for BGM auto-ducking. */
export interface RenderSpeechWindow {
  readonly startSec: number;
  readonly endSec: number;
}

/** Optional audio payload for a video export job. */
export interface RenderAudioConfigRequest {
  /** Absolute regular-file path to the narration track. */
  readonly narrationPath?: string;
  /** Absolute regular-file path to the background-music track. */
  readonly bgmPath?: string;
  /** Speech windows the BGM must duck under (seconds). */
  readonly speechWindows?: readonly RenderSpeechWindow[];
  /** Ducked BGM gain in dB; defaults to -12. */
  readonly duckDb?: number;
  /** BGM recovery ramp in frames; defaults to 15. */
  readonly releaseFrames?: number;
  /** Optional subtitle text recorded in the manifest (no burn-in). */
  readonly subtitleText?: string;
}

/** A validated, default-filled audio payload (paths still unverified on disk). */
export interface NormalizedRenderAudioConfig {
  readonly narrationPath: string | null;
  readonly bgmPath: string | null;
  readonly speechWindows: readonly RenderSpeechWindow[];
  readonly duckDb: number;
  readonly releaseFrames: number;
  readonly subtitleText: string | null;
}

/** Longest accepted `Idempotency-Key` header value. */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 256;

/** The job lifecycle status. */
export const RENDER_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
] as const;

/** Compile-time union of {@link RENDER_JOB_STATUSES}. */
export type RenderJobStatus = (typeof RENDER_JOB_STATUSES)[number];

/** The terminal job statuses; no transition leaves them except `retry`. */
export const TERMINAL_JOB_STATUSES = ["succeeded", "failed", "cancelled"] as const;

/** True when `value` is a known {@link RenderJobStatus}. */
export function isRenderJobStatus(value: unknown): value is RenderJobStatus {
  return typeof value === "string" && (RENDER_JOB_STATUSES as readonly string[]).includes(value);
}

/** True when `status` is terminal. */
export function isTerminalJobStatus(status: RenderJobStatus): boolean {
  return (TERMINAL_JOB_STATUSES as readonly string[]).includes(status);
}

/** True when `value` is one of the supported aspect presets. */
export function isAspectPreset(value: unknown): value is AspectPreset {
  return typeof value === "string" && (ASPECT_PRESETS as readonly string[]).includes(value);
}

/** Four-stage progress marker: how far a job's pipeline got. */
export type RenderJobStage = "requested" | "resolved" | "executed" | "result";

/** Execution axis of the three-axis job state. */
export type RenderExecutionStatus = "pending" | "running" | "succeeded" | "failed" | "cancelled";

/** Archive axis of the three-axis job state. */
export type RenderArchiveStatus = "pending" | "durable" | "failed";

/** Reuse axis of the three-axis job state (reserved; always `none` today). */
export type RenderReuseStatus = "none";

/** Per-attempt lifecycle, including the crash-recovery `interrupted` state. */
export const RENDER_ATTEMPT_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
] as const;

/** Compile-time union of {@link RENDER_ATTEMPT_STATUSES}. */
export type RenderAttemptStatus = (typeof RENDER_ATTEMPT_STATUSES)[number];

/** Artifact roles recorded in the manifest. */
export type RenderArtifactRole = "frame" | "video" | "manifest";

/** A failure captured on a job or attempt. */
export interface RenderJobFailure {
  readonly code: string;
  readonly message: string;
}

/**
 * Optional Blender payload for `backend: "blender"`.
 *
 * `packId` selects a built-in Library V2 stage pack (typed slots + defaults);
 * `stage` selects the raw M3-01 PBR stage. At least one of them is required.
 */
export interface BlenderJobConfigRequest {
  /** Raw M3-01 PBR stage preset. */
  readonly stage?: BlenderStagePreset;
  /** Built-in Library V2 stage pack id (preferred over `stage`). */
  readonly packId?: BlenderStagePackId;
  /** Typed stage-pack slot values (strictly validated by the materializer). */
  readonly slots?: Readonly<Record<string, unknown>>;
  /** Raw `CinematicCameraRigInput` overrides applied on top of the pack. */
  readonly camera?: Readonly<Record<string, unknown>>;
  /** Raw `BlenderRenderSettingsInput` overrides applied on top of the pack. */
  readonly renderSettings?: Readonly<Record<string, unknown>>;
}

/** A validated `/v1/jobs` Blender payload (still not materialized). */
export interface NormalizedBlenderJobConfig {
  readonly stage: BlenderStagePreset | null;
  readonly packId: BlenderStagePackId | null;
  readonly slots: Readonly<Record<string, unknown>> | null;
  readonly camera: Readonly<Record<string, unknown>> | null;
  readonly renderSettings: Readonly<Record<string, unknown>> | null;
}

/**
 * A `POST /v1/jobs` request body.
 *
 * Exactly one of `aspect` (single job) / `aspects` (batch expansion) / explicit
 * `width`+`height` selects the geometry. Everything else is optional and has a
 * deterministic default.
 */
export interface RenderJobRequest {
  /** One aspect preset for a single job. */
  readonly aspect?: AspectPreset;
  /** Multiple aspect presets expanded into linked child jobs under one batch. */
  readonly aspects?: readonly AspectPreset[];
  /** Explicit width (requires `height`, mutually exclusive with aspects). */
  readonly width?: number;
  /** Explicit height (requires `width`, mutually exclusive with aspects). */
  readonly height?: number;
  /** Scale applied to the aspect preset dimensions. */
  readonly scale?: number;
  /** Frames per second of the deterministic scene clock. */
  readonly fps?: number;
  /** Duration of the deterministic scene clock, in frames. */
  readonly durationInFrames?: number;
  /** Number of still frames to render, starting at frame 0. */
  readonly frameCount?: number;
  /** Explicit PRNG seed; a stable default is used when omitted. */
  readonly seed?: string;
  /** Queue priority; higher is claimed first. */
  readonly priority?: number;
  /** Optional HMAC-signed completion webhook. */
  readonly webhookUrl?: string;
  /** Execution backend; defaults to `"native"` for backward compatibility. */
  readonly backend?: RenderBackend;
  /** Required when `backend === "blender"`, rejected when `"native"`. */
  readonly blender?: BlenderJobConfigRequest;
  /** Project id recorded verbatim in the job manifest. */
  readonly projectId?: string;
  /** Shot id recorded verbatim in the job manifest. */
  readonly shotId?: string;
  /** `"mp4"` (production default) or `"frames"` (opt-in inspection only). */
  readonly outputMode?: OutputMode;
  /** First frame rendered (inclusive); requires `endFrame`. Defaults to 0. */
  readonly startFrame?: number;
  /** Frame rendered last + 1 (exclusive); requires `startFrame`. */
  readonly endFrame?: number;
  /**
   * Explicit opt-in for the built-in smoke fixture. Only a `testFixture: true`
   * native job may render without real scene content.
   */
  readonly testFixture?: boolean;
  /** Pinned assets recorded verbatim in the manifest. */
  readonly assetPins?: readonly AssetPin[];
  /** Optional narration/BGM/subtitle payload for a video export. */
  readonly audio?: RenderAudioConfigRequest;
  /**
   * The native composition input props (the real scene). Native jobs must carry
   * a non-empty `motionCapabilityEffects` array or a `motionScene` object here,
   * unless they explicitly opt into `testFixture: true`.
   */
  readonly inputProps?: Readonly<Record<string, unknown>>;
}

/** A validated, default-filled job request (still aspect-agnostic). */
export interface NormalizedRenderJobRequest {
  readonly aspects: readonly AspectPreset[] | null;
  readonly aspect: AspectPreset | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly scale: number;
  readonly fps: number;
  readonly durationInFrames: number;
  readonly frameCount: number;
  readonly seed: string | null;
  readonly priority: number;
  readonly webhookUrl: string | null;
  readonly backend: RenderBackend;
  readonly blender: NormalizedBlenderJobConfig | null;
  readonly projectId: string | null;
  readonly shotId: string | null;
  readonly outputMode: OutputMode;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly testFixture: boolean;
  readonly assetPins: readonly AssetPin[];
  readonly audio: NormalizedRenderAudioConfig | null;
  readonly inputProps: Readonly<Record<string, unknown>> | null;
}

/** The concrete geometry/clock of one expanded job. */
export interface RenderJobSpec {
  readonly aspect: AspectPreset | null;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly durationInFrames: number;
  readonly frameCount: number;
  readonly seed: string;
  readonly priority: number;
  readonly webhookUrl: string | null;
  readonly backend: RenderBackend;
  readonly blender: NormalizedBlenderJobConfig | null;
  readonly projectId: string | null;
  readonly shotId: string | null;
  readonly outputMode: OutputMode;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly testFixture: boolean;
  readonly assetPins: readonly AssetPin[];
  readonly audio: NormalizedRenderAudioConfig | null;
  readonly inputProps: Readonly<Record<string, unknown>> | null;
}

/** One archived artifact of a job. */
export interface RenderArtifactRecord {
  readonly name: string;
  /** Canonical `sha256:<64 lowercase hex>` CAS handle. */
  readonly contentHash: string;
  readonly sizeBytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly frame: number | null;
  readonly role: RenderArtifactRole;
  readonly createdAt: string;
}

/** Artifact bytes handed to the queue for CAS archival. */
export interface RenderArtifactInput {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly role: RenderArtifactRole;
  readonly width?: number;
  readonly height?: number;
  readonly frame?: number;
}

/** Renderer identity recorded in the archive receipt/manifest. */
export interface RendererReceiptInfo {
  readonly rendererId: string;
  readonly rendererVersion: string;
  readonly previewMode: string;
  readonly referenceEligible: boolean;
}

/** One execution attempt of a job; a retry appends a new attempt. */
export interface RenderJobAttempt {
  readonly attemptId: string;
  readonly jobId: string;
  readonly attemptNumber: number;
  readonly status: RenderAttemptStatus;
  readonly workerLeaseId: string | null;
  readonly framesCompleted: number;
  readonly totalFrames: number;
  readonly error: RenderJobFailure | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

/** A persistent render job. */
export interface RenderJobRecord {
  readonly jobId: string;
  readonly batchId: string;
  readonly batchIndex: number;
  readonly status: RenderJobStatus;
  readonly stage: RenderJobStage;
  readonly executionStatus: RenderExecutionStatus;
  readonly archiveStatus: RenderArchiveStatus;
  readonly reuseStatus: RenderReuseStatus;
  readonly spec: RenderJobSpec;
  readonly requestFingerprint: string;
  readonly framesCompleted: number;
  readonly totalFrames: number;
  readonly attemptCount: number;
  readonly currentAttemptId: string | null;
  readonly workerLeaseId: string | null;
  readonly error: RenderJobFailure | null;
  readonly idempotencyKey: string | null;
  readonly attempts: readonly RenderJobAttempt[];
  readonly artifacts: readonly RenderArtifactRecord[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

/** Aggregate state of one submission batch. */
export interface BatchSummary {
  readonly batchId: string;
  readonly jobCount: number;
  readonly jobIds: readonly string[];
  readonly statusCounts: Readonly<Record<RenderJobStatus, number>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Job counts for health reporting. */
export interface QueueStats {
  readonly queued: number;
  readonly running: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly total: number;
}

/** Worker-pool liveness counters. */
export interface WorkerPoolStats {
  readonly concurrency: number;
  readonly busy: number;
  readonly idle: number;
}

/** Availability of one external binary. */
export interface BinaryProbe {
  readonly available: boolean;
  readonly path: string | null;
}

/** `GET /v1/health` body. */
export interface HealthReport {
  readonly status: "ok" | "degraded";
  readonly service: "render-api";
  readonly version: string;
  readonly generatedAt: string;
  readonly uptimeMs: number;
  readonly queue: QueueStats;
  readonly workers: WorkerPoolStats;
  readonly binaries: {
    readonly chrome: BinaryProbe;
    readonly blender: BinaryProbe;
    readonly ffmpeg: BinaryProbe;
    readonly kinocut: BinaryProbe;
  };
  readonly disk: {
    readonly directory: string;
    readonly freeBytes: number;
    readonly minFreeBytes: number;
    readonly ok: boolean;
  };
}

/** `POST /v1/jobs` body. */
export interface RenderJobsResponse {
  readonly batchId: string;
  readonly batch: BatchSummary;
  readonly idempotentHit: boolean;
  readonly jobs: readonly RenderJobRecord[];
}

/** `GET /v1/jobs` body. */
export interface RenderJobsListResponse {
  readonly jobs: readonly RenderJobRecord[];
  readonly batch: BatchSummary | null;
}

/** `GET /v1/jobs/:jobId` body. */
export interface RenderJobDetailResponse {
  readonly job: RenderJobRecord;
  readonly batch: BatchSummary | null;
}

/** `GET /v1/jobs/:jobId/artifacts` body. */
export interface RenderArtifactsResponse {
  readonly jobId: string;
  readonly artifacts: readonly RenderArtifactRecord[];
}

/** Machine-readable error codes returned by the HTTP API. */
export type RenderApiErrorCode =
  | "UNAUTHORIZED"
  | "INVALID_HOST"
  | "BAD_REQUEST"
  | "NOT_FOUND"
  | "METHOD_NOT_ALLOWED"
  | "IDEMPOTENCY_CONFLICT"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "INVALID_STATE"
  | "STALE_LEASE"
  | "DISK_HEADROOM"
  | "MISSING_SCENE_INPUT"
  | "INVALID_AUDIO_INPUT"
  | "FFMPEG_UNAVAILABLE"
  | "VIDEO_EXPORT_FAILED"
  | "INTERNAL";

/** An error that maps directly onto an HTTP status code. */
export class RenderApiError extends Error {
  readonly code: RenderApiErrorCode;
  readonly httpStatus: number;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(
    code: RenderApiErrorCode,
    httpStatus: number,
    message: string,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = "RenderApiError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

/** True when `error` is a {@link RenderApiError} carrying `code`. */
export function isRenderApiError(error: unknown, code?: RenderApiErrorCode): boolean {
  return error instanceof RenderApiError && (code === undefined || error.code === code);
}

/**
 * Deterministically serialize a JSON-compatible value: object keys are sorted
 * recursively, so two semantically identical payloads always fingerprint the
 * same regardless of property order.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalizeJson(entry)).join(",")}]`;
  }
  const record = value as Readonly<Record<string, unknown>>;
  const keys = Object.keys(record).sort();
  const members = keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`);
  return `{${members.join(",")}}`;
}

/** Resolve a preset aspect (optionally scaled) to integer pixel dimensions. */
export function resolveAspectDimensions(
  aspect: AspectPreset,
  scale = 1,
): { readonly width: number; readonly height: number } {
  const base = ASPECT_BASE_DIMENSIONS[aspect];
  return {
    width: Math.max(1, Math.round(base.width * scale)),
    height: Math.max(1, Math.round(base.height * scale)),
  };
}

function badRequest(message: string): never {
  throw new RenderApiError("BAD_REQUEST", 400, message);
}

function asPlainObject(raw: unknown): Readonly<Record<string, unknown>> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return badRequest("the request body must be a JSON object.");
  }
  return raw as Readonly<Record<string, unknown>>;
}

function optionalInteger(
  raw: Readonly<Record<string, unknown>>,
  key: string,
  min: number,
  max: number,
): number | null {
  const value = raw[key];
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    badRequest(`"${key}" must be an integer.`);
  }
  if (value < min || value > max) {
    badRequest(`"${key}" must be between ${min} and ${max}.`);
  }
  return value;
}

function optionalString(
  raw: Readonly<Record<string, unknown>>,
  key: string,
  maxLength: number,
): string | null {
  const value = raw[key];
  if (value === undefined) return null;
  if (typeof value !== "string") {
    badRequest(`"${key}" must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    badRequest(`"${key}" must be a non-empty string of at most ${maxLength} characters.`);
  }
  return trimmed;
}

function optionalNumber(
  raw: Readonly<Record<string, unknown>>,
  key: string,
  min: number,
  max: number,
): number | null {
  const value = raw[key];
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    badRequest(`"${key}" must be a finite number.`);
  }
  if (value < min || value > max) {
    badRequest(`"${key}" must be between ${min} and ${max}.`);
  }
  return value;
}

function optionalBoolean(raw: Readonly<Record<string, unknown>>, key: string): boolean {
  const value = raw[key];
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    badRequest(`"${key}" must be a boolean.`);
  }
  return value;
}

const MAX_ASSET_PINS = 256;
const MAX_SPEECH_WINDOWS = 512;
const MAX_AUDIO_PATH_LENGTH = 4096;
const MAX_SUBTITLE_LENGTH = 16_000;

/**
 * Validate an audio input path syntactically (no filesystem I/O here: the HTTP
 * layer performs the regular-file/symlink check before a job is accepted).
 */
function optionalAudioPath(raw: Readonly<Record<string, unknown>>, key: string): string | null {
  const value = raw[key];
  if (value === undefined) return null;
  if (typeof value !== "string") {
    badRequest(`"audio.${key}" must be a string.`);
  }
  if (value.length === 0 || value.length > MAX_AUDIO_PATH_LENGTH) {
    badRequest(
      `"audio.${key}" must be a non-empty path of at most ${MAX_AUDIO_PATH_LENGTH} chars.`,
    );
  }
  if (value.includes("\0")) {
    badRequest(`"audio.${key}" must not contain NUL bytes.`);
  }
  if (!isAbsolute(value)) {
    badRequest(`"audio.${key}" must be an absolute path.`);
  }
  if (value.split(/[\\/]+/).includes("..")) {
    badRequest(`"audio.${key}" must not contain ".." path segments.`);
  }
  return value;
}

/** Validate and default-fill an `audio` payload; returns null when absent. */
function parseAudioConfig(raw: unknown): NormalizedRenderAudioConfig | null {
  if (raw === undefined) return null;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    badRequest('"audio" must be a JSON object.');
  }
  const audio = raw as Readonly<Record<string, unknown>>;
  const narrationPath = optionalAudioPath(audio, "narrationPath");
  const bgmPath = optionalAudioPath(audio, "bgmPath");

  const rawWindows = audio["speechWindows"];
  const speechWindows: RenderSpeechWindow[] = [];
  if (rawWindows !== undefined) {
    if (!Array.isArray(rawWindows)) {
      badRequest('"audio.speechWindows" must be an array.');
    }
    if (rawWindows.length > MAX_SPEECH_WINDOWS) {
      badRequest(`"audio.speechWindows" may contain at most ${MAX_SPEECH_WINDOWS} windows.`);
    }
    for (const [index, entry] of rawWindows.entries()) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        badRequest(`"audio.speechWindows[${index}]" must be an object.`);
      }
      const window = entry as Readonly<Record<string, unknown>>;
      const startSec = window["startSec"];
      const endSec = window["endSec"];
      if (typeof startSec !== "number" || !Number.isFinite(startSec) || startSec < 0) {
        badRequest(`"audio.speechWindows[${index}].startSec" must be a non-negative number.`);
      }
      if (typeof endSec !== "number" || !Number.isFinite(endSec) || endSec < startSec) {
        badRequest(
          `"audio.speechWindows[${index}].endSec" must be a number >= startSec (${startSec}).`,
        );
      }
      speechWindows.push({ startSec, endSec });
    }
  }

  const duckDb = optionalNumber(audio, "duckDb", -120, 0) ?? -12;
  const releaseFrames = optionalInteger(audio, "releaseFrames", 0, 600) ?? 15;
  const subtitleText = optionalString(audio, "subtitleText", MAX_SUBTITLE_LENGTH);

  if (
    narrationPath === null &&
    bgmPath === null &&
    speechWindows.length === 0 &&
    subtitleText === null
  ) {
    badRequest('"audio" must include a narration/bgm path, speech windows or subtitle text.');
  }

  return {
    narrationPath,
    bgmPath,
    speechWindows,
    duckDb,
    releaseFrames,
    subtitleText,
  };
}

/** Validate the `assetPins` array (recorded verbatim in the manifest). */
function parseAssetPins(raw: unknown): readonly AssetPin[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    badRequest('"assetPins" must be an array.');
  }
  if (raw.length > MAX_ASSET_PINS) {
    badRequest(`"assetPins" may contain at most ${MAX_ASSET_PINS} pins.`);
  }
  const pins: AssetPin[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      badRequest(`"assetPins[${index}]" must be an object.`);
    }
    const pin = entry as Readonly<Record<string, unknown>>;
    const id = pin["id"];
    const version = pin["version"];
    const digest = pin["digest"];
    if (typeof id !== "string" || id.trim().length === 0 || id.length > 256) {
      badRequest(`"assetPins[${index}].id" must be a non-empty string of at most 256 chars.`);
    }
    if (typeof version !== "string" || version.trim().length === 0 || version.length > 128) {
      badRequest(`"assetPins[${index}].version" must be a non-empty string of at most 128 chars.`);
    }
    if (typeof digest !== "string" || digest.trim().length === 0 || digest.length > 256) {
      badRequest(`"assetPins[${index}].digest" must be a non-empty string of at most 256 chars.`);
    }
    if (seen.has(id)) {
      badRequest(`"assetPins" must not contain duplicate id ${JSON.stringify(id)}.`);
    }
    seen.add(id);
    pins.push({ id, version, digest });
  }
  return pins;
}

/** Validate the native composition input props (the real scene) as a plain object. */
function parseInputProps(raw: unknown): Readonly<Record<string, unknown>> | null {
  if (raw === undefined) return null;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    badRequest('"inputProps" must be a JSON object.');
  }
  return raw as Readonly<Record<string, unknown>>;
}

/** True when the input props carry real native scene content. */
export function hasNativeSceneContent(
  inputProps: Readonly<Record<string, unknown>> | null,
): boolean {
  if (inputProps === null) return false;
  const effects = inputProps["motionCapabilityEffects"];
  if (Array.isArray(effects) && effects.length > 0) return true;
  const scene = inputProps["motionScene"];
  return scene !== null && typeof scene === "object" && !Array.isArray(scene);
}

function optionalJsonRecord(
  raw: Readonly<Record<string, unknown>>,
  key: string,
  prefix: string,
): Readonly<Record<string, unknown>> | null {
  const value = raw[key];
  if (value === undefined) return null;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    badRequest(`"${prefix}.${key}" must be a JSON object.`);
  }
  return value as Readonly<Record<string, unknown>>;
}

/** The only keys `blender` accepts; anything else is a hard 400. */
const BLENDER_CONFIG_KEYS = ["stage", "packId", "slots", "camera", "renderSettings"] as const;

/**
 * Validate the `blender` payload against the selected backend.
 *
 * Fail-closed rules: `backend === "blender"` requires `blender`; a `native`
 * request must omit it; unknown `blender` keys, unknown stage/pack ids and a
 * stage/pack mismatch are all rejected.
 */
function parseBlenderJobConfig(
  raw: unknown,
  backend: RenderBackend,
): NormalizedBlenderJobConfig | null {
  if (raw === undefined) {
    if (backend === "blender") {
      badRequest('"blender" is required when "backend" is "blender".');
    }
    return null;
  }
  if (backend === "native") {
    badRequest('"blender" is only allowed when "backend" is "blender".');
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    badRequest('"blender" must be a JSON object.');
  }
  const config = raw as Readonly<Record<string, unknown>>;
  for (const key of Object.keys(config)) {
    if (!(BLENDER_CONFIG_KEYS as readonly string[]).includes(key)) {
      badRequest(
        `"blender" does not accept the key ${JSON.stringify(key)}; allowed keys are ${BLENDER_CONFIG_KEYS.join(", ")}.`,
      );
    }
  }

  let stage: BlenderStagePreset | null = null;
  if (config["stage"] !== undefined) {
    if (
      typeof config["stage"] !== "string" ||
      !(BLENDER_STAGE_PRESETS as readonly string[]).includes(config["stage"])
    ) {
      badRequest(`"blender.stage" must be one of ${BLENDER_STAGE_PRESETS.join(", ")}.`);
    }
    stage = config["stage"] as BlenderStagePreset;
  }

  let packId: BlenderStagePackId | null = null;
  if (config["packId"] !== undefined) {
    if (
      typeof config["packId"] !== "string" ||
      !(BLENDER_STAGE_PACK_IDS as readonly string[]).includes(config["packId"])
    ) {
      badRequest(`"blender.packId" must be one of ${BLENDER_STAGE_PACK_IDS.join(", ")}.`);
    }
    packId = config["packId"] as BlenderStagePackId;
  }

  if (stage === null && packId === null) {
    badRequest('"blender" must include either "packId" or "stage".');
  }
  if (stage !== null && packId !== null) {
    const pack = getBlenderStagePack(packId);
    if (pack !== null && pack.stage !== stage) {
      badRequest(
        `"blender.stage" ${JSON.stringify(stage)} does not match pack ${JSON.stringify(packId)} (${pack.stage}).`,
      );
    }
  }

  return {
    stage,
    packId,
    slots: optionalJsonRecord(config, "slots", "blender"),
    camera: optionalJsonRecord(config, "camera", "blender"),
    renderSettings: optionalJsonRecord(config, "renderSettings", "blender"),
  };
}

/**
 * Validate a raw `POST /v1/jobs` body into a default-filled request.
 *
 * Geometry rules are enforced here (never in the HTTP layer): exactly one of
 * `aspect` / `aspects` / explicit `width`+`height` may be supplied, and a batch
 * must contain at least one distinct preset.
 */
export function parseRenderJobRequest(raw: unknown): NormalizedRenderJobRequest {
  const body = asPlainObject(raw);

  const rawBackend = body["backend"];
  if (rawBackend !== undefined && !isRenderBackend(rawBackend)) {
    badRequest(`"backend" must be one of ${RENDER_BACKENDS.join(", ")}.`);
  }
  const backend: RenderBackend = isRenderBackend(rawBackend) ? rawBackend : "native";
  const blender = parseBlenderJobConfig(body["blender"], backend);

  const rawAspect = body["aspect"];
  if (rawAspect !== undefined && !isAspectPreset(rawAspect)) {
    badRequest(`"aspect" must be one of ${ASPECT_PRESETS.join(", ")}.`);
  }
  const aspect = rawAspect === undefined ? null : rawAspect;

  let aspects: readonly AspectPreset[] | null = null;
  const rawAspects = body["aspects"];
  if (rawAspects !== undefined) {
    if (!Array.isArray(rawAspects) || rawAspects.length === 0) {
      badRequest('"aspects" must be a non-empty array of aspect presets.');
    }
    if (rawAspects.length > ASPECT_PRESETS.length) {
      badRequest(`"aspects" may contain at most ${ASPECT_PRESETS.length} presets.`);
    }
    const seen = new Set<AspectPreset>();
    for (const entry of rawAspects) {
      if (!isAspectPreset(entry)) {
        badRequest(`"aspects" entries must be one of ${ASPECT_PRESETS.join(", ")}.`);
      }
      if (seen.has(entry)) {
        badRequest(`"aspects" must not contain duplicate preset ${JSON.stringify(entry)}.`);
      }
      seen.add(entry);
    }
    aspects = [...rawAspects] as AspectPreset[];
  }

  const width = optionalInteger(body, "width", MIN_RENDER_DIMENSION, MAX_RENDER_DIMENSION);
  const height = optionalInteger(body, "height", MIN_RENDER_DIMENSION, MAX_RENDER_DIMENSION);
  const scale = optionalNumber(body, "scale", MIN_ASPECT_SCALE, MAX_ASPECT_SCALE) ?? 1;
  const fps = optionalInteger(body, "fps", 1, 120) ?? DEFAULT_FPS;
  const explicitFrameCount = optionalInteger(body, "frameCount", 1, MAX_FRAME_COUNT);
  const explicitStartFrame = optionalInteger(body, "startFrame", 0, MAX_DURATION_IN_FRAMES);
  const explicitEndFrame = optionalInteger(body, "endFrame", 0, MAX_DURATION_IN_FRAMES);
  if ((explicitStartFrame === null) !== (explicitEndFrame === null)) {
    badRequest('"startFrame" and "endFrame" must be supplied together.');
  }
  let startFrame: number;
  let endFrame: number;
  let frameCount: number;
  if (explicitStartFrame !== null && explicitEndFrame !== null) {
    if (explicitEndFrame <= explicitStartFrame) {
      badRequest('"endFrame" must be greater than "startFrame".');
    }
    frameCount = explicitEndFrame - explicitStartFrame;
    if (frameCount > MAX_FRAME_COUNT) {
      badRequest(`the frame range may span at most ${MAX_FRAME_COUNT} frames.`);
    }
    if (explicitFrameCount !== null && explicitFrameCount !== frameCount) {
      badRequest('"frameCount" must equal "endFrame" - "startFrame" when a range is supplied.');
    }
    startFrame = explicitStartFrame;
    endFrame = explicitEndFrame;
  } else {
    frameCount = explicitFrameCount ?? DEFAULT_FRAME_COUNT;
    startFrame = 0;
    endFrame = frameCount;
  }
  const durationInFrames =
    optionalInteger(body, "durationInFrames", 1, MAX_DURATION_IN_FRAMES) ??
    Math.max(DEFAULT_DURATION_IN_FRAMES, endFrame);
  const seed = optionalString(body, "seed", 256);
  const priority =
    optionalInteger(body, "priority", MIN_PRIORITY, MAX_PRIORITY) ?? DEFAULT_PRIORITY;

  const rawOutputMode = body["outputMode"];
  if (rawOutputMode !== undefined && !isOutputMode(rawOutputMode)) {
    badRequest(`"outputMode" must be one of ${OUTPUT_MODES.join(", ")}.`);
  }
  const outputMode: OutputMode = isOutputMode(rawOutputMode) ? rawOutputMode : DEFAULT_OUTPUT_MODE;
  const testFixture = optionalBoolean(body, "testFixture");
  const projectId = optionalString(body, "projectId", 256);
  const shotId = optionalString(body, "shotId", 256);
  const assetPins = parseAssetPins(body["assetPins"]);
  const audio = parseAudioConfig(body["audio"]);
  const inputProps = parseInputProps(body["inputProps"]);

  if (aspect !== null && aspects !== null) {
    badRequest('"aspect" and "aspects" are mutually exclusive.');
  }
  if ((width === null) !== (height === null)) {
    badRequest('"width" and "height" must be supplied together.');
  }
  if (width !== null && (aspect !== null || aspects !== null)) {
    badRequest('explicit "width"/"height" cannot be combined with aspect presets.');
  }
  if (body["scale"] !== undefined && width !== null) {
    badRequest('"scale" applies only to aspect presets, not explicit dimensions.');
  }
  if (durationInFrames < endFrame) {
    badRequest(
      `"durationInFrames" (${durationInFrames}) must be at least "endFrame" (${endFrame}).`,
    );
  }

  // CLOSURE-S2 §3.1 fail-closed native scene gate: never silently render the
  // blank/white-box fallback. A native job must carry real scene content or
  // explicitly opt into the built-in smoke fixture.
  if (backend === "native" && !testFixture && !hasNativeSceneContent(inputProps)) {
    throw new RenderApiError(
      "MISSING_SCENE_INPUT",
      400,
      'a native render job requires real scene content in "inputProps" ' +
        '("motionCapabilityEffects" or "motionScene"); set "testFixture": true only for a ' +
        "synthetic smoke scene.",
    );
  }

  let webhookUrl: string | null = null;
  const rawWebhook = optionalString(body, "webhookUrl", 2048);
  if (rawWebhook !== null) {
    let parsed: URL;
    try {
      parsed = new URL(rawWebhook);
    } catch {
      return badRequest('"webhookUrl" must be a valid absolute URL.');
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      badRequest('"webhookUrl" must use the http: or https: scheme.');
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
      badRequest('"webhookUrl" must not embed credentials.');
    }
    webhookUrl = parsed.toString();
  }

  return {
    aspects,
    aspect,
    width,
    height,
    scale,
    fps,
    durationInFrames,
    frameCount,
    seed,
    priority,
    webhookUrl,
    backend,
    blender,
    projectId,
    shotId,
    outputMode,
    startFrame,
    endFrame,
    testFixture,
    assetPins,
    audio,
    inputProps,
  };
}

/**
 * Expand a normalized request into one concrete job spec per aspect (or a
 * single spec for explicit dimensions / the default 16:9 preset).
 */
export function buildJobSpecs(request: NormalizedRenderJobRequest): readonly RenderJobSpec[] {
  const base = {
    fps: request.fps,
    durationInFrames: request.durationInFrames,
    frameCount: request.frameCount,
    seed: request.seed ?? DEFAULT_RENDER_SEED,
    priority: request.priority,
    webhookUrl: request.webhookUrl,
    backend: request.backend,
    blender: request.blender,
    projectId: request.projectId,
    shotId: request.shotId,
    outputMode: request.outputMode,
    startFrame: request.startFrame,
    endFrame: request.endFrame,
    testFixture: request.testFixture,
    assetPins: request.assetPins,
    audio: request.audio,
    inputProps: request.inputProps,
  };

  if (request.aspects !== null) {
    return request.aspects.map((aspect) => {
      const { width, height } = resolveAspectDimensions(aspect, request.scale);
      return { ...base, aspect, width, height };
    });
  }

  if (request.width !== null && request.height !== null) {
    return [{ ...base, aspect: null, width: request.width, height: request.height }];
  }

  const aspect = request.aspect ?? "16:9";
  const { width, height } = resolveAspectDimensions(aspect, request.scale);
  return [{ ...base, aspect, width, height }];
}

/**
 * SHA-256 fingerprint of the normalized request (stable across property order).
 * Idempotent replays compare this value, never the raw body.
 */
export function computeRequestFingerprint(request: NormalizedRenderJobRequest): string {
  return createHash("sha256").update(canonicalizeJson(request), "utf8").digest("hex");
}
