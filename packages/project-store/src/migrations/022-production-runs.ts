// M2 (VM-REQ-PRODUCTION-ASSETS-001 P1/P2) — Unified production runs, attempts,
// events, and explicit CAS retention closure tables.
import type { Migration } from "./types.js";

export const migration022ProductionRuns: Migration = {
  version: 22,
  name: "022-production-runs",
  sql: `
CREATE TABLE production_runs (
  run_id TEXT NOT NULL PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  operation TEXT NOT NULL,
  caller_scope TEXT NOT NULL,
  request_token TEXT,
  request_fingerprint TEXT NOT NULL,
  base_revision_id TEXT,
  execution_status TEXT NOT NULL,
  archive_status TEXT NOT NULL,
  reuse_status TEXT NOT NULL,
  requested_snapshot_ref TEXT,
  resolved_snapshot_ref TEXT,
  result_manifest_ref TEXT,
  receipt_ref TEXT,
  archive_manifest_ref TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_production_runs_idempotency
  ON production_runs (caller_scope, project_id, operation, request_token)
  WHERE request_token IS NOT NULL;

CREATE INDEX idx_production_runs_project_created
  ON production_runs (project_id, created_at DESC);

CREATE TABLE production_attempts (
  attempt_id TEXT NOT NULL PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES production_runs(run_id),
  attempt_number INTEGER NOT NULL,
  stage TEXT NOT NULL,
  resolved_snapshot_ref TEXT,
  executed_identity_json TEXT,
  result_manifest_ref TEXT,
  status TEXT NOT NULL,
  error_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_production_attempts_run
  ON production_attempts (run_id, attempt_number);

CREATE TABLE production_events (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES production_runs(run_id),
  attempt_id TEXT,
  event_kind TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_production_events_run
  ON production_events (run_id, event_id);

CREATE TABLE production_retention_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES production_runs(run_id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  object_ref TEXT NOT NULL,
  role TEXT NOT NULL,
  retention_class TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(run_id, object_ref, role)
);

CREATE INDEX idx_production_retention_object
  ON production_retention_refs (object_ref);
`,
};
