import type { Migration } from "./types.js";

/**
 * Migration 023: allow `audio` media kind (e.g. Google Flow Music / Lyria) in
 * `generation_jobs` alongside `image` and `video` while preserving all existing
 * rows, columns, and CAS holder classifications.
 */
export const migration023GenerationJobsAudio: Migration = {
  version: 23,
  name: "generation-jobs-audio",
  sql: `
    CREATE TABLE generation_jobs_v23 (
      project_id TEXT NOT NULL REFERENCES projects(id),
      job_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('image','video','audio')),
      model TEXT NOT NULL,
      payload_ref TEXT NOT NULL,
      price_json TEXT NOT NULL,
      estimate_id TEXT NOT NULL,
      license TEXT NOT NULL,
      attribution TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('ready','submitting','queued','unknown','failed','succeeded')),
      submitted_at INTEGER,
      recovered INTEGER NOT NULL DEFAULT 0,
      remote_id TEXT,
      receipt_ref TEXT,
      gateway_provenance_ref TEXT,
      result_ref TEXT,
      asset_ref TEXT,
      error TEXT,
      PRIMARY KEY(project_id, job_id)
    );
    INSERT INTO generation_jobs_v23 SELECT * FROM generation_jobs;
    DROP TABLE generation_jobs;
    ALTER TABLE generation_jobs_v23 RENAME TO generation_jobs;
  `,
};
