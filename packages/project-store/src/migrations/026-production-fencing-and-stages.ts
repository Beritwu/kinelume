import type { Migration } from "./types.js";

/**
 * Migration 026 (S5, VM-REQ-RUNTIME-ASSET-SEPARATION-001 A13/A14) — four-stage
 * frozen production plans, per-attempt stage refs, active-attempt/worker-lease
 * fencing and standalone media-generation association.
 *
 * What becomes durable here:
 *
 *   1. `production_attempts` owns the four immutable stage refs of THIS attempt
 *      (`requested_ref`, `resolved_ref`, `executed_ref`, `result_ref`,
 *      `retention_manifest_ref`) plus its `worker_lease_id` and
 *      `request_fingerprint`. A retry inserts a NEW attempt row and never
 *      rewrites a historical attempt's stage refs (RA-15).
 *
 *   2. `production_runs` records which attempt is currently active
 *      (`active_attempt_id`), the lease that attempt owns (`worker_lease_id`),
 *      the executed stage ref of the active attempt (`executed_ref`) and the
 *      full-closure retention manifest (`retention_manifest_ref`). The
 *      `requested_snapshot_ref` / `resolved_snapshot_ref` /
 *      `result_manifest_ref` columns from 022 stay the run-level mirrors of the
 *      active attempt.
 *
 *   3. `generation_jobs` gains optional `production_run_id` / `attempt_id` so a
 *      standalone media generation is linked to the `media_generation`
 *      production run that was created before the external submission (RA-13).
 *
 * No CHECK constraint is added for `operation` or `archive_status`: the closed
 * sets are validated by the TypeScript store contract, so future recovery
 * states do not require rebuilding these tables. `archive_status` now also
 * admits `pending-recovery` / `recoverable` (execution succeeded, archive is
 * still being completed) without ever rewriting the execution fact (RA-17).
 *
 * Append-only: migrations 001..025 are frozen and are never edited.
 */
export const migration026ProductionFencingAndStages: Migration = {
  version: 26,
  name: "026-production-fencing-and-stages",
  sql: `
    ALTER TABLE production_runs ADD COLUMN executed_ref TEXT;
    ALTER TABLE production_runs ADD COLUMN retention_manifest_ref TEXT;
    ALTER TABLE production_runs ADD COLUMN active_attempt_id TEXT;
    ALTER TABLE production_runs ADD COLUMN worker_lease_id TEXT;

    ALTER TABLE production_attempts ADD COLUMN requested_ref TEXT;
    ALTER TABLE production_attempts ADD COLUMN resolved_ref TEXT;
    ALTER TABLE production_attempts ADD COLUMN executed_ref TEXT;
    ALTER TABLE production_attempts ADD COLUMN result_ref TEXT;
    ALTER TABLE production_attempts ADD COLUMN retention_manifest_ref TEXT;
    ALTER TABLE production_attempts ADD COLUMN worker_lease_id TEXT;
    ALTER TABLE production_attempts ADD COLUMN request_fingerprint TEXT;

    ALTER TABLE generation_jobs ADD COLUMN production_run_id TEXT;
    ALTER TABLE generation_jobs ADD COLUMN attempt_id TEXT;

    CREATE INDEX idx_production_runs_project_token
      ON production_runs (project_id, request_token);

    CREATE INDEX idx_generation_jobs_production_run
      ON generation_jobs (production_run_id);
  `,
};
