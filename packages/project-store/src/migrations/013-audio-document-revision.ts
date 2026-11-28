// FP23-audio-document-model migration 013-audio-document-revision: the
// per-revision AudioDocument reference.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP23-001.md
// section 6 item 2 ("stored in CAS and referenced from the Project revision") and
// section 8 ("a nullable column on the revision row"), APPROVED 2026-10-15, and
// reserved as migration 013 in docs/construction/VM-FACTORY-001/INDEX.md
// ("Migration number reservations").
//
// Additive and minimal: exactly one nullable column `audio_document_ref` on the
// existing `project_revisions` table, holding the `sha256:` content address of
// the revision's AudioDocument (bytes live in CAS, AI-10). Existing rows keep
// NULL (they reference no audio document). The foreign key keeps the reference
// honest: a stored ref always names a real CAS object; the column is nullable so
// `ALTER TABLE ... ADD COLUMN` is legal with foreign keys enabled.
//
// Append-only, never edited: 001-initial through 012 are the lower reserved
// numbers. Per INDEX.md "A migration number IS its execution order" this file is
// 013 and must be integrated after 011 (FP14) and 012 (FP12).
import type { Migration } from "./types.js";

export const migration013AudioDocumentRevision: Migration = {
  version: 13,
  name: "013-audio-document-revision",
  sql: `
ALTER TABLE project_revisions
  ADD COLUMN audio_document_ref TEXT REFERENCES cas_objects(content_hash);
`,
};
