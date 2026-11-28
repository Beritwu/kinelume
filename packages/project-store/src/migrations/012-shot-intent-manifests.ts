// FP12-measurement-producers migration 012-shot-intent-manifests.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md
// section 6 item 2 (APPROVED 2026-10-12) and reserved as migration 012 in
// docs/construction/VM-FACTORY-001/INDEX.md ("Migration number reservations").
//
// Additive and minimal: exactly one table. It records, per (project, shot,
// revision), the operator intent manifest a reviewer accepted for that exact
// Shot revision, together with the reviewer identity and rationale. A new
// revision never inherits an earlier revision's manifest: the (project_id,
// shot_id, revision_id) UNIQUE key means a lookup for the new revision returns
// no row, which is the isolation the verifier evaluation depends on.
//
// No existing table is rewritten and no column is added to any other table.
// `revision_id` references the immutable project_revisions chain (migration 002)
// so an intent row cannot point at a revision that never existed.
//
// Append-only, never edited: 001-initial through 010-legacy-renderer-migration
// are DONE node artifacts (INDEX.md "A migration number IS its execution
// order"), so this file is 012 and must be integrated after 011 (FP14).
import type { Migration } from "./types.js";

export const migration012ShotIntentManifests: Migration = {
  version: 12,
  name: "012-shot-intent-manifests",
  sql: `
CREATE TABLE shot_intent_manifests (
  manifest_id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  shot_id TEXT NOT NULL,
  revision_id TEXT NOT NULL REFERENCES project_revisions(revision_id),
  manifest_json TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, shot_id, revision_id)
);

CREATE INDEX idx_shot_intent_manifests_lookup
  ON shot_intent_manifests (project_id, shot_id, revision_id);
`,
};
