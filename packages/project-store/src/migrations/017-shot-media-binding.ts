// FP29-derivative-license-binding migration 017-shot-media-binding: the
// append-only Shot↔media binding table.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP29-001.md
// (APPROVED 2026-10-16) §8 ("an append-only Shot media binding table (shot,
// revision, asset ref, interval frames)") and reserved as migration 017 in
// docs/construction/VM-FACTORY-001/INDEX.md ("Migration number reservations").
//
// Additive and minimal: one new table keyed by Shot and revision, holding the
// admitted asset ref and its integer-frame reference window (nullable: a binding
// without a reference window is legal). Existing rows and tables are untouched;
// no backfill, no destructive change. The foreign keys keep the binding honest:
// the bound asset ref names a `cas_assets` row (content-addressed bytes, AI-10),
// the shot names a `shots` row and the revision names a `project_revisions` row.
// Append-only: `bindShotMedia` only ever INSERTs; there is no update/delete path.
//
// Append-only, never edited: 001-initial through 016 are the lower reserved
// numbers. Per INDEX.md "A migration number IS its execution order" this file is
// 017 and must be integrated after 016 (FP25).
import type { Migration } from "./types.js";

export const migration017ShotMediaBinding: Migration = {
  version: 17,
  name: "017-shot-media-binding",
  sql: `
CREATE TABLE shot_media_bindings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  shot_id TEXT NOT NULL REFERENCES shots(id),
  revision_id TEXT NOT NULL REFERENCES project_revisions(revision_id),
  asset_ref TEXT NOT NULL,
  start_frame INTEGER,
  duration_in_frames INTEGER,
  created_at TEXT NOT NULL,
  CHECK ((start_frame IS NULL) = (duration_in_frames IS NULL)),
  CHECK (start_frame IS NULL OR start_frame >= 0),
  CHECK (duration_in_frames IS NULL OR duration_in_frames >= 1)
);

CREATE INDEX shot_media_bindings_shot
  ON shot_media_bindings (project_id, shot_id, revision_id);
`,
};
