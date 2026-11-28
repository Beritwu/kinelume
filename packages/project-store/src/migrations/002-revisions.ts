// N02-03 migration 002-revisions: the immutable project revision chain.
//
// Node document §6.1 (equivalent TS form, continuing the N02-02 migrator system;
// see migrations/types.ts for why this project uses TS descriptors rather than
// raw .sql files). Appended, never edited: `001-initial` is a DONE node artifact.
//
//   project_revisions <- opaque, content-addressed snapshots of a whole
//                        Project + Shots document (N02-01 structure), linked
//                        into a parent/child chain.
//
// revision_id is `sha256:<64hex>` over the canonical Project snapshot
// (canonical-serialize.ts). The table is append-only by construction: no code
// path issues UPDATE/DELETE (node §8). AI-10 keeps large bytes out of the DB, so
// the snapshot travels as canonical JSON text, never as a BLOB (§6.1/§6.4).
import type { Migration } from "./types.js";

export const migration002Revisions: Migration = {
  version: 2,
  name: "002-revisions",
  sql: `
CREATE TABLE project_revisions (
  revision_id TEXT NOT NULL PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  parent_revision_id TEXT REFERENCES project_revisions(revision_id),
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_project_revisions_project_id
  ON project_revisions (project_id, created_at);
`,
};
