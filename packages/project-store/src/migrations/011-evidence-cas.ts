// FP14-frame-materialization-resolver migration 011-evidence-cas: the evidence
// CAS class, its binding/provenance tables and the rebuildable frame index.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP14-001.md
// (APPROVED 2026-10-15) section 6 items 1-3 and section 8, and reserved as
// migration 011 in docs/construction/VM-FACTORY-001/INDEX.md ("Migration number
// reservations"). Append-only, never edited: 001-initial through
// 010-legacy-renderer-migration are DONE node artifacts, and a migration number
// is its execution order, so this file is 011 and must be integrated after 010.
//
// Three changes, all additive to the data model:
//
//   1. `provenance_edges` is rebuilt with a WIDER `from_node_kind`/`to_node_kind`
//      CHECK that admits the new `evidence` node kind (ACR §6.3). SQLite cannot
//      ALTER a CHECK constraint, so widening the frozen closed set requires the
//      canonical table rebuild; EVERY existing row is copied verbatim (id and all
//      columns preserved), so no data is deleted or back-filled. Fresh databases
//      already carry `evidence` in migration 004's CHECK (it interpolates
//      PROVENANCE_NODE_KINDS) and are rebuilt identically here, so an upgraded
//      database and a fresh one have byte-identical provenance schemas.
//
//   2. `evidence_entries` — the project-scoped evidence admission + binding. One
//      row per (project, content_hash); the bytes themselves stay in the ONE
//      canonical CAS object for that hash (no second store, AI-02/AI-11). The
//      binding records the Shot revision (`revision_id`), frame index
//      (`frame_index`), view label (`view`) and the executed document ref
//      (`executed_document_ref`, ACR §6.1/§6.3). `expires_at` NULL means no TTL;
//      `pinned` marks an entry referenced by review artifacts and therefore not
//      evictable (ACR §6.1 "referenced entries are not evictable", I-11).
//
//   3. `evidence_frame_index` — the DERIVED frame-index projection
//      (project, revision, render, frame, view) -> evidence ref, rebuildable from
//      `evidence_entries` (ACR §6.1; a restart loses nothing because the durably
//      stored entries are the source of truth and the projection is rebuilt from
//      them). It holds no media bytes and no column is a BLOB (AI-10).
import {
  PROVENANCE_EDGE_KINDS,
  PROVENANCE_NODE_KINDS,
} from "../provenance.js";
import type { Migration } from "./types.js";

function sqlEnum(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(", ");
}

export const migration011EvidenceCas: Migration = {
  version: 11,
  name: "011-evidence-cas",
  sql: `
CREATE TABLE provenance_edges_011 (
  id INTEGER NOT NULL PRIMARY KEY,
  edge_kind TEXT NOT NULL CHECK (edge_kind IN (${sqlEnum(PROVENANCE_EDGE_KINDS)})),
  from_node_kind TEXT NOT NULL CHECK (from_node_kind IN (${sqlEnum(PROVENANCE_NODE_KINDS)})),
  from_node_id TEXT NOT NULL CHECK (length(from_node_id) > 0),
  to_node_kind TEXT NOT NULL CHECK (to_node_kind IN (${sqlEnum(PROVENANCE_NODE_KINDS)})),
  to_node_id TEXT NOT NULL CHECK (length(to_node_id) > 0),
  recorded_at TEXT NOT NULL,
  revision_id TEXT NOT NULL REFERENCES project_revisions(revision_id),
  renderer_version TEXT,
  toolchain_version TEXT,
  CHECK (
    edge_kind <> 'environment' OR (
      renderer_version IS NOT NULL AND length(renderer_version) > 0 AND
      toolchain_version IS NOT NULL AND length(toolchain_version) > 0
    )
  )
);

INSERT INTO provenance_edges_011
  (id, edge_kind, from_node_kind, from_node_id, to_node_kind, to_node_id,
   recorded_at, revision_id, renderer_version, toolchain_version)
SELECT
  id, edge_kind, from_node_kind, from_node_id, to_node_kind, to_node_id,
  recorded_at, revision_id, renderer_version, toolchain_version
FROM provenance_edges;

DROP TABLE provenance_edges;

ALTER TABLE provenance_edges_011 RENAME TO provenance_edges;

CREATE INDEX idx_provenance_edges_from
  ON provenance_edges (from_node_kind, from_node_id);

CREATE INDEX idx_provenance_edges_to
  ON provenance_edges (to_node_kind, to_node_id);

CREATE INDEX idx_provenance_edges_revision
  ON provenance_edges (revision_id);

CREATE TABLE evidence_entries (
  entry_id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL,
  content_hash TEXT NOT NULL REFERENCES cas_objects(content_hash),
  size_bytes INTEGER NOT NULL,
  reference_eligible INTEGER NOT NULL DEFAULT 0,
  revision_id TEXT NOT NULL REFERENCES project_revisions(revision_id),
  shot_id TEXT,
  frame_index INTEGER NOT NULL,
  view TEXT NOT NULL,
  executed_document_ref TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, content_hash)
);

CREATE INDEX idx_evidence_entries_project
  ON evidence_entries (project_id, created_at);

CREATE INDEX idx_evidence_entries_expiry
  ON evidence_entries (expires_at);

CREATE TABLE evidence_frame_index (
  project_id TEXT NOT NULL,
  revision_id TEXT NOT NULL,
  render_ref TEXT NOT NULL,
  frame_index INTEGER NOT NULL,
  view TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  PRIMARY KEY (project_id, revision_id, render_ref, frame_index, view, content_hash)
);

CREATE INDEX idx_evidence_frame_index_lookup
  ON evidence_frame_index (project_id, revision_id, render_ref, frame_index, view);
`,
};
