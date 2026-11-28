import type { Migration } from "./types.js";

export const migration021GenerationJobs: Migration = {
  version: 21,
  name: "021-generation-jobs",
  sql: `ALTER TABLE assets RENAME TO assets_before_generation;
CREATE TABLE assets (
  id TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL, uri TEXT, meta_json TEXT, source_type TEXT, source_ref TEXT,
  license TEXT, attribution TEXT, schema_hash TEXT, media_type TEXT, size_bytes INTEGER,
  created_at TEXT, PRIMARY KEY(project_id, id)
);
INSERT INTO assets(rowid,id,project_id,kind,uri,meta_json,source_type,source_ref,license,attribution,schema_hash,media_type,size_bytes,created_at)
SELECT rowid,id,project_id,kind,uri,meta_json,source_type,source_ref,license,attribution,schema_hash,media_type,size_bytes,created_at
FROM assets_before_generation ORDER BY rowid;
DROP TABLE assets_before_generation;
CREATE TABLE generation_jobs (
    project_id TEXT NOT NULL REFERENCES projects(id), job_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('image','video')), model TEXT NOT NULL,
    payload_ref TEXT NOT NULL, price_json TEXT NOT NULL, estimate_id TEXT NOT NULL,
    license TEXT NOT NULL, attribution TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('ready','submitting','queued','unknown','failed','succeeded')),
    submitted_at INTEGER, recovered INTEGER NOT NULL DEFAULT 0, remote_id TEXT, receipt_ref TEXT, gateway_provenance_ref TEXT, result_ref TEXT,
    asset_ref TEXT, error TEXT, PRIMARY KEY(project_id, job_id)
  );`,
};
