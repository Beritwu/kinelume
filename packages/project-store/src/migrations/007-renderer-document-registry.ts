// FP02-document-cas-resolver-registry (ACR-FACTORY-FP02-001 section 6): CAS byte
// store metadata, project-scoped renderer-document admission and membership.
//
// Additive: the existing `cas_renderer_documents` table is not rewritten (it has
// no project column and no writer at baseline). At the baseline no CAS object
// bytes exist on disk (`computeCasPath` performs no I/O), so no physical
// relocation is needed: only metadata and membership are added.
//
//   * `cas_objects` — the global, project-independent byte-store metadata table:
//     exactly one row (and one physical canonical object on disk) per content
//     hash. `category` (assets / renderer-documents / capability-params) is
//     metadata / a view / an alias only and never creates a second physical copy
//     (ACR section 6 items 1-2); it does not appear here at all, and
//     `fs_relative_path` is keyed by content hash alone.
//   * `renderer_document_admissions` — the admission record written by the
//     admission pipeline after it verified kind, version, trusted host source
//     and I-4/I-10 limits. `source` is a flat host token, never a path.
//     `project_id` references `projects(id)`: a project that does not exist
//     cannot own an admission (FP02-FIX-01 finding C).
//   * `project_renderer_documents` — the project-scoped membership created AT
//     admission (ACR section 6 item 8: global bytes -> admission -> membership ->
//     Shot binding). `project_id` references `projects(id)` for the same reason.
//     Deliberately no FK to `renderer_document_admissions`: a membership row
//     without a backing admission must be REJECTED BY THE RESOLVER with the
//     structured `membership-not-from-admission` error, not swallowed by a raw
//     SQLite foreign-key violation.
import type { Migration } from "./types.js";

export const migration007RendererDocumentRegistry: Migration = {
  version: 7,
  name: "007-renderer-document-registry",
  sql: `
CREATE TABLE cas_objects (
  content_hash TEXT NOT NULL PRIMARY KEY,
  size_bytes INTEGER NOT NULL,
  fs_relative_path TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE renderer_document_admissions (
  admission_id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  renderer_id TEXT NOT NULL,
  document_kind TEXT NOT NULL,
  document_version TEXT NOT NULL,
  content_hash TEXT NOT NULL REFERENCES cas_objects(content_hash),
  source TEXT NOT NULL,
  admitted_at TEXT NOT NULL,
  UNIQUE (project_id, renderer_id, document_kind, document_version, content_hash)
);

CREATE TABLE project_renderer_documents (
  project_id TEXT NOT NULL REFERENCES projects(id),
  content_hash TEXT NOT NULL,
  admission_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, content_hash)
);
`,
};
