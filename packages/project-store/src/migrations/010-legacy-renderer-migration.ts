// FP09-single-remotion-host migration 010-legacy-renderer-migration.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-C-HOST-001.md
// section 6 item 3 (APPROVED 2026-10-11) and reserved as migration 010 in
// docs/construction/VM-FACTORY-001/INDEX.md ("Migration number reservations").
//
// Additive and minimal: exactly one bookkeeping table. It records each legacy
// `rendererId=canvas` Shot binding an explicit migration converted to the single
// Remotion host plus a canvas-component reference, together with the sha256 of
// the pre-migration database backup that migration made. No existing table is
// rewritten and no column is added: the read-only retention of the legacy
// `renderer_id` value and the refusal of NEW canvas writes live in the binding
// validator (`../legacy-renderer.ts`), not in the schema.
//
// The binding conversion itself (UPDATE renderer_bindings) is performed by the
// migration command (`../legacy-migration.ts`) inside one transaction with a
// verified backup; this migration only creates the place its audit rows live.
//
// Append-only, never edited: 001-initial through 009-shot-parent-rev are DONE
// node artifacts (INDEX.md "A migration number IS its execution order"), so this
// file is 010 and must be integrated after 009.
import type { Migration } from "./types.js";

export const migration010LegacyRendererMigration: Migration = {
  version: 10,
  name: "010-legacy-renderer-migration",
  sql: `
CREATE TABLE legacy_renderer_migrations (
  migration_id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  shot_id TEXT NOT NULL,
  from_renderer_id TEXT NOT NULL,
  to_renderer_id TEXT NOT NULL,
  document_kind TEXT NOT NULL,
  document_ref TEXT NOT NULL,
  backup_sha256 TEXT NOT NULL,
  migrated_at TEXT NOT NULL,
  UNIQUE (project_id, shot_id)
);
`,
};
