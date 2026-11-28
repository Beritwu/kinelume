// S6 (VM-REQ-RUNTIME-ASSET-SEPARATION-001 A15) — the persistent extraction
// outbox store (migration 027).
//
// The outbox is written by `createProductionStore(...).archiveRun` inside the
// SAME transaction that commits `archive_status = durable`. This module only owns
// the row shape and idempotent enqueue/update primitives; the actual extraction
// worker lives in `@motion/core` (`library/extraction`).
//
// Task identity is stable and fixed BEFORE any candidate exists:
//   task_id = sha256(run_id \0 attempt_id \0 extractor_build \0 policy_version)
// The UNIQUE constraint makes enqueueing the same durable archive twice a no-op.

import { createHash } from "node:crypto";

import type { ProjectStoreConnection } from "../connection.js";

/** The extractor implementation identity recorded on every task. */
export const EXTRACTION_EXTRACTOR_BUILD = "library-extractor@1";

/** The extraction policy identity recorded on every task. */
export const EXTRACTION_POLICY_VERSION = "auto-candidate-v1";

export const EXTRACTION_TASK_STATUSES = [
  "pending",
  "extracting",
  "verifying",
  "published",
  "no-change",
  "diagnostic-only",
  "failed",
] as const;

export type ExtractionTaskStatus = (typeof EXTRACTION_TASK_STATUSES)[number];

/** Statuses a worker may still resume; terminal statuses are never reprocessed. */
export const EXTRACTION_RESUMABLE_STATUSES: readonly ExtractionTaskStatus[] = Object.freeze([
  "pending",
  "extracting",
  "verifying",
]);

export interface ExtractionTaskIdentity {
  readonly runId: string;
  readonly attemptId: string;
  readonly extractorBuild?: string;
  readonly policyVersion?: string;
}

/** Deterministic, candidate-independent task identity. */
export function computeExtractionTaskId(identity: ExtractionTaskIdentity): string {
  const extractorBuild = identity.extractorBuild ?? EXTRACTION_EXTRACTOR_BUILD;
  const policyVersion = identity.policyVersion ?? EXTRACTION_POLICY_VERSION;
  const canonical = `${identity.runId}\u0000${identity.attemptId}\u0000${extractorBuild}\u0000${policyVersion}`;
  return `xtr_${createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 32)}`;
}

export interface ExtractionOutboxTask {
  readonly taskId: string;
  readonly runId: string;
  readonly attemptId: string;
  readonly projectId: string;
  readonly extractorBuild: string;
  readonly policyVersion: string;
  readonly status: ExtractionTaskStatus;
  readonly checkpointJson: string | null;
  readonly candidatePinJson: string | null;
  readonly candidateDigest: string | null;
  readonly proofRef: string | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface EnqueueExtractionTaskInput {
  readonly runId: string;
  readonly attemptId: string;
  readonly projectId: string;
  /**
   * The archived run's terminal execution status. `succeeded` enqueues
   * `pending`; every other status enqueues `diagnostic-only` so a failed run is
   * never auto-published as a recommended visual asset.
   */
  readonly executionStatus: string;
  readonly extractorBuild?: string;
  readonly policyVersion?: string;
  /** Override for deterministic tests. */
  readonly now?: string;
}

export interface UpdateExtractionTaskInput {
  readonly status?: ExtractionTaskStatus;
  readonly checkpointJson?: string | null;
  readonly candidatePinJson?: string | null;
  readonly candidateDigest?: string | null;
  readonly proofRef?: string | null;
  readonly error?: string | null;
}

export interface ListExtractionTasksOptions {
  readonly statuses?: readonly ExtractionTaskStatus[];
  readonly runId?: string;
}

export interface ExtractionOutboxStore {
  enqueue(input: EnqueueExtractionTaskInput): ExtractionOutboxTask;
  getTask(taskId: string): ExtractionOutboxTask | null;
  listTasks(options?: ListExtractionTasksOptions): readonly ExtractionOutboxTask[];
  updateTask(taskId: string, patch: UpdateExtractionTaskInput): ExtractionOutboxTask;
}

interface OutboxRow {
  readonly task_id: string;
  readonly run_id: string;
  readonly attempt_id: string;
  readonly project_id: string;
  readonly extractor_build: string;
  readonly policy_version: string;
  readonly status: string;
  readonly checkpoint_json: string | null;
  readonly candidate_pin_json: string | null;
  readonly candidate_digest: string | null;
  readonly proof_ref: string | null;
  readonly error: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

function mapRow(row: OutboxRow): ExtractionOutboxTask {
  return Object.freeze({
    taskId: row.task_id,
    runId: row.run_id,
    attemptId: row.attempt_id,
    projectId: row.project_id,
    extractorBuild: row.extractor_build,
    policyVersion: row.policy_version,
    status: row.status as ExtractionTaskStatus,
    checkpointJson: row.checkpoint_json,
    candidatePinJson: row.candidate_pin_json,
    candidateDigest: row.candidate_digest,
    proofRef: row.proof_ref,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function nowIso(now?: string): string {
  return now ?? new Date().toISOString();
}

/**
 * Idempotently enqueue one extraction task.
 *
 * Deliberately does NOT open a transaction: `archiveRun` calls it inside its own
 * durable-archive transaction. Standalone callers may wrap it themselves.
 */
export function enqueueExtractionTask(
  connection: ProjectStoreConnection,
  input: EnqueueExtractionTaskInput,
): ExtractionOutboxTask {
  const extractorBuild = input.extractorBuild ?? EXTRACTION_EXTRACTOR_BUILD;
  const policyVersion = input.policyVersion ?? EXTRACTION_POLICY_VERSION;
  const taskId = computeExtractionTaskId({
    runId: input.runId,
    attemptId: input.attemptId,
    extractorBuild,
    policyVersion,
  });
  const status: ExtractionTaskStatus =
    input.executionStatus === "succeeded" ? "pending" : "diagnostic-only";
  const ts = nowIso(input.now);
  connection.db
    .prepare(
      "INSERT OR IGNORE INTO library_extraction_outbox " +
        "(task_id, run_id, attempt_id, project_id, extractor_build, policy_version, status, " +
        "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      taskId,
      input.runId,
      input.attemptId,
      input.projectId,
      extractorBuild,
      policyVersion,
      status,
      ts,
      ts,
    );
  const row = connection.db
    .prepare("SELECT * FROM library_extraction_outbox WHERE task_id = ?")
    .get(taskId) as unknown as OutboxRow | undefined;
  if (row === undefined) {
    throw new Error(`library extraction outbox row ${taskId} disappeared after enqueue`);
  }
  return mapRow(row);
}

export function createExtractionOutboxStore(
  connection: ProjectStoreConnection,
  options: { readonly now?: () => number } = {},
): ExtractionOutboxStore {
  const ts = () => new Date((options.now ?? Date.now)()).toISOString();

  function getTask(taskId: string): ExtractionOutboxTask | null {
    const row = connection.db
      .prepare("SELECT * FROM library_extraction_outbox WHERE task_id = ?")
      .get(taskId) as unknown as OutboxRow | undefined;
    return row === undefined ? null : mapRow(row);
  }

  function enqueue(input: EnqueueExtractionTaskInput): ExtractionOutboxTask {
    // Explicit `now` wins; otherwise use the store clock so tests stay stable.
    return enqueueExtractionTask(connection, {
      ...input,
      now: input.now ?? ts(),
    });
  }

  function listTasks(
    listOptions: ListExtractionTasksOptions = {},
  ): readonly ExtractionOutboxTask[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (listOptions.runId !== undefined) {
      clauses.push("run_id = ?");
      params.push(listOptions.runId);
    }
    if (listOptions.statuses !== undefined && listOptions.statuses.length > 0) {
      clauses.push(`status IN (${listOptions.statuses.map(() => "?").join(", ")})`);
      params.push(...listOptions.statuses);
    }
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
    const rows = connection.db
      .prepare(
        `SELECT * FROM library_extraction_outbox${where} ORDER BY created_at ASC, task_id ASC`,
      )
      .all(...params) as unknown as OutboxRow[];
    return Object.freeze(rows.map(mapRow));
  }

  function updateTask(taskId: string, patch: UpdateExtractionTaskInput): ExtractionOutboxTask {
    const assignments: string[] = [];
    const params: (string | null)[] = [];
    const push = (column: string, value: string | null | undefined) => {
      if (value === undefined) return;
      assignments.push(`${column} = ?`);
      params.push(value);
    };
    push("status", patch.status);
    push("checkpoint_json", patch.checkpointJson);
    push("candidate_pin_json", patch.candidatePinJson);
    push("candidate_digest", patch.candidateDigest);
    push("proof_ref", patch.proofRef);
    push("error", patch.error);
    assignments.push("updated_at = ?");
    params.push(ts());
    params.push(taskId);
    connection.db
      .prepare(`UPDATE library_extraction_outbox SET ${assignments.join(", ")} WHERE task_id = ?`)
      .run(...params);
    const next = getTask(taskId);
    if (next === null) {
      throw new Error(`library extraction outbox row ${taskId} does not exist`);
    }
    return next;
  }

  return { enqueue, getTask, listTasks, updateTask };
}
