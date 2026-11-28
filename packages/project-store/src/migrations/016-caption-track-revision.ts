// FP25-caption-track migration 016-caption-track-revision: the per-revision
// CaptionTrack reference.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP25-001.md
// (APPROVED 2026-10-16) section 6 item 2 ("stored in CAS and referenced from the
// Project revision") and section 8 ("one nullable column on the revision row"),
// and reserved as migration 016 in docs/construction/VM-FACTORY-001/INDEX.md
// ("Migration number reservations").
//
// Additive and minimal: exactly one nullable column `caption_track_ref` on the
// existing `project_revisions` table, holding the `sha256:` content address of
// the revision's CaptionTrack (bytes live in CAS, AI-10). Existing rows keep
// NULL (they reference no caption track). The foreign key keeps the reference
// honest: a stored ref always names a real CAS object; the column is nullable so
// `ALTER TABLE ... ADD COLUMN` is legal with foreign keys enabled.
//
// Append-only, never edited: 001-initial through 015 are the lower reserved
// numbers. Per INDEX.md "A migration number IS its execution order" this file is
// 016 and must be integrated after 013 (FP23), 014 (FP28) and 015 (FP26).
import type { Migration } from "./types.js";

export const migration016CaptionTrackRevision: Migration = {
  version: 16,
  name: "016-caption-track-revision",
  sql: `
ALTER TABLE project_revisions
  ADD COLUMN caption_track_ref TEXT REFERENCES cas_objects(content_hash);
`,
};
