// M2-01 Headless Render API — persistent SQLite job queue and CAS byte store.
//
// One `node:sqlite` database (`<dataDir>/render-api.sqlite`, WAL) owns the job
// lifecycle, its attempts, its idempotency ledger and its artifact manifest,
// while rendered bytes live in a content-addressed byte store under
// `<dataDir>/cas` (the same canonical `sha256:` path convention the Project
// Store uses).
//
// Concurrency posture:
//   - every state transition that matters runs inside `BEGIN IMMEDIATE`, so a
//     claim is atomic even with several processes sharing the database;
//   - a claim mints a fresh `workerLeaseId`; heartbeat/progress/complete/fail
//     are fenced on it, so a worker whose job was cancelled or superseded
//     receives `STALE_LEASE` instead of overwriting newer state;
//   - startup calls {@link RenderQueueStore.requeueInterruptedJobs}, which
//     returns only `running` jobs to the queue — durable `succeeded` jobs are
//     never re-rendered.

import { randomUUID } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  CAS_HASH_PATTERN,
  MAX_CAS_OBJECT_BYTES,
  computeCanonicalCasPath,
  computeContentHash,
} from "@motion/project-store";

import {
  RENDER_JOB_STATUSES,
  isRenderJobStatus,
  isTerminalJobStatus,
  type AssetPin,
  type BatchSummary,
  type NormalizedRenderAudioConfig,
  type OutputMode,
  type QueueStats,
  type RenderArchiveStatus,
  type RenderArtifactInput,
  type RenderArtifactRecord,
  type RenderArtifactRole,
  type RenderAttemptStatus,
  type RenderExecutionStatus,
  type RenderJobAttempt,
  type RenderJobFailure,
  type RenderJobRecord,
  type RenderJobSpec,
  type RenderJobStatus,
  type RenderJobStage,
  type NormalizedBlenderJobConfig,
  type RenderBackend,
  type RendererReceiptInfo,
  type RenderReuseStatus,
  RenderApiError,
} from "./contracts.js";

/** File name of the queue database inside the data directory. */
export const RENDER_QUEUE_DB_FILE = "render-api.sqlite";

/** Directory name of the CAS byte store inside the data directory. */
export const RENDER_CAS_DIRECTORY = "cas";

/** Name of the archive receipt/manifest artifact written by every job. */
export const RENDER_MANIFEST_ARTIFACT_NAME = "manifest.json";

/** Artifact names are flat, validated path segments (path-traversal proof). */
export const ARTIFACT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Options for {@link openRenderQueueStore}. */
export interface OpenRenderQueueStoreOptions {
  /** Root directory holding the database and the CAS byte store. */
  readonly dataDir: string;
  /** Clock seam for deterministic tests. */
  readonly now?: () => number;
}

/** Input to {@link RenderQueueStore.createBatch}. */
export interface CreateBatchInput {
  /** One spec per expanded job (multi-aspect batch or a single job). */
  readonly specs: readonly RenderJobSpec[];
  /** Resolved `Idempotency-Key`, or `null` when the caller sent none. */
  readonly idempotencyKey: string | null;
  /** SHA-256 fingerprint of the normalized request payload. */
  readonly requestFingerprint: string;
}

/** Result of an atomic batch creation (or an idempotent replay). */
export interface CreateBatchResult {
  readonly batchId: string;
  readonly jobs: readonly RenderJobRecord[];
  readonly idempotentHit: boolean;
}

/** A job atomically claimed by a worker. */
export interface ClaimedRenderJob {
  readonly job: RenderJobRecord;
  readonly attemptId: string;
  readonly workerLeaseId: string;
}

/** Archive input for {@link RenderQueueStore.completeJob}. */
export interface CompleteJobInput {
  readonly artifacts: readonly RenderArtifactInput[];
  readonly renderer?: RendererReceiptInfo;
  /**
   * Extra manifest fields (project/shot ids, asset pins, output params, ffprobe
   * summary, final video hash, ...) merged over the default receipt before it
   * is written to CAS as `manifest.json`.
   */
  readonly manifest?: Readonly<Record<string, unknown>>;
}

/** Filter for {@link RenderQueueStore.listJobs}. */
export interface ListJobsFilter {
  readonly status?: RenderJobStatus;
  readonly batchId?: string;
  readonly limit?: number;
}

/** One archived artifact plus its verified bytes. */
export interface ReadArtifactResult {
  readonly record: RenderArtifactRecord;
  readonly bytes: Uint8Array;
}

/** The persistent render queue. All methods are synchronous by design. */
export interface RenderQueueStore {
  readonly dataDir: string;
  readonly dbPath: string;
  readonly casRoot: string;

  /** Atomically create one job per spec, honoring the idempotency ledger. */
  createBatch(input: CreateBatchInput): CreateBatchResult;
  /** Atomically claim the highest-priority queued job, or `null` when idle. */
  claimNextQueuedJob(workerId: string): ClaimedRenderJob | null;
  /** Refresh the lease timestamp; throws `STALE_LEASE` when fenced out. */
  heartbeat(jobId: string, workerLeaseId: string): void;
  /** Record render progress; throws `STALE_LEASE` when fenced out. */
  updateProgress(jobId: string, workerLeaseId: string, framesCompleted: number): void;
  /** Archive artifacts + manifest and mark the job succeeded/durable. */
  completeJob(jobId: string, workerLeaseId: string, input: CompleteJobInput): RenderJobRecord;
  /** Mark a running job failed; throws `STALE_LEASE` when fenced out. */
  failJob(jobId: string, workerLeaseId: string, failure: RenderJobFailure): RenderJobRecord;
  /** Cancel a queued or running job (idempotent when already cancelled). */
  cancelJob(jobId: string): RenderJobRecord;
  /** Requeue a failed/cancelled job as a brand-new attempt. */
  retryJob(jobId: string): RenderJobRecord;
  /** Startup recovery: return `running` jobs to the queue. */
  requeueInterruptedJobs(): number;

  getJob(jobId: string): RenderJobRecord | null;
  getBatch(batchId: string): BatchSummary | null;
  listJobs(filter?: ListJobsFilter): readonly RenderJobRecord[];
  getArtifact(jobId: string, name: string): RenderArtifactRecord | null;
  readArtifact(jobId: string, name: string): ReadArtifactResult | null;
  queueStats(): QueueStats;

  /** Store bytes in the CAS; returns the canonical content hash and size. */
  putCasObject(bytes: Uint8Array): { readonly contentHash: string; readonly sizeBytes: number };
  /** Read and re-verify bytes by content hash. */
  readCasObject(contentHash: string): Uint8Array;

  close(): void;
}

interface JobRow {
  readonly job_id: string;
  readonly batch_id: string;
  readonly batch_index: number;
  readonly status: string;
  readonly stage: string;
  readonly execution_status: string;
  readonly archive_status: string;
  readonly reuse_status: string;
  readonly spec_aspect: string | null;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly duration_in_frames: number;
  readonly frame_count: number;
  readonly seed: string;
  readonly priority: number;
  readonly webhook_url: string | null;
  readonly request_fingerprint: string;
  readonly frames_completed: number;
  readonly total_frames: number;
  readonly attempt_count: number;
  readonly current_attempt_id: string | null;
  readonly worker_lease_id: string | null;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly idempotency_key: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
  readonly backend: string;
  readonly blender_config: string | null;
  readonly output_mode: string;
  readonly project_id: string | null;
  readonly shot_id: string | null;
  readonly audio_config: string | null;
  readonly asset_pins: string | null;
  readonly start_frame: number;
  readonly end_frame: number | null;
  readonly test_fixture: number;
  readonly input_props: string | null;
}

interface AttemptRow {
  readonly attempt_id: string;
  readonly job_id: string;
  readonly attempt_number: number;
  readonly status: string;
  readonly worker_lease_id: string | null;
  readonly frames_completed: number;
  readonly total_frames: number;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
}

interface ArtifactRow {
  readonly job_id: string;
  readonly name: string;
  readonly content_hash: string;
  readonly size_bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly frame: number | null;
  readonly role: string;
  readonly created_at: string;
}

interface IdempotencyRow {
  readonly idempotency_key: string;
  readonly request_fingerprint: string;
  readonly batch_id: string;
  readonly job_ids_json: string;
  readonly created_at: string;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS render_jobs (
  job_id              TEXT PRIMARY KEY,
  batch_id            TEXT NOT NULL,
  batch_index         INTEGER NOT NULL,
  status              TEXT NOT NULL,
  stage               TEXT NOT NULL,
  execution_status    TEXT NOT NULL,
  archive_status      TEXT NOT NULL,
  reuse_status        TEXT NOT NULL,
  spec_aspect         TEXT,
  width               INTEGER NOT NULL,
  height              INTEGER NOT NULL,
  fps                 INTEGER NOT NULL,
  duration_in_frames  INTEGER NOT NULL,
  frame_count         INTEGER NOT NULL,
  seed                TEXT NOT NULL,
  priority            INTEGER NOT NULL,
  webhook_url         TEXT,
  request_fingerprint TEXT NOT NULL,
  frames_completed    INTEGER NOT NULL DEFAULT 0,
  total_frames        INTEGER NOT NULL,
  attempt_count       INTEGER NOT NULL DEFAULT 0,
  current_attempt_id  TEXT,
  worker_lease_id     TEXT,
  error_code          TEXT,
  error_message       TEXT,
  idempotency_key     TEXT,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL,
  started_at          TEXT,
  finished_at         TEXT,
  backend             TEXT NOT NULL DEFAULT 'native',
  blender_config      TEXT,
  output_mode         TEXT NOT NULL DEFAULT 'mp4',
  project_id          TEXT,
  shot_id             TEXT,
  audio_config        TEXT,
  asset_pins          TEXT,
  start_frame         INTEGER NOT NULL DEFAULT 0,
  end_frame           INTEGER,
  test_fixture        INTEGER NOT NULL DEFAULT 0,
  input_props         TEXT
);
CREATE INDEX IF NOT EXISTS render_jobs_claim_idx
  ON render_jobs (status, priority DESC, created_at ASC);
CREATE INDEX IF NOT EXISTS render_jobs_batch_idx ON render_jobs (batch_id, batch_index);

CREATE TABLE IF NOT EXISTS render_job_attempts (
  attempt_id       TEXT PRIMARY KEY,
  job_id           TEXT NOT NULL REFERENCES render_jobs (job_id) ON DELETE CASCADE,
  attempt_number   INTEGER NOT NULL,
  status           TEXT NOT NULL,
  worker_lease_id  TEXT,
  frames_completed INTEGER NOT NULL DEFAULT 0,
  total_frames     INTEGER NOT NULL,
  error_message    TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  started_at       TEXT,
  finished_at      TEXT,
  UNIQUE (job_id, attempt_number)
);
CREATE INDEX IF NOT EXISTS render_job_attempts_job_idx ON render_job_attempts (job_id, attempt_number);

CREATE TABLE IF NOT EXISTS render_job_idempotency (
  idempotency_key     TEXT PRIMARY KEY,
  request_fingerprint TEXT NOT NULL,
  batch_id            TEXT NOT NULL,
  job_ids_json        TEXT NOT NULL,
  created_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS render_job_artifacts (
  job_id       TEXT NOT NULL REFERENCES render_jobs (job_id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  width        INTEGER,
  height       INTEGER,
  frame        INTEGER,
  role         TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (job_id, name)
);
`;

function nowIso(now: () => number): string {
  return new Date(now()).toISOString();
}

function staleLease(jobId: string): RenderApiError {
  return new RenderApiError(
    "STALE_LEASE",
    409,
    `worker lease is stale for job ${jobId}: it was cancelled, superseded or already finished.`,
  );
}

function assertArtifactName(name: string): void {
  if (!ARTIFACT_NAME_PATTERN.test(name) || name.includes("..")) {
    throw new RenderApiError(
      "BAD_REQUEST",
      400,
      `artifact name ${JSON.stringify(name)} is not a flat, traversal-free path segment.`,
    );
  }
}

function toJobFailure(row: {
  error_code: string | null;
  error_message: string | null;
}): RenderJobFailure | null {
  if (row.error_code === null) return null;
  return { code: row.error_code, message: row.error_message ?? "" };
}

function toAttempt(row: AttemptRow): RenderJobAttempt {
  return {
    attemptId: row.attempt_id,
    jobId: row.job_id,
    attemptNumber: row.attempt_number,
    status: row.status as RenderAttemptStatus,
    workerLeaseId: row.worker_lease_id,
    framesCompleted: row.frames_completed,
    totalFrames: row.total_frames,
    error:
      row.error_message === null ? null : { code: "ATTEMPT_FAILED", message: row.error_message },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function toArtifact(row: ArtifactRow): RenderArtifactRecord {
  return {
    name: row.name,
    contentHash: row.content_hash,
    sizeBytes: row.size_bytes,
    width: row.width,
    height: row.height,
    frame: row.frame,
    role: row.role as RenderArtifactRole,
    createdAt: row.created_at,
  };
}

/** Normalize a persisted backend value to the closed union. */
function toBackend(value: string): RenderBackend {
  return value === "blender" ? "blender" : "native";
}

/** Parse the persisted blender config JSON back into its typed shape. */
function parseStoredBlenderConfig(value: string | null): NormalizedBlenderJobConfig | null {
  if (value === null) return null;
  const parsed: unknown = JSON.parse(value);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RenderApiError("INTERNAL", 500, "the stored blender_config is not a JSON object.");
  }
  return parsed as NormalizedBlenderJobConfig;
}

/** Normalize a persisted output mode to the closed union (`mp4` default). */
function toOutputMode(value: string): OutputMode {
  return value === "frames" ? "frames" : "mp4";
}

/** Parse a stored JSON object column, validating its shape. */
function parseStoredObject(
  value: string | null,
  column: string,
): Readonly<Record<string, unknown>> | null {
  if (value === null) return null;
  const parsed: unknown = JSON.parse(value);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RenderApiError("INTERNAL", 500, `the stored ${column} is not a JSON object.`);
  }
  return parsed as Readonly<Record<string, unknown>>;
}

/** Parse the persisted audio config. */
function parseStoredAudioConfig(value: string | null): NormalizedRenderAudioConfig | null {
  if (value === null) return null;
  const parsed: unknown = JSON.parse(value);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RenderApiError("INTERNAL", 500, "the stored audio_config is not a JSON object.");
  }
  return parsed as NormalizedRenderAudioConfig;
}

/** Parse the persisted asset pins. */
function parseStoredAssetPins(value: string | null): readonly AssetPin[] {
  if (value === null) return [];
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed)) {
    throw new RenderApiError("INTERNAL", 500, "the stored asset_pins is not a JSON array.");
  }
  return parsed as AssetPin[];
}

function emptyStatusCounts(): Record<RenderJobStatus, number> {
  return { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 };
}

/**
 * Open (creating if needed) the render queue at `<dataDir>/render-api.sqlite`.
 *
 * Enables WAL and foreign keys before returning, and creates the CAS root.
 */
export function openRenderQueueStore(options: OpenRenderQueueStoreOptions): RenderQueueStore {
  if (typeof options.dataDir !== "string" || options.dataDir.length === 0) {
    throw new TypeError("openRenderQueueStore requires a non-empty dataDir.");
  }
  const dataDir = options.dataDir;
  const now = options.now ?? Date.now;
  const dbPath = join(dataDir, RENDER_QUEUE_DB_FILE);
  const casRoot = join(dataDir, RENDER_CAS_DIRECTORY);

  mkdirSync(dataDir, { recursive: true });
  mkdirSync(casRoot, { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA_SQL);

  // M3-02 migration: databases created before the dual-backend columns existed
  // get them added in place, so an in-flight queue never has to be recreated.
  const jobColumns = new Set(
    (db.prepare("PRAGMA table_info(render_jobs)").all() as unknown as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  if (!jobColumns.has("backend")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN backend TEXT NOT NULL DEFAULT 'native'");
  }
  if (!jobColumns.has("blender_config")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN blender_config TEXT");
  }
  // CLOSURE-S2 migration: video-export / scene / manifest columns.
  if (!jobColumns.has("output_mode")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN output_mode TEXT NOT NULL DEFAULT 'mp4'");
  }
  if (!jobColumns.has("project_id")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN project_id TEXT");
  }
  if (!jobColumns.has("shot_id")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN shot_id TEXT");
  }
  if (!jobColumns.has("audio_config")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN audio_config TEXT");
  }
  if (!jobColumns.has("asset_pins")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN asset_pins TEXT");
  }
  if (!jobColumns.has("start_frame")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN start_frame INTEGER NOT NULL DEFAULT 0");
  }
  if (!jobColumns.has("end_frame")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN end_frame INTEGER");
  }
  if (!jobColumns.has("test_fixture")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN test_fixture INTEGER NOT NULL DEFAULT 0");
  }
  if (!jobColumns.has("input_props")) {
    db.exec("ALTER TABLE render_jobs ADD COLUMN input_props TEXT");
  }
  // Existing rows predate explicit ranges; derive `end_frame` from their range.
  db.exec("UPDATE render_jobs SET end_frame = start_frame + frame_count WHERE end_frame IS NULL");

  let closed = false;

  function assertOpen(): void {
    if (closed) throw new Error("the render queue store is closed.");
  }

  function inTransaction<T>(fn: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    let committed = false;
    try {
      const result = fn();
      db.exec("COMMIT");
      committed = true;
      return result;
    } finally {
      if (!committed) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // The transaction was already unwound (e.g. SQLite aborted it).
        }
      }
    }
  }

  function jobRow(jobId: string): JobRow | undefined {
    return db.prepare("SELECT * FROM render_jobs WHERE job_id = ?").get(jobId) as unknown as
      JobRow | undefined;
  }

  function attemptRows(jobId: string): AttemptRow[] {
    return db
      .prepare("SELECT * FROM render_job_attempts WHERE job_id = ? ORDER BY attempt_number ASC")
      .all(jobId) as unknown as AttemptRow[];
  }

  function artifactRows(jobId: string): ArtifactRow[] {
    return db
      .prepare(
        "SELECT * FROM render_job_artifacts WHERE job_id = ? " +
          "ORDER BY CASE WHEN role = 'manifest' THEN 1 ELSE 0 END, frame ASC, name ASC",
      )
      .all(jobId) as unknown as ArtifactRow[];
  }

  function toJobRecord(row: JobRow): RenderJobRecord {
    return {
      jobId: row.job_id,
      batchId: row.batch_id,
      batchIndex: row.batch_index,
      status: row.status as RenderJobStatus,
      stage: row.stage as RenderJobStage,
      executionStatus: row.execution_status as RenderExecutionStatus,
      archiveStatus: row.archive_status as RenderArchiveStatus,
      reuseStatus: row.reuse_status as RenderReuseStatus,
      spec: {
        aspect: row.spec_aspect as RenderJobSpec["aspect"],
        width: row.width,
        height: row.height,
        fps: row.fps,
        durationInFrames: row.duration_in_frames,
        frameCount: row.frame_count,
        seed: row.seed,
        priority: row.priority,
        webhookUrl: row.webhook_url,
        backend: toBackend(row.backend),
        blender: parseStoredBlenderConfig(row.blender_config),
        projectId: row.project_id,
        shotId: row.shot_id,
        outputMode: toOutputMode(row.output_mode),
        startFrame: row.start_frame,
        endFrame: row.end_frame ?? row.start_frame + row.frame_count,
        testFixture: row.test_fixture === 1,
        assetPins: parseStoredAssetPins(row.asset_pins),
        audio: parseStoredAudioConfig(row.audio_config),
        inputProps: parseStoredObject(row.input_props, "input_props"),
      },
      requestFingerprint: row.request_fingerprint,
      framesCompleted: row.frames_completed,
      totalFrames: row.total_frames,
      attemptCount: row.attempt_count,
      currentAttemptId: row.current_attempt_id,
      workerLeaseId: row.worker_lease_id,
      error: toJobFailure(row),
      idempotencyKey: row.idempotency_key,
      attempts: attemptRows(row.job_id).map(toAttempt),
      artifacts: artifactRows(row.job_id).map(toArtifact),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  }

  function getJob(jobId: string): RenderJobRecord | null {
    assertOpen();
    const row = jobRow(jobId);
    return row === undefined ? null : toJobRecord(row);
  }

  function requireJob(jobId: string): RenderJobRecord {
    const job = getJob(jobId);
    if (job === null) {
      throw new RenderApiError("NOT_FOUND", 404, `no render job ${JSON.stringify(jobId)} exists.`);
    }
    return job;
  }

  function createBatch(input: CreateBatchInput): CreateBatchResult {
    assertOpen();
    if (input.specs.length === 0) {
      throw new RenderApiError("BAD_REQUEST", 400, "a batch must contain at least one job spec.");
    }
    return inTransaction(() => {
      if (input.idempotencyKey !== null) {
        const existing = db
          .prepare("SELECT * FROM render_job_idempotency WHERE idempotency_key = ?")
          .get(input.idempotencyKey) as unknown as IdempotencyRow | undefined;
        if (existing !== undefined) {
          if (existing.request_fingerprint !== input.requestFingerprint) {
            throw new RenderApiError(
              "IDEMPOTENCY_CONFLICT",
              409,
              `Idempotency-Key ${JSON.stringify(input.idempotencyKey)} was already used for a different payload.`,
            );
          }
          const jobIds = JSON.parse(existing.job_ids_json) as string[];
          return {
            batchId: existing.batch_id,
            jobs: jobIds.map((jobId) => requireJob(jobId)),
            idempotentHit: true,
          };
        }
      }

      const batchId = `batch_${randomUUID()}`;
      const createdAt = nowIso(now);
      const jobIds: string[] = [];
      const insertJob = db.prepare(
        "INSERT INTO render_jobs (" +
          "job_id, batch_id, batch_index, status, stage, execution_status, archive_status, " +
          "reuse_status, spec_aspect, width, height, fps, duration_in_frames, frame_count, seed, " +
          "priority, webhook_url, request_fingerprint, frames_completed, total_frames, " +
          "attempt_count, current_attempt_id, worker_lease_id, error_code, error_message, " +
          "idempotency_key, created_at, updated_at, started_at, finished_at, backend, " +
          "blender_config, output_mode, project_id, shot_id, audio_config, asset_pins, " +
          "start_frame, end_frame, test_fixture, input_props" +
          ") VALUES (" +
          "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, " +
          "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, " +
          "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, " +
          "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?" +
          ")",
      );

      for (let index = 0; index < input.specs.length; index += 1) {
        const spec = input.specs[index];
        if (spec === undefined) continue;
        const jobId = `job_${randomUUID()}`;
        insertJob.run(
          jobId,
          batchId,
          index,
          "queued",
          "requested",
          "pending",
          "pending",
          "none",
          spec.aspect,
          spec.width,
          spec.height,
          spec.fps,
          spec.durationInFrames,
          spec.frameCount,
          spec.seed,
          spec.priority,
          spec.webhookUrl,
          input.requestFingerprint,
          0,
          spec.frameCount,
          0,
          null,
          null,
          null,
          null,
          input.idempotencyKey,
          createdAt,
          createdAt,
          null,
          null,
          spec.backend,
          spec.blender === null ? null : JSON.stringify(spec.blender),
          spec.outputMode,
          spec.projectId,
          spec.shotId,
          spec.audio === null ? null : JSON.stringify(spec.audio),
          JSON.stringify(spec.assetPins),
          spec.startFrame,
          spec.endFrame,
          spec.testFixture ? 1 : 0,
          spec.inputProps === null ? null : JSON.stringify(spec.inputProps),
        );
        jobIds.push(jobId);
      }

      if (input.idempotencyKey !== null) {
        db.prepare(
          "INSERT INTO render_job_idempotency (" +
            "idempotency_key, request_fingerprint, batch_id, job_ids_json, created_at" +
            ") VALUES (?, ?, ?, ?, ?)",
        ).run(
          input.idempotencyKey,
          input.requestFingerprint,
          batchId,
          JSON.stringify(jobIds),
          createdAt,
        );
      }

      return {
        batchId,
        jobs: jobIds.map((jobId) => requireJob(jobId)),
        idempotentHit: false,
      };
    });
  }

  function claimNextQueuedJob(workerId: string): ClaimedRenderJob | null {
    assertOpen();
    if (workerId.length === 0) throw new TypeError("claimNextQueuedJob requires a workerId.");
    return inTransaction(() => {
      const row = db
        .prepare(
          "SELECT * FROM render_jobs WHERE status = 'queued' " +
            "ORDER BY priority DESC, created_at ASC, batch_index ASC LIMIT 1",
        )
        .get() as unknown as JobRow | undefined;
      if (row === undefined) return null;

      const claimedAt = nowIso(now);
      const workerLeaseId = `${workerId}:${randomUUID()}`;
      let attemptId: string | null = row.current_attempt_id;
      let reusable = false;
      if (attemptId !== null) {
        const current = db
          .prepare("SELECT status FROM render_job_attempts WHERE attempt_id = ?")
          .get(attemptId) as unknown as { status: string } | undefined;
        reusable = current?.status === "queued";
      }

      if (!reusable) {
        const attemptNumber = row.attempt_count + 1;
        attemptId = `attempt_${randomUUID()}`;
        db.prepare(
          "INSERT INTO render_job_attempts (" +
            "attempt_id, job_id, attempt_number, status, worker_lease_id, frames_completed, " +
            "total_frames, error_message, created_at, updated_at, started_at, finished_at" +
            ") VALUES (?, ?, ?, 'queued', NULL, 0, ?, NULL, ?, ?, NULL, NULL)",
        ).run(attemptId, row.job_id, attemptNumber, row.total_frames, claimedAt, claimedAt);
        db.prepare(
          "UPDATE render_jobs SET attempt_count = ?, current_attempt_id = ? WHERE job_id = ?",
        ).run(attemptNumber, attemptId, row.job_id);
      }

      db.prepare(
        "UPDATE render_job_attempts SET status = 'running', worker_lease_id = ?, " +
          "started_at = COALESCE(started_at, ?), updated_at = ? WHERE attempt_id = ?",
      ).run(workerLeaseId, claimedAt, claimedAt, attemptId);
      db.prepare(
        "UPDATE render_jobs SET status = 'running', stage = 'resolved', " +
          "execution_status = 'running', worker_lease_id = ?, " +
          "started_at = COALESCE(started_at, ?), updated_at = ? WHERE job_id = ?",
      ).run(workerLeaseId, claimedAt, claimedAt, row.job_id);

      return {
        job: requireJob(row.job_id),
        attemptId: attemptId as string,
        workerLeaseId,
      };
    });
  }

  function heartbeat(jobId: string, workerLeaseId: string): void {
    assertOpen();
    const updatedAt = nowIso(now);
    inTransaction(() => {
      const result = db
        .prepare(
          "UPDATE render_jobs SET updated_at = ? " +
            "WHERE job_id = ? AND worker_lease_id = ? AND status = 'running'",
        )
        .run(updatedAt, jobId, workerLeaseId);
      if (Number(result.changes) === 0) throw staleLease(jobId);
      db.prepare(
        "UPDATE render_job_attempts SET updated_at = ? " +
          "WHERE job_id = ? AND worker_lease_id = ? AND status = 'running'",
      ).run(updatedAt, jobId, workerLeaseId);
    });
  }

  function updateProgress(jobId: string, workerLeaseId: string, framesCompleted: number): void {
    assertOpen();
    if (!Number.isInteger(framesCompleted) || framesCompleted < 0) {
      throw new RenderApiError(
        "BAD_REQUEST",
        400,
        `framesCompleted must be a non-negative integer, got ${String(framesCompleted)}.`,
      );
    }
    const updatedAt = nowIso(now);
    inTransaction(() => {
      const result = db
        .prepare(
          "UPDATE render_jobs SET frames_completed = MIN(?, total_frames), updated_at = ? " +
            "WHERE job_id = ? AND worker_lease_id = ? AND status = 'running'",
        )
        .run(framesCompleted, updatedAt, jobId, workerLeaseId);
      if (Number(result.changes) === 0) throw staleLease(jobId);
      db.prepare(
        "UPDATE render_job_attempts SET frames_completed = MIN(?, total_frames), updated_at = ? " +
          "WHERE job_id = ? AND worker_lease_id = ? AND status = 'running'",
      ).run(framesCompleted, updatedAt, jobId, workerLeaseId);
    });
  }

  function putCasObject(bytes: Uint8Array): { contentHash: string; sizeBytes: number } {
    assertOpen();
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError("putCasObject expects a Uint8Array of raw bytes.");
    }
    const contentHash = computeContentHash(bytes);
    const relative = computeCanonicalCasPath(contentHash);
    const objectPath = join(casRoot, relative);
    if (existsSync(objectPath)) {
      const existing = readFileSync(objectPath);
      if (computeContentHash(existing) !== contentHash) {
        throw new RenderApiError(
          "INTERNAL",
          500,
          `CAS object ${contentHash} already exists with different bytes; refusing to overwrite.`,
        );
      }
      return { contentHash, sizeBytes: existing.byteLength };
    }
    mkdirSync(dirname(objectPath), { recursive: true });
    const tempPath = join(casRoot, `.tmp-${process.pid}-${randomUUID()}`);
    try {
      writeFileSync(tempPath, bytes);
      renameSync(tempPath, objectPath);
    } catch (error) {
      rmSync(tempPath, { force: true });
      throw error;
    }
    return { contentHash, sizeBytes: bytes.byteLength };
  }

  function readCasObject(contentHash: string): Uint8Array {
    assertOpen();
    if (!CAS_HASH_PATTERN.test(contentHash)) {
      throw new RenderApiError(
        "BAD_REQUEST",
        400,
        `expected a "sha256:<64 lowercase hex>" content hash, got ${JSON.stringify(contentHash)}.`,
      );
    }
    const objectPath = join(casRoot, computeCanonicalCasPath(contentHash));
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(objectPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new RenderApiError("NOT_FOUND", 404, `no CAS bytes exist for ${contentHash}.`);
      }
      throw error;
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new RenderApiError(
        "INTERNAL",
        500,
        `the CAS path for ${contentHash} is a symlink or not a regular file.`,
      );
    }
    if (stats.size > MAX_CAS_OBJECT_BYTES) {
      throw new RenderApiError(
        "INTERNAL",
        500,
        `the CAS object ${contentHash} exceeds the ${MAX_CAS_OBJECT_BYTES} byte read ceiling.`,
      );
    }
    const bytes = readFileSync(objectPath);
    if (computeContentHash(bytes) !== contentHash) {
      throw new RenderApiError(
        "INTERNAL",
        500,
        `the CAS object ${contentHash} does not hash to its content address (tampered).`,
      );
    }
    return bytes;
  }

  function completeJob(
    jobId: string,
    workerLeaseId: string,
    input: CompleteJobInput,
  ): RenderJobRecord {
    assertOpen();
    const before = requireJob(jobId);
    if (before.status !== "running" || before.workerLeaseId !== workerLeaseId) {
      throw staleLease(jobId);
    }

    const names = new Set<string>();
    const prepared: Array<{
      readonly name: string;
      readonly contentHash: string;
      readonly sizeBytes: number;
      readonly width: number | null;
      readonly height: number | null;
      readonly frame: number | null;
      readonly role: RenderArtifactRole;
    }> = [];

    for (const artifact of input.artifacts) {
      assertArtifactName(artifact.name);
      if (names.has(artifact.name)) {
        throw new RenderApiError(
          "BAD_REQUEST",
          400,
          `duplicate artifact name ${JSON.stringify(artifact.name)} in one job.`,
        );
      }
      names.add(artifact.name);
      const stored = putCasObject(artifact.bytes);
      prepared.push({
        name: artifact.name,
        contentHash: stored.contentHash,
        sizeBytes: stored.sizeBytes,
        width: artifact.width ?? null,
        height: artifact.height ?? null,
        frame: artifact.frame ?? null,
        role: artifact.role,
      });
    }

    const completedAt = nowIso(now);
    const receipt = {
      jobId,
      attemptId: before.currentAttemptId,
      renderer: input.renderer ?? null,
      spec: before.spec,
      artifacts: prepared.map((artifact) => ({
        name: artifact.name,
        contentHash: artifact.contentHash,
        sizeBytes: artifact.sizeBytes,
        width: artifact.width,
        height: artifact.height,
        frame: artifact.frame,
        role: artifact.role,
      })),
      framesCompleted: before.totalFrames,
      totalFrames: before.totalFrames,
      completedAt,
      ...(input.manifest ?? {}),
    };
    const manifestBytes = new TextEncoder().encode(`${JSON.stringify(receipt, null, 2)}\n`);
    const manifest = putCasObject(manifestBytes);
    prepared.push({
      name: RENDER_MANIFEST_ARTIFACT_NAME,
      contentHash: manifest.contentHash,
      sizeBytes: manifest.sizeBytes,
      width: null,
      height: null,
      frame: null,
      role: "manifest",
    });

    return inTransaction(() => {
      const row = jobRow(jobId);
      if (row === undefined || row.status !== "running" || row.worker_lease_id !== workerLeaseId) {
        throw staleLease(jobId);
      }
      db.prepare(
        "UPDATE render_jobs SET status = 'succeeded', stage = 'result', " +
          "execution_status = 'succeeded', archive_status = 'durable', frames_completed = total_frames, " +
          "worker_lease_id = NULL, error_code = NULL, error_message = NULL, " +
          "finished_at = ?, updated_at = ? WHERE job_id = ?",
      ).run(completedAt, completedAt, jobId);
      if (row.current_attempt_id !== null) {
        db.prepare(
          "UPDATE render_job_attempts SET status = 'succeeded', frames_completed = total_frames, " +
            "worker_lease_id = NULL, error_message = NULL, finished_at = ?, updated_at = ? " +
            "WHERE attempt_id = ?",
        ).run(completedAt, completedAt, row.current_attempt_id);
      }
      const insertArtifact = db.prepare(
        "INSERT INTO render_job_artifacts (" +
          "job_id, name, content_hash, size_bytes, width, height, frame, role, created_at" +
          ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const artifact of prepared) {
        insertArtifact.run(
          jobId,
          artifact.name,
          artifact.contentHash,
          artifact.sizeBytes,
          artifact.width,
          artifact.height,
          artifact.frame,
          artifact.role,
          completedAt,
        );
      }
      return requireJob(jobId);
    });
  }

  function failJob(
    jobId: string,
    workerLeaseId: string,
    failure: RenderJobFailure,
  ): RenderJobRecord {
    assertOpen();
    return inTransaction(() => {
      const row = jobRow(jobId);
      if (row === undefined) {
        throw new RenderApiError(
          "NOT_FOUND",
          404,
          `no render job ${JSON.stringify(jobId)} exists.`,
        );
      }
      if (row.status !== "running" || row.worker_lease_id !== workerLeaseId) {
        throw staleLease(jobId);
      }
      const failedAt = nowIso(now);
      db.prepare(
        "UPDATE render_jobs SET status = 'failed', stage = 'executed', " +
          "execution_status = 'failed', archive_status = 'pending', worker_lease_id = NULL, " +
          "error_code = ?, error_message = ?, finished_at = ?, updated_at = ? WHERE job_id = ?",
      ).run(failure.code, failure.message, failedAt, failedAt, jobId);
      if (row.current_attempt_id !== null) {
        db.prepare(
          "UPDATE render_job_attempts SET status = 'failed', worker_lease_id = NULL, " +
            "error_message = ?, finished_at = ?, updated_at = ? " +
            "WHERE attempt_id = ? AND status = 'running'",
        ).run(failure.message, failedAt, failedAt, row.current_attempt_id);
      }
      return requireJob(jobId);
    });
  }

  function cancelJob(jobId: string): RenderJobRecord {
    assertOpen();
    return inTransaction(() => {
      const row = jobRow(jobId);
      if (row === undefined) {
        throw new RenderApiError(
          "NOT_FOUND",
          404,
          `no render job ${JSON.stringify(jobId)} exists.`,
        );
      }
      if (row.status === "cancelled") return requireJob(jobId);
      if (isTerminalJobStatus(row.status as RenderJobStatus)) {
        throw new RenderApiError(
          "INVALID_STATE",
          409,
          `render job ${jobId} is already ${row.status}; only queued/running jobs can be cancelled.`,
        );
      }
      const cancelledAt = nowIso(now);
      // Clearing the lease is the fence: a worker that is mid-render will be
      // rejected with STALE_LEASE on its next progress/complete call.
      db.prepare(
        "UPDATE render_jobs SET status = 'cancelled', execution_status = 'cancelled', " +
          "worker_lease_id = NULL, finished_at = ?, updated_at = ? WHERE job_id = ?",
      ).run(cancelledAt, cancelledAt, jobId);
      if (row.current_attempt_id !== null) {
        db.prepare(
          "UPDATE render_job_attempts SET status = 'cancelled', worker_lease_id = NULL, " +
            "finished_at = ?, updated_at = ? WHERE attempt_id = ? AND status IN ('queued', 'running')",
        ).run(cancelledAt, cancelledAt, row.current_attempt_id);
      }
      return requireJob(jobId);
    });
  }

  function retryJob(jobId: string): RenderJobRecord {
    assertOpen();
    return inTransaction(() => {
      const row = jobRow(jobId);
      if (row === undefined) {
        throw new RenderApiError(
          "NOT_FOUND",
          404,
          `no render job ${JSON.stringify(jobId)} exists.`,
        );
      }
      if (row.status !== "failed" && row.status !== "cancelled") {
        throw new RenderApiError(
          "INVALID_STATE",
          409,
          `render job ${jobId} is ${row.status}; only failed/cancelled jobs can be retried.`,
        );
      }
      const createdAt = nowIso(now);
      const attemptNumber = row.attempt_count + 1;
      const attemptId = `attempt_${randomUUID()}`;
      db.prepare(
        "INSERT INTO render_job_attempts (" +
          "attempt_id, job_id, attempt_number, status, worker_lease_id, frames_completed, " +
          "total_frames, error_message, created_at, updated_at, started_at, finished_at" +
          ") VALUES (?, ?, ?, 'queued', NULL, 0, ?, NULL, ?, ?, NULL, NULL)",
      ).run(attemptId, jobId, attemptNumber, row.total_frames, createdAt, createdAt);
      db.prepare(
        "UPDATE render_jobs SET status = 'queued', stage = 'requested', " +
          "execution_status = 'pending', archive_status = 'pending', frames_completed = 0, " +
          "attempt_count = ?, current_attempt_id = ?, worker_lease_id = NULL, " +
          "error_code = NULL, error_message = NULL, started_at = NULL, finished_at = NULL, " +
          "updated_at = ? WHERE job_id = ?",
      ).run(attemptNumber, attemptId, createdAt, jobId);
      return requireJob(jobId);
    });
  }

  function requeueInterruptedJobs(): number {
    assertOpen();
    return inTransaction(() => {
      const rows = db
        .prepare("SELECT job_id, current_attempt_id FROM render_jobs WHERE status = 'running'")
        .all() as unknown as Array<{ job_id: string; current_attempt_id: string | null }>;
      const recoveredAt = nowIso(now);
      for (const row of rows) {
        if (row.current_attempt_id !== null) {
          db.prepare(
            "UPDATE render_job_attempts SET status = 'interrupted', worker_lease_id = NULL, " +
              "error_message = COALESCE(error_message, 'process interrupted before completion'), " +
              "finished_at = ?, updated_at = ? WHERE attempt_id = ? AND status = 'running'",
          ).run(recoveredAt, recoveredAt, row.current_attempt_id);
        }
        db.prepare(
          "UPDATE render_jobs SET status = 'queued', stage = 'requested', " +
            "execution_status = 'pending', worker_lease_id = NULL, current_attempt_id = NULL, " +
            "started_at = NULL, updated_at = ? WHERE job_id = ? AND status = 'running'",
        ).run(recoveredAt, row.job_id);
      }
      return rows.length;
    });
  }

  function listJobs(filter: ListJobsFilter = {}): readonly RenderJobRecord[] {
    assertOpen();
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (filter.status !== undefined) {
      if (!isRenderJobStatus(filter.status)) {
        throw new RenderApiError(
          "BAD_REQUEST",
          400,
          `unknown job status ${String(filter.status)}.`,
        );
      }
      clauses.push("status = ?");
      params.push(filter.status);
    }
    if (filter.batchId !== undefined) {
      clauses.push("batch_id = ?");
      params.push(filter.batchId);
    }
    let sql = "SELECT * FROM render_jobs";
    if (clauses.length > 0) sql += ` WHERE ${clauses.join(" AND ")}`;
    sql += " ORDER BY created_at ASC, batch_index ASC";
    if (filter.limit !== undefined) {
      sql += " LIMIT ?";
      params.push(filter.limit);
    }
    const rows = db.prepare(sql).all(...params) as unknown as JobRow[];
    return rows.map(toJobRecord);
  }

  function getBatch(batchId: string): BatchSummary | null {
    assertOpen();
    const rows = db
      .prepare(
        "SELECT job_id, status, created_at, updated_at FROM render_jobs " +
          "WHERE batch_id = ? ORDER BY batch_index ASC",
      )
      .all(batchId) as unknown as Array<{
      job_id: string;
      status: string;
      created_at: string;
      updated_at: string;
    }>;
    if (rows.length === 0) return null;
    const counts = emptyStatusCounts();
    let createdAt = rows[0]?.created_at ?? "";
    let updatedAt = rows[0]?.updated_at ?? "";
    for (const row of rows) {
      if (isRenderJobStatus(row.status)) counts[row.status] += 1;
      if (row.created_at < createdAt) createdAt = row.created_at;
      if (row.updated_at > updatedAt) updatedAt = row.updated_at;
    }
    return {
      batchId,
      jobCount: rows.length,
      jobIds: rows.map((row) => row.job_id),
      statusCounts: counts,
      createdAt,
      updatedAt,
    };
  }

  function getArtifact(jobId: string, name: string): RenderArtifactRecord | null {
    assertOpen();
    const row = db
      .prepare("SELECT * FROM render_job_artifacts WHERE job_id = ? AND name = ?")
      .get(jobId, name) as unknown as ArtifactRow | undefined;
    return row === undefined ? null : toArtifact(row);
  }

  function readArtifact(jobId: string, name: string): ReadArtifactResult | null {
    const record = getArtifact(jobId, name);
    if (record === null) return null;
    return { record, bytes: readCasObject(record.contentHash) };
  }

  function queueStats(): QueueStats {
    assertOpen();
    const counts = emptyStatusCounts();
    const rows = db
      .prepare("SELECT status, COUNT(*) AS count FROM render_jobs GROUP BY status")
      .all() as unknown as Array<{ status: string; count: number }>;
    for (const row of rows) {
      if (isRenderJobStatus(row.status)) counts[row.status] = row.count;
    }
    let total = 0;
    for (const status of RENDER_JOB_STATUSES) total += counts[status];
    return {
      queued: counts.queued,
      running: counts.running,
      succeeded: counts.succeeded,
      failed: counts.failed,
      cancelled: counts.cancelled,
      total,
    };
  }

  return {
    dataDir,
    dbPath,
    casRoot,
    createBatch,
    claimNextQueuedJob,
    heartbeat,
    updateProgress,
    completeJob,
    failJob,
    cancelJob,
    retryJob,
    requeueInterruptedJobs,
    getJob,
    getBatch,
    listJobs,
    getArtifact,
    readArtifact,
    queueStats,
    putCasObject,
    readCasObject,
    close: () => {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
