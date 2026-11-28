// M2 + S5 (VM-REQ-PRODUCTION-ASSETS-001 P1/P2; VM-REQ-RUNTIME-ASSET-SEPARATION-001
// A13/A14) — Persistent production run store:
//   - Unified run/attempt/event/retention lifecycle for single-shot, sequence and
//     standalone media-generation operations;
//   - Explicit request-token idempotency resolved BEFORE the current head is
//     interpreted, with fingerprint conflict rejection (RA-15);
//   - Per-attempt four-stage immutable CAS snapshots (requested / resolved /
//     executed / result) that a retry never overwrites (RA-13/RA-14/RA-15);
//   - `active_attempt_id` + `worker_lease_id` fencing: a stale worker can never
//     complete an attempt that has been superseded (RA-15);
//   - Full required-object closure verified against real CAS bytes BEFORE
//     `archive_status = "durable"` (RA-16);
//   - Execution and archive are separate facts: a succeeded render whose archive
//     faults stays `succeeded` + `pending-recovery` and can be finished by
//     `recoverPendingArchive` WITHOUT re-running execution (RA-17);
//   - Three independent status axes: `execution`, `archive`, `reuse`.

import { createHash, randomUUID } from "node:crypto";

import type { ProjectStoreConnection } from "../connection.js";
import { createCasByteStore, type CasByteStore } from "../cas/byte-store.js";
import { isCasHash } from "../cas/hash.js";
import { enqueueExtractionTask } from "./extraction-outbox.js";

export type ProductionOperation = "shot_export" | "sequence_export" | "media_generation";

export type ProductionExecutionStatus =
  "preparing" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted";

export type ProductionArchiveStatus =
  "pending" | "prepared" | "durable" | "failed" | "pending-recovery" | "recoverable";

export type ProductionReuseStatus =
  "none" | "queued" | "candidate" | "validated" | "published" | "rejected" | "no-change";

export type ProductionStage = "requested" | "resolved" | "executed" | "result" | "archived";

export type RetentionRole =
  "deliverable" | "snapshot" | "receipt" | "evidence" | "dependency" | "cache";

export type RetentionClass = "required_original" | "rebuildable_cache";

export type ProductionStoreErrorCode =
  | "IDEMPOTENCY_CONFLICT"
  | "RUN_NOT_FOUND"
  | "ATTEMPT_NOT_FOUND"
  | "STALE_ATTEMPT"
  | "MISSING_REQUIRED_OBJECT"
  | "INVALID_INPUT";

export class ProductionStoreError extends Error {
  readonly code: ProductionStoreErrorCode;

  constructor(code: ProductionStoreErrorCode, message: string) {
    super(message);
    this.name = "ProductionStoreError";
    this.code = code;
  }
}

export interface ProductionRetentionEntry {
  readonly objectRef: string;
  readonly role: RetentionRole;
  readonly retentionClass: RetentionClass;
}

export interface ProductionRunRecord {
  readonly runId: string;
  readonly projectId: string;
  readonly operation: ProductionOperation;
  readonly callerScope: string;
  readonly requestToken: string | null;
  readonly requestFingerprint: string;
  readonly baseRevisionId: string | null;
  readonly executionStatus: ProductionExecutionStatus;
  readonly archiveStatus: ProductionArchiveStatus;
  readonly reuseStatus: ProductionReuseStatus;
  readonly requestedSnapshotRef: string | null;
  readonly resolvedSnapshotRef: string | null;
  readonly executedRef: string | null;
  readonly resultManifestRef: string | null;
  readonly retentionManifestRef: string | null;
  readonly receiptRef: string | null;
  readonly archiveManifestRef: string | null;
  readonly activeAttemptId: string | null;
  readonly workerLeaseId: string | null;
  readonly failureReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProductionAttemptRecord {
  readonly attemptId: string;
  readonly runId: string;
  readonly attemptNumber: number;
  readonly stage: string;
  readonly requestedRef: string | null;
  readonly resolvedRef: string | null;
  readonly resolvedSnapshotRef: string | null;
  readonly executedRef: string | null;
  readonly resultRef: string | null;
  readonly resultManifestRef: string | null;
  readonly retentionManifestRef: string | null;
  readonly workerLeaseId: string | null;
  readonly requestFingerprint: string | null;
  readonly executedIdentity: Readonly<Record<string, unknown>> | null;
  readonly status: ProductionExecutionStatus;
  readonly errorMessage: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BeginProductionRunInput {
  readonly projectId: string;
  readonly operation: ProductionOperation;
  readonly callerScope: string;
  readonly requestToken?: string | null;
  readonly requestPayload: Readonly<Record<string, unknown>>;
  readonly baseRevisionId?: string | null;
  /** Optional caller-supplied worker lease; a fresh one is minted otherwise. */
  readonly workerLeaseId?: string | null;
}

export interface BeginProductionRunResult {
  readonly run: ProductionRunRecord;
  readonly attempt: ProductionAttemptRecord;
  readonly idempotentHit: boolean;
}

export interface RecordResolvedStageInput {
  readonly runId: string;
  readonly attemptId: string;
  readonly resolvedSnapshot: Readonly<Record<string, unknown>>;
  readonly requiredDependencies?: readonly ProductionRetentionEntry[];
  readonly workerLeaseId?: string | null;
}

export interface RecordExecutedStageInput {
  readonly runId: string;
  readonly attemptId: string;
  /** The exact frozen `resolved` plan the executor consumed. */
  readonly consumedResolvedRef?: string | null;
  readonly executedIdentity: Readonly<Record<string, unknown>>;
  readonly workerLeaseId?: string | null;
}

export interface RecordResultStageInput {
  readonly runId: string;
  readonly attemptId: string;
  readonly executionStatus: Exclude<ProductionExecutionStatus, "preparing" | "running">;
  readonly executedIdentity?: Readonly<Record<string, unknown>>;
  readonly resultManifest?: Readonly<Record<string, unknown>>;
  readonly receipt?: Readonly<Record<string, unknown>>;
  readonly retentionEntries?: readonly ProductionRetentionEntry[];
  readonly failureReason?: string | null;
  readonly workerLeaseId?: string | null;
}

export interface ArchiveProductionRunInput {
  readonly runId: string;
  readonly attemptId?: string;
  readonly workerLeaseId?: string | null;
}

export interface CompleteProductionRunInput {
  readonly runId: string;
  readonly attemptId: string;
  readonly executionStatus: Exclude<ProductionExecutionStatus, "preparing" | "running">;
  readonly executedIdentity?: Readonly<Record<string, unknown>>;
  readonly resultManifest?: Readonly<Record<string, unknown>>;
  readonly receipt?: Readonly<Record<string, unknown>>;
  readonly retentionEntries?: readonly ProductionRetentionEntry[];
  readonly failureReason?: string | null;
  readonly workerLeaseId?: string | null;
}

export interface ProductionStore {
  beginRun(input: BeginProductionRunInput): BeginProductionRunResult;
  startRetryAttempt(runId: string, workerLeaseId?: string | null): ProductionAttemptRecord;
  recordResolvedStage(input: RecordResolvedStageInput): ProductionRunRecord;
  recordExecutedStage(input: RecordExecutedStageInput): ProductionRunRecord;
  recordResultStage(input: RecordResultStageInput): ProductionRunRecord;
  archiveRun(input: ArchiveProductionRunInput): ProductionRunRecord;
  completeRun(input: CompleteProductionRunInput): ProductionRunRecord;
  recoverPendingArchive(runId: string): ProductionRunRecord;
  updateReuseStatus(input: {
    readonly runId: string;
    readonly reuseStatus: ProductionReuseStatus;
    readonly detail?: Readonly<Record<string, unknown>>;
  }): ProductionRunRecord;
  getRunById(runId: string): ProductionRunRecord | null;
  getAttemptById(attemptId: string): ProductionAttemptRecord | null;
  listRunAttempts(runId: string): readonly ProductionAttemptRecord[];
  getRunReceipt(runId: string): Readonly<Record<string, unknown>> | null;
  listProjectRuns(projectId: string, limit?: number): readonly ProductionRunRecord[];
  listRunRetentionRefs(runId: string): readonly ProductionRetentionEntry[];
  recoverInterruptedRuns(): readonly string[];
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

function fingerprintRequest(payload: Readonly<Record<string, unknown>>): string {
  return `req:${createHash("sha256").update(canonicalJson(payload)).digest("hex")}`;
}

function newWorkerLeaseId(): string {
  return `wrk_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

interface RunRow {
  readonly run_id: string;
  readonly project_id: string;
  readonly operation: string;
  readonly caller_scope: string;
  readonly request_token: string | null;
  readonly request_fingerprint: string;
  readonly base_revision_id: string | null;
  readonly execution_status: string;
  readonly archive_status: string;
  readonly reuse_status: string;
  readonly requested_snapshot_ref: string | null;
  readonly resolved_snapshot_ref: string | null;
  readonly executed_ref: string | null;
  readonly result_manifest_ref: string | null;
  readonly retention_manifest_ref: string | null;
  readonly receipt_ref: string | null;
  readonly archive_manifest_ref: string | null;
  readonly active_attempt_id: string | null;
  readonly worker_lease_id: string | null;
  readonly failure_reason: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

interface AttemptRow {
  readonly attempt_id: string;
  readonly run_id: string;
  readonly attempt_number: number;
  readonly stage: string;
  readonly requested_ref: string | null;
  readonly resolved_ref: string | null;
  readonly resolved_snapshot_ref: string | null;
  readonly executed_ref: string | null;
  readonly result_ref: string | null;
  readonly result_manifest_ref: string | null;
  readonly retention_manifest_ref: string | null;
  readonly worker_lease_id: string | null;
  readonly request_fingerprint: string | null;
  readonly executed_identity_json: string | null;
  readonly status: string;
  readonly error_message: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

function mapRun(row: RunRow): ProductionRunRecord {
  return Object.freeze({
    runId: row.run_id,
    projectId: row.project_id,
    operation: row.operation as ProductionOperation,
    callerScope: row.caller_scope,
    requestToken: row.request_token,
    requestFingerprint: row.request_fingerprint,
    baseRevisionId: row.base_revision_id,
    executionStatus: row.execution_status as ProductionExecutionStatus,
    archiveStatus: row.archive_status as ProductionArchiveStatus,
    reuseStatus: row.reuse_status as ProductionReuseStatus,
    requestedSnapshotRef: row.requested_snapshot_ref,
    resolvedSnapshotRef: row.resolved_snapshot_ref,
    executedRef: row.executed_ref,
    resultManifestRef: row.result_manifest_ref,
    retentionManifestRef: row.retention_manifest_ref,
    receiptRef: row.receipt_ref,
    archiveManifestRef: row.archive_manifest_ref,
    activeAttemptId: row.active_attempt_id,
    workerLeaseId: row.worker_lease_id,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function mapAttempt(row: AttemptRow): ProductionAttemptRecord {
  return Object.freeze({
    attemptId: row.attempt_id,
    runId: row.run_id,
    attemptNumber: row.attempt_number,
    stage: row.stage,
    requestedRef: row.requested_ref,
    resolvedRef: row.resolved_ref,
    resolvedSnapshotRef: row.resolved_snapshot_ref,
    executedRef: row.executed_ref,
    resultRef: row.result_ref,
    resultManifestRef: row.result_manifest_ref,
    retentionManifestRef: row.retention_manifest_ref,
    workerLeaseId: row.worker_lease_id,
    requestFingerprint: row.request_fingerprint,
    executedIdentity:
      row.executed_identity_json !== null
        ? (JSON.parse(row.executed_identity_json) as Record<string, unknown>)
        : null,
    status: row.status as ProductionExecutionStatus,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

export function createProductionStore(
  connection: ProjectStoreConnection,
  casRoot: string,
  options: { readonly now?: () => number } = {},
): ProductionStore {
  const byteStore: CasByteStore = createCasByteStore(connection, casRoot);
  const nowIso = () => new Date((options.now ?? Date.now)()).toISOString();

  function putJsonCas(obj: Readonly<Record<string, unknown>>): string {
    const bytes = new TextEncoder().encode(canonicalJson(obj));
    return byteStore.putObject(bytes).contentHash;
  }

  function readRunRow(runId: string): RunRow | null {
    const row = connection.db
      .prepare("SELECT * FROM production_runs WHERE run_id = ?")
      .get(runId) as unknown as RunRow | undefined;
    return row ?? null;
  }

  function readAttemptRow(attemptId: string): AttemptRow | null {
    const row = connection.db
      .prepare("SELECT * FROM production_attempts WHERE attempt_id = ?")
      .get(attemptId) as unknown as AttemptRow | undefined;
    return row ?? null;
  }

  function latestAttemptRow(runId: string): AttemptRow | null {
    const row = connection.db
      .prepare(
        "SELECT * FROM production_attempts WHERE run_id = ? ORDER BY attempt_number DESC LIMIT 1",
      )
      .get(runId) as unknown as AttemptRow | undefined;
    return row ?? null;
  }

  function requireRun(runId: string): RunRow {
    const run = readRunRow(runId);
    if (run === null) {
      throw new ProductionStoreError("RUN_NOT_FOUND", `Production run ${runId} does not exist.`);
    }
    return run;
  }

  /**
   * Attempt/lease fencing (RA-15): only the run's currently active attempt may
   * advance a stage. A worker whose attempt was superseded by a retry — or that
   * presents a different lease — is rejected instead of overwriting the newer
   * attempt's facts.
   */
  function assertActiveAttempt(
    run: RunRow,
    attemptId: string,
    workerLeaseId?: string | null,
  ): AttemptRow {
    const attempt = readAttemptRow(attemptId);
    if (attempt === null || attempt.run_id !== run.run_id) {
      throw new ProductionStoreError(
        "ATTEMPT_NOT_FOUND",
        `Production attempt ${attemptId} does not belong to run ${run.run_id}.`,
      );
    }
    if (run.active_attempt_id !== attemptId) {
      throw new ProductionStoreError(
        "STALE_ATTEMPT",
        `Production attempt ${attemptId} is not the active attempt of run ${run.run_id} ` +
          `(active: ${run.active_attempt_id ?? "none"}).`,
      );
    }
    if (
      workerLeaseId !== undefined &&
      workerLeaseId !== null &&
      (run.worker_lease_id !== workerLeaseId || attempt.worker_lease_id !== workerLeaseId)
    ) {
      throw new ProductionStoreError(
        "STALE_ATTEMPT",
        `Worker lease ${workerLeaseId} does not own active attempt ${attemptId}.`,
      );
    }
    return attempt;
  }

  function insertRetentionRefs(
    runId: string,
    projectId: string,
    entries: readonly ProductionRetentionEntry[],
    ts: string,
  ): void {
    const stmt = connection.db.prepare(
      "INSERT OR IGNORE INTO production_retention_refs " +
        "(run_id, project_id, object_ref, role, retention_class, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const entry of entries) {
      stmt.run(runId, projectId, entry.objectRef, entry.role, entry.retentionClass, ts);
    }
  }

  function verifyRequiredObjectsReadable(entries: readonly ProductionRetentionEntry[]): void {
    for (const entry of entries) {
      if (entry.retentionClass !== "required_original") continue;
      if (!isCasHash(entry.objectRef)) {
        throw new ProductionStoreError(
          "MISSING_REQUIRED_OBJECT",
          `Invalid CAS object ref ${JSON.stringify(entry.objectRef)} for role ${entry.role}.`,
        );
      }
      try {
        // readObject re-hashes every byte, so a tampered/missing object fails here.
        byteStore.readObject(entry.objectRef);
      } catch (error) {
        throw new ProductionStoreError(
          "MISSING_REQUIRED_OBJECT",
          `Required production object ${entry.objectRef} (${entry.role}) is missing or unreadable in CAS: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  function beginRun(input: BeginProductionRunInput): BeginProductionRunResult {
    if (!input.projectId || !input.callerScope) {
      throw new ProductionStoreError("INVALID_INPUT", "projectId and callerScope are required.");
    }
    const fingerprint = fingerprintRequest(input.requestPayload);
    const token =
      typeof input.requestToken === "string" && input.requestToken.length > 0
        ? input.requestToken
        : null;

    // RA-15: the existing run is looked up by (projectId, requestToken) BEFORE
    // the current project head is interpreted. A replayed request returns the
    // original run even when the head has since moved.
    if (token !== null) {
      const existing = connection.db
        .prepare(
          "SELECT * FROM production_runs WHERE project_id = ? AND request_token = ? ORDER BY created_at ASC LIMIT 1",
        )
        .get(input.projectId, token) as unknown as RunRow | undefined;
      if (existing !== undefined) {
        if (
          existing.request_fingerprint !== fingerprint ||
          existing.operation !== input.operation ||
          existing.caller_scope !== input.callerScope
        ) {
          throw new ProductionStoreError(
            "IDEMPOTENCY_CONFLICT",
            `requestToken ${JSON.stringify(token)} was already used for a different request payload, operation or scope.`,
          );
        }
        const attempt =
          existing.active_attempt_id !== null
            ? readAttemptRow(existing.active_attempt_id)
            : latestAttemptRow(existing.run_id);
        if (attempt === null) {
          throw new ProductionStoreError(
            "RUN_NOT_FOUND",
            `Idempotent run ${existing.run_id} has no attempt record.`,
          );
        }
        return { run: mapRun(existing), attempt: mapAttempt(attempt), idempotentHit: true };
      }
    }

    const ts = nowIso();
    const runId = `run_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const attemptId = `att_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const workerLeaseId =
      typeof input.workerLeaseId === "string" && input.workerLeaseId.length > 0
        ? input.workerLeaseId
        : newWorkerLeaseId();
    const requestedSnapshotRef = putJsonCas({
      kind: "production.requested-snapshot",
      projectId: input.projectId,
      operation: input.operation,
      baseRevisionId: input.baseRevisionId ?? null,
      request: input.requestPayload,
    });

    connection.db.exec("BEGIN");
    try {
      connection.db
        .prepare(
          "INSERT INTO production_runs " +
            "(run_id, project_id, operation, caller_scope, request_token, request_fingerprint, base_revision_id, " +
            "execution_status, archive_status, reuse_status, requested_snapshot_ref, active_attempt_id, worker_lease_id, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, 'preparing', 'pending', 'none', ?, ?, ?, ?, ?)",
        )
        .run(
          runId,
          input.projectId,
          input.operation,
          input.callerScope,
          token,
          fingerprint,
          input.baseRevisionId ?? null,
          requestedSnapshotRef,
          attemptId,
          workerLeaseId,
          ts,
          ts,
        );
      connection.db
        .prepare(
          "INSERT INTO production_attempts " +
            "(attempt_id, run_id, attempt_number, stage, status, requested_ref, request_fingerprint, worker_lease_id, created_at, updated_at) " +
            "VALUES (?, ?, 1, 'requested', 'preparing', ?, ?, ?, ?, ?)",
        )
        .run(attemptId, runId, requestedSnapshotRef, fingerprint, workerLeaseId, ts, ts);
      connection.db
        .prepare(
          "INSERT INTO production_events (run_id, attempt_id, event_kind, detail_json, created_at) " +
            "VALUES (?, ?, 'run.begun', ?, ?)",
        )
        .run(
          runId,
          attemptId,
          canonicalJson({
            requestedSnapshotRef,
            baseRevisionId: input.baseRevisionId ?? null,
            operation: input.operation,
          }),
          ts,
        );
      insertRetentionRefs(
        runId,
        input.projectId,
        [
          {
            objectRef: requestedSnapshotRef,
            role: "snapshot",
            retentionClass: "required_original",
          },
        ],
        ts,
      );
      connection.db.exec("COMMIT");
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }

    return {
      run: mapRun(readRunRow(runId)!),
      attempt: mapAttempt(latestAttemptRow(runId)!),
      idempotentHit: false,
    };
  }

  function startRetryAttempt(
    runId: string,
    workerLeaseId?: string | null,
  ): ProductionAttemptRecord {
    const run = requireRun(runId);
    const prev = latestAttemptRow(runId);
    const nextNum = (prev?.attempt_number ?? 0) + 1;
    const attemptId = `att_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const lease =
      typeof workerLeaseId === "string" && workerLeaseId.length > 0
        ? workerLeaseId
        : newWorkerLeaseId();
    const ts = nowIso();
    connection.db.exec("BEGIN");
    try {
      // Historical attempt rows are never updated here: a retry appends a new
      // attempt with its own requested ref and lease.
      connection.db
        .prepare(
          "INSERT INTO production_attempts " +
            "(attempt_id, run_id, attempt_number, stage, status, requested_ref, request_fingerprint, worker_lease_id, created_at, updated_at) " +
            "VALUES (?, ?, ?, 'requested', 'preparing', ?, ?, ?, ?, ?)",
        )
        .run(
          attemptId,
          runId,
          nextNum,
          run.requested_snapshot_ref,
          run.request_fingerprint,
          lease,
          ts,
          ts,
        );
      connection.db
        .prepare(
          "UPDATE production_runs SET execution_status = 'preparing', archive_status = 'pending', " +
            "active_attempt_id = ?, worker_lease_id = ?, updated_at = ? WHERE run_id = ?",
        )
        .run(attemptId, lease, ts, runId);
      connection.db
        .prepare(
          "INSERT INTO production_events (run_id, attempt_id, event_kind, detail_json, created_at) " +
            "VALUES (?, ?, 'attempt.started', ?, ?)",
        )
        .run(runId, attemptId, canonicalJson({ attemptNumber: nextNum, workerLeaseId: lease }), ts);
      connection.db.exec("COMMIT");
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
    return mapAttempt(readAttemptRow(attemptId)!);
  }

  /**
   * Historical facts are immutable once archived: only `startRetryAttempt` (which
   * resets the archive axis and installs a new active attempt) may reopen a run.
   */
  function assertNotArchived(run: RunRow): void {
    if (run.archive_status === "durable") {
      throw new ProductionStoreError(
        "INVALID_INPUT",
        `Production run ${run.run_id} is already durably archived; ` +
          "start a new attempt before recording further stages.",
      );
    }
  }

  function recordResolvedStage(input: RecordResolvedStageInput): ProductionRunRecord {
    const run = requireRun(input.runId);
    assertNotArchived(run);
    assertActiveAttempt(run, input.attemptId, input.workerLeaseId);
    const deps = input.requiredDependencies ?? [];
    // Resolution happens BEFORE any external generation/render: fail closed if a
    // declared dependency has no real bytes, instead of starting execution.
    verifyRequiredObjectsReadable(deps);

    const resolvedSnapshotRef = putJsonCas({
      kind: "production.resolved-snapshot",
      runId: input.runId,
      attemptId: input.attemptId,
      resolved: input.resolvedSnapshot,
    });
    const ts = nowIso();

    connection.db.exec("BEGIN");
    try {
      connection.db
        .prepare(
          "UPDATE production_runs SET execution_status = 'running', resolved_snapshot_ref = ?, updated_at = ? WHERE run_id = ?",
        )
        .run(resolvedSnapshotRef, ts, input.runId);
      connection.db
        .prepare(
          "UPDATE production_attempts SET stage = 'resolved', status = 'running', resolved_snapshot_ref = ?, " +
            "resolved_ref = ?, updated_at = ? WHERE attempt_id = ?",
        )
        .run(resolvedSnapshotRef, resolvedSnapshotRef, ts, input.attemptId);
      insertRetentionRefs(
        input.runId,
        run.project_id,
        [
          {
            objectRef: resolvedSnapshotRef,
            role: "snapshot",
            retentionClass: "required_original",
          },
          ...deps,
        ],
        ts,
      );
      connection.db
        .prepare(
          "INSERT INTO production_events (run_id, attempt_id, event_kind, detail_json, created_at) " +
            "VALUES (?, ?, 'stage.resolved', ?, ?)",
        )
        .run(
          input.runId,
          input.attemptId,
          canonicalJson({ resolvedSnapshotRef, dependencyCount: deps.length }),
          ts,
        );
      connection.db.exec("COMMIT");
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
    return mapRun(readRunRow(input.runId)!);
  }

  function recordExecutedStage(input: RecordExecutedStageInput): ProductionRunRecord {
    const run = requireRun(input.runId);
    assertNotArchived(run);
    const attempt = assertActiveAttempt(run, input.attemptId, input.workerLeaseId);
    const consumedResolvedRef =
      input.consumedResolvedRef ?? attempt.resolved_ref ?? run.resolved_snapshot_ref;
    if (consumedResolvedRef === null) {
      throw new ProductionStoreError(
        "INVALID_INPUT",
        `Attempt ${input.attemptId} cannot record an executed stage before a resolved plan exists.`,
      );
    }
    const executedRef = putJsonCas({
      kind: "production.executed-stage",
      runId: input.runId,
      attemptId: input.attemptId,
      consumedResolvedRef,
      workerLeaseId: attempt.worker_lease_id,
      executedIdentity: input.executedIdentity,
    });
    const ts = nowIso();
    connection.db.exec("BEGIN");
    try {
      connection.db
        .prepare("UPDATE production_runs SET executed_ref = ?, updated_at = ? WHERE run_id = ?")
        .run(executedRef, ts, input.runId);
      connection.db
        .prepare(
          "UPDATE production_attempts SET stage = 'executed', executed_ref = ?, executed_identity_json = ?, updated_at = ? WHERE attempt_id = ?",
        )
        .run(executedRef, canonicalJson(input.executedIdentity), ts, input.attemptId);
      insertRetentionRefs(
        input.runId,
        run.project_id,
        [
          {
            objectRef: executedRef,
            role: "snapshot",
            retentionClass: "required_original",
          },
        ],
        ts,
      );
      connection.db
        .prepare(
          "INSERT INTO production_events (run_id, attempt_id, event_kind, detail_json, created_at) " +
            "VALUES (?, ?, 'stage.executed', ?, ?)",
        )
        .run(input.runId, input.attemptId, canonicalJson({ executedRef, consumedResolvedRef }), ts);
      connection.db.exec("COMMIT");
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
    return mapRun(readRunRow(input.runId)!);
  }

  function recordResultStage(input: RecordResultStageInput): ProductionRunRecord {
    const run = requireRun(input.runId);
    assertNotArchived(run);
    assertActiveAttempt(run, input.attemptId, input.workerLeaseId);
    const extraRetention = input.retentionEntries ?? [];
    const ts = nowIso();
    const resultManifestRef =
      input.resultManifest !== undefined
        ? putJsonCas({
            kind: "production.result-manifest",
            runId: input.runId,
            attemptId: input.attemptId,
            result: input.resultManifest,
          })
        : null;

    // Unidirectional DAG (AC-08): receipt references runId + inputs + result,
    // NEVER archiveManifestRef.
    const receiptRef = putJsonCas({
      kind: "production.run-receipt",
      runId: input.runId,
      attemptId: input.attemptId,
      projectId: run.project_id,
      operation: run.operation,
      executionStatus: input.executionStatus,
      requestedSnapshotRef: run.requested_snapshot_ref,
      resolvedSnapshotRef: run.resolved_snapshot_ref,
      executedRef: run.executed_ref,
      resultManifestRef,
      executedIdentity: input.executedIdentity ?? null,
      failureReason: input.failureReason ?? null,
      receipt: input.receipt ?? null,
      recordedAt: ts,
    });

    const resultRef = putJsonCas({
      kind: "production.result-stage",
      runId: input.runId,
      attemptId: input.attemptId,
      executionStatus: input.executionStatus,
      resultManifestRef,
      receiptRef,
      failureReason: input.failureReason ?? null,
      retentionEntries: extraRetention,
    });

    // The result stage records the declared retention closure. It is written
    // before the archive verifies bytes, so a missing required object is never
    // quietly removed from the expected set (RA-16). The archive later writes
    // the verified final manifest over this declared one.
    const declared = new Map<string, ProductionRetentionEntry>();
    const declare = (entry: ProductionRetentionEntry) => {
      if (!declared.has(entry.objectRef)) declared.set(entry.objectRef, entry);
    };
    for (const entry of listRunRetentionRefs(input.runId)) declare(entry);
    for (const entry of extraRetention) declare(entry);
    if (resultManifestRef !== null) {
      declare({
        objectRef: resultManifestRef,
        role: "snapshot",
        retentionClass: "required_original",
      });
    }
    declare({ objectRef: receiptRef, role: "receipt", retentionClass: "required_original" });
    declare({ objectRef: resultRef, role: "snapshot", retentionClass: "required_original" });
    const resultRetentionManifestRef = putJsonCas({
      kind: "production.result-retention-manifest",
      runId: input.runId,
      attemptId: input.attemptId,
      executionStatus: input.executionStatus,
      declaredClosure: [...declared.values()].sort((a, b) =>
        a.objectRef.localeCompare(b.objectRef),
      ),
      archivedAt: ts,
    });
    declare({
      objectRef: resultRetentionManifestRef,
      role: "snapshot",
      retentionClass: "required_original",
    });

    connection.db.exec("BEGIN");
    try {
      connection.db
        .prepare(
          "UPDATE production_runs SET execution_status = ?, result_manifest_ref = ?, receipt_ref = ?, " +
            "retention_manifest_ref = ?, failure_reason = ?, archive_status = 'pending', updated_at = ? WHERE run_id = ?",
        )
        .run(
          input.executionStatus,
          resultManifestRef,
          receiptRef,
          resultRetentionManifestRef,
          input.failureReason ?? null,
          ts,
          input.runId,
        );
      connection.db
        .prepare(
          "UPDATE production_attempts SET stage = 'result', status = ?, result_ref = ?, " +
            "result_manifest_ref = ?, retention_manifest_ref = ?, error_message = ?, updated_at = ? WHERE attempt_id = ?",
        )
        .run(
          input.executionStatus,
          resultRef,
          resultManifestRef,
          resultRetentionManifestRef,
          input.failureReason ?? null,
          ts,
          input.attemptId,
        );
      insertRetentionRefs(input.runId, run.project_id, [...declared.values()], ts);
      connection.db
        .prepare(
          "INSERT INTO production_events (run_id, attempt_id, event_kind, detail_json, created_at) " +
            "VALUES (?, ?, 'stage.result', ?, ?)",
        )
        .run(
          input.runId,
          input.attemptId,
          canonicalJson({ resultRef, resultManifestRef, executionStatus: input.executionStatus }),
          ts,
        );
      connection.db.exec("COMMIT");
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
    return mapRun(readRunRow(input.runId)!);
  }

  function markArchivePendingRecovery(runId: string, attemptId: string | null, reason: string) {
    const ts = nowIso();
    connection.db.exec("BEGIN");
    try {
      connection.db
        .prepare(
          "UPDATE production_runs SET archive_status = 'pending-recovery', updated_at = ? WHERE run_id = ?",
        )
        .run(ts, runId);
      if (attemptId !== null) {
        connection.db
          .prepare(
            "UPDATE production_attempts SET stage = 'result', updated_at = ? WHERE attempt_id = ? AND stage <> 'archived'",
          )
          .run(ts, attemptId);
      }
      connection.db
        .prepare(
          "INSERT INTO production_events (run_id, attempt_id, event_kind, detail_json, created_at) " +
            "VALUES (?, ?, 'archive.pending-recovery', ?, ?)",
        )
        .run(runId, attemptId, canonicalJson({ reason }), ts);
      connection.db.exec("COMMIT");
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
  }

  /**
   * Complete the archive of a terminal run. Every required object of the full
   * closure is re-read from CAS (re-hashing its bytes) BEFORE `durable` is
   * committed. An archive fault NEVER changes the execution axis: the run is
   * moved to `pending-recovery` and the error is re-thrown so the caller can
   * report it without presenting a failed render.
   */
  function archiveRun(input: ArchiveProductionRunInput): ProductionRunRecord {
    const run = requireRun(input.runId);
    if (run.archive_status === "durable") {
      return mapRun(run);
    }
    const attemptId = input.attemptId ?? run.active_attempt_id ?? undefined;
    const attempt =
      input.attemptId !== undefined
        ? assertActiveAttempt(run, input.attemptId, input.workerLeaseId)
        : attemptId !== undefined
          ? readAttemptRow(attemptId)
          : null;

    try {
      // The required closure is DECLARED from run/attempt facts; it is never
      // reduced by "whatever happens to exist on disk" (RA-16).
      const declared = new Map<string, ProductionRetentionEntry>();
      const declare = (objectRef: string | null, role: RetentionRole) => {
        if (objectRef === null || declared.has(objectRef)) return;
        declared.set(objectRef, { objectRef, role, retentionClass: "required_original" });
      };
      for (const entry of listRunRetentionRefs(input.runId)) {
        if (entry.retentionClass === "required_original" && !declared.has(entry.objectRef)) {
          declared.set(entry.objectRef, entry);
        }
      }
      declare(run.requested_snapshot_ref, "snapshot");
      declare(run.resolved_snapshot_ref, "snapshot");
      declare(run.executed_ref, "snapshot");
      declare(run.result_manifest_ref, "snapshot");
      declare(run.receipt_ref, "receipt");
      if (attempt !== null) {
        declare(attempt.requested_ref, "snapshot");
        declare(attempt.resolved_ref, "snapshot");
        declare(attempt.executed_ref, "snapshot");
        declare(attempt.result_ref, "snapshot");
        declare(attempt.result_manifest_ref, "snapshot");
      }
      const closure = [...declared.values()];
      verifyRequiredObjectsReadable(closure);

      const closureEntries = [...closure].sort((a, b) => a.objectRef.localeCompare(b.objectRef));
      const retentionManifestRef = putJsonCas({
        kind: "production.retention-manifest",
        runId: input.runId,
        attemptId: attemptId ?? null,
        closure: closureEntries,
        archivedAt: nowIso(),
      });
      const archiveManifestRef = putJsonCas({
        kind: "production.archive-manifest",
        runId: input.runId,
        attemptId: attemptId ?? null,
        receiptRef: run.receipt_ref,
        requestedSnapshotRef: run.requested_snapshot_ref,
        resolvedSnapshotRef: run.resolved_snapshot_ref,
        executedRef: run.executed_ref,
        resultManifestRef: run.result_manifest_ref,
        retentionManifestRef,
        closure: closureEntries,
      });
      const ts = nowIso();
      const finalRetention: ProductionRetentionEntry[] = [
        {
          objectRef: retentionManifestRef,
          role: "snapshot",
          retentionClass: "required_original",
        },
        {
          objectRef: archiveManifestRef,
          role: "snapshot",
          retentionClass: "required_original",
        },
      ];

      connection.db.exec("BEGIN");
      try {
        connection.db
          .prepare(
            "UPDATE production_runs SET archive_status = 'durable', archive_manifest_ref = ?, " +
              "retention_manifest_ref = ?, updated_at = ? WHERE run_id = ?",
          )
          .run(archiveManifestRef, retentionManifestRef, ts, input.runId);
        if (attemptId !== undefined) {
          connection.db
            .prepare(
              "UPDATE production_attempts SET stage = 'archived', retention_manifest_ref = ?, updated_at = ? WHERE attempt_id = ?",
            )
            .run(retentionManifestRef, ts, attemptId);
        }
        insertRetentionRefs(input.runId, run.project_id, finalRetention, ts);
        // A15/RA-18: the extraction outbox row is committed in the SAME
        // transaction as `archive_status = durable`. A succeeded run becomes a
        // `pending` extraction task; every other terminal status becomes
        // `diagnostic-only` and is never auto-published as a visual asset.
        if (attemptId !== undefined) {
          enqueueExtractionTask(connection, {
            runId: input.runId,
            attemptId,
            projectId: run.project_id,
            executionStatus: run.execution_status,
            now: ts,
          });
        }
        connection.db
          .prepare(
            "INSERT INTO production_events (run_id, attempt_id, event_kind, detail_json, created_at) " +
              "VALUES (?, ?, 'run.archived', ?, ?)",
          )
          .run(
            input.runId,
            attemptId ?? null,
            canonicalJson({
              archiveManifestRef,
              retentionManifestRef,
              executionStatus: run.execution_status,
              archiveStatus: "durable",
            }),
            ts,
          );
        connection.db.exec("COMMIT");
      } catch (error) {
        connection.db.exec("ROLLBACK");
        throw error;
      }
    } catch (error) {
      // Preserve the execution fact; only the archive axis moves.
      try {
        markArchivePendingRecovery(
          input.runId,
          attemptId ?? null,
          error instanceof Error ? error.message : String(error),
        );
      } catch {
        // The original failure is the actionable one.
      }
      throw error;
    }
    return mapRun(readRunRow(input.runId)!);
  }

  function recordResultStageAndArchive(input: CompleteProductionRunInput): ProductionRunRecord {
    const run = requireRun(input.runId);
    assertActiveAttempt(run, input.attemptId, input.workerLeaseId);
    if (
      input.executedIdentity !== undefined &&
      (run.resolved_snapshot_ref !== null || run.execution_status === "running")
    ) {
      recordExecutedStage({
        runId: input.runId,
        attemptId: input.attemptId,
        executedIdentity: input.executedIdentity,
        ...(input.workerLeaseId !== undefined ? { workerLeaseId: input.workerLeaseId } : {}),
      });
    }
    recordResultStage({
      runId: input.runId,
      attemptId: input.attemptId,
      executionStatus: input.executionStatus,
      ...(input.executedIdentity !== undefined ? { executedIdentity: input.executedIdentity } : {}),
      ...(input.resultManifest !== undefined ? { resultManifest: input.resultManifest } : {}),
      ...(input.receipt !== undefined ? { receipt: input.receipt } : {}),
      ...(input.retentionEntries !== undefined ? { retentionEntries: input.retentionEntries } : {}),
      ...(input.failureReason !== undefined ? { failureReason: input.failureReason } : {}),
      ...(input.workerLeaseId !== undefined ? { workerLeaseId: input.workerLeaseId } : {}),
    });
    try {
      return archiveRun({
        runId: input.runId,
        attemptId: input.attemptId,
        ...(input.workerLeaseId !== undefined ? { workerLeaseId: input.workerLeaseId } : {}),
      });
    } catch {
      // `archiveRun` already moved the archive axis to `pending-recovery`; the
      // execution status stays exactly as recorded. Return the live fact so a
      // caller can distinguish "rendered + pending recovery" from "render failed".
      return mapRun(readRunRow(input.runId)!);
    }
  }

  function completeRun(input: CompleteProductionRunInput): ProductionRunRecord {
    return recordResultStageAndArchive(input);
  }

  function recoverPendingArchive(runId: string): ProductionRunRecord {
    const run = requireRun(runId);
    if (run.archive_status === "durable") return mapRun(run);
    if (
      run.execution_status !== "succeeded" &&
      run.execution_status !== "failed" &&
      run.execution_status !== "cancelled" &&
      run.execution_status !== "interrupted"
    ) {
      throw new ProductionStoreError(
        "INVALID_INPUT",
        `Run ${runId} is not terminal (execution_status=${run.execution_status}); ` +
          "there is no result to archive. Recover the attempt instead of archiving it.",
      );
    }
    if (run.receipt_ref === null) {
      throw new ProductionStoreError(
        "INVALID_INPUT",
        `Run ${runId} has no result receipt yet; the result stage must be recorded before recovery.`,
      );
    }
    // Re-archives from persisted stage refs only; execution is NEVER re-run.
    return archiveRun({ runId });
  }

  function updateReuseStatus(input: {
    readonly runId: string;
    readonly reuseStatus: ProductionReuseStatus;
    readonly detail?: Readonly<Record<string, unknown>>;
  }): ProductionRunRecord {
    requireRun(input.runId);
    const ts = nowIso();
    connection.db.exec("BEGIN");
    try {
      connection.db
        .prepare("UPDATE production_runs SET reuse_status = ?, updated_at = ? WHERE run_id = ?")
        .run(input.reuseStatus, ts, input.runId);
      connection.db
        .prepare(
          "INSERT INTO production_events (run_id, attempt_id, event_kind, detail_json, created_at) " +
            "VALUES (?, NULL, 'reuse.updated', ?, ?)",
        )
        .run(
          input.runId,
          canonicalJson({ reuseStatus: input.reuseStatus, detail: input.detail ?? null }),
          ts,
        );
      connection.db.exec("COMMIT");
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
    return mapRun(readRunRow(input.runId)!);
  }

  function getRunById(runId: string): ProductionRunRecord | null {
    const row = readRunRow(runId);
    return row === null ? null : mapRun(row);
  }

  function getAttemptById(attemptId: string): ProductionAttemptRecord | null {
    const row = readAttemptRow(attemptId);
    return row === null ? null : mapAttempt(row);
  }

  function listRunAttempts(runId: string): readonly ProductionAttemptRecord[] {
    const rows = connection.db
      .prepare("SELECT * FROM production_attempts WHERE run_id = ? ORDER BY attempt_number ASC")
      .all(runId) as unknown as AttemptRow[];
    return Object.freeze(rows.map(mapAttempt));
  }

  function getRunReceipt(runId: string): Readonly<Record<string, unknown>> | null {
    const row = readRunRow(runId);
    if (row === null || row.receipt_ref === null) return null;
    const bytes = byteStore.readObject(row.receipt_ref);
    return JSON.parse(new TextDecoder("utf-8").decode(bytes)) as Record<string, unknown>;
  }

  function listProjectRuns(projectId: string, limit = 50): readonly ProductionRunRecord[] {
    const rows = connection.db
      .prepare(
        "SELECT * FROM production_runs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?",
      )
      .all(projectId, limit) as unknown as RunRow[];
    return Object.freeze(rows.map(mapRun));
  }

  function listRunRetentionRefs(runId: string): readonly ProductionRetentionEntry[] {
    const rows = connection.db
      .prepare(
        "SELECT object_ref, role, retention_class FROM production_retention_refs WHERE run_id = ? ORDER BY id",
      )
      .all(runId) as unknown as {
      readonly object_ref: string;
      readonly role: string;
      readonly retention_class: string;
    }[];
    return Object.freeze(
      rows.map((r) => ({
        objectRef: r.object_ref,
        role: r.role as RetentionRole,
        retentionClass: r.retention_class as RetentionClass,
      })),
    );
  }

  function recoverInterruptedRuns(): readonly string[] {
    const rows = connection.db
      .prepare(
        "SELECT run_id FROM production_runs WHERE execution_status IN ('preparing', 'running')",
      )
      .all() as unknown as { readonly run_id: string }[];
    if (rows.length === 0) return Object.freeze([]);
    const ts = nowIso();
    connection.db.exec("BEGIN");
    try {
      for (const { run_id } of rows) {
        connection.db
          .prepare(
            "UPDATE production_runs SET execution_status = 'interrupted', failure_reason = 'interrupted-by-process-restart', updated_at = ? WHERE run_id = ?",
          )
          .run(ts, run_id);
        connection.db
          .prepare(
            "INSERT INTO production_events (run_id, attempt_id, event_kind, detail_json, created_at) " +
              "VALUES (?, NULL, 'run.recovered_interrupted', '{}', ?)",
          )
          .run(run_id, ts);
      }
      connection.db.exec("COMMIT");
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
    return Object.freeze(rows.map((r) => r.run_id));
  }

  return {
    beginRun,
    startRetryAttempt,
    recordResolvedStage,
    recordExecutedStage,
    recordResultStage,
    archiveRun,
    completeRun,
    recoverPendingArchive,
    updateReuseStatus,
    getRunById,
    getAttemptById,
    listRunAttempts,
    getRunReceipt,
    listProjectRuns,
    listRunRetentionRefs,
    recoverInterruptedRuns,
  };
}
