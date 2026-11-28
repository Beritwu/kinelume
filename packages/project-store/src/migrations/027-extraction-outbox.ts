import type { Migration } from "./types.js";

/**
 * Migration 027 (S6, VM-REQ-RUNTIME-ASSET-SEPARATION-001 A15) — the persistent
 * extraction outbox.
 *
 * A durable production archive is the ONLY trigger for automatic candidate
 * extraction. The outbox row is written in the SAME transaction that moves
 * `production_runs.archive_status` to `durable`, so a committed archive can
 * never be missing its extraction task and a failed archive can never leave a
 * phantom task behind (RA-17/RA-18).
 *
 * Task identity is stable and independent of the (not yet produced) candidate
 * digest: `(run_id, attempt_id, extractor_build, policy_version)` is unique, and
 * `task_id` is the deterministic hash of exactly those four facts. A retried
 * worker therefore resumes the SAME task; `candidate_digest` is an OUTPUT used
 * for de-duplication, never the task identity.
 *
 * `checkpoint_json` is the crash-safe resume point. Before any package is
 * published the worker persists the complete deterministic candidate payload,
 * the allocated immutable version and the digest. A worker that crashes after
 * writing the checkpoint/package but before acknowledging `published` resumes
 * from this checkpoint and completes with the EXACT same pin/version instead of
 * minting a second version (RA-17).
 *
 * `status` is the honest lifecycle of the task:
 *   pending         — durable archive observed, extraction not started
 *   extracting      — reading the frozen plan / building the candidate
 *   verifying       — checkpoint persisted, package/publish in flight
 *   published       — verified candidate installed and visible to `find_recipe`
 *   no-change       — the frozen content already equals an installed pin
 *   diagnostic-only — the run failed; kept for diagnosis, NEVER auto-published
 *   failed          — extraction failed before a checkpoint could be persisted
 *
 * Append-only: migrations 001..026 are frozen and are never edited.
 */
export const migration027ExtractionOutbox: Migration = {
  version: 27,
  name: "027-extraction-outbox",
  sql: `
    CREATE TABLE library_extraction_outbox (
      task_id TEXT NOT NULL PRIMARY KEY,
      run_id TEXT NOT NULL,
      attempt_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      extractor_build TEXT NOT NULL,
      policy_version TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN (
        'pending','extracting','verifying','published','no-change',
        'diagnostic-only','failed'
      )),
      checkpoint_json TEXT,
      candidate_pin_json TEXT,
      candidate_digest TEXT,
      proof_ref TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(run_id, attempt_id, extractor_build, policy_version)
    );

    CREATE INDEX idx_library_extraction_outbox_status
      ON library_extraction_outbox (status);

    CREATE INDEX idx_library_extraction_outbox_run
      ON library_extraction_outbox (run_id);
  `,
};
