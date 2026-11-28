// N02-05 migration 004-provenance-edges: the provenance-edge record table.
//
// Node document §6.1 (equivalent TS form, continuing the N02-02 migrator system;
// see migrations/types.ts for why this project uses TS descriptors rather than
// raw .sql files). Appended, never edited: 001-initial / 002-revisions /
// 003-cas-refs are DONE node artifacts.
//
// One unified edge table (ARCHITECTURE.md §2.3 AI-12) records the frozen
// asset→shot→render→composition→final chain plus the two edge classes that
// `11-state-cache-dirtygraph.md` §3.2 requires alongside it:
//   * edge_kind = "data"        — content-dependency edges between products;
//   * edge_kind = "environment" — renderer+toolchain version → any product. The
//     two version columns are mandatory for these edges, because a missing
//     environment edge is the classic false cache-hit (node §6.3);
//   * edge_kind = "acceptance"  — acceptance_ref → shot | final_artifact.
//
// `revision_id` carries a real foreign key to project_revisions (N02-03). The
// polymorphic endpoints cannot carry a conditional FK in SQLite; node kinds
// whose business table exists (shots/cas_assets/acceptance_refs) are checked at
// the recordEdge write boundary, and the rest are opaque string ids owned by
// future N05/N06 tables (node §6.1 — no table is pre-created here).
//
// `renderer_version` / `toolchain_version` are the "future appended columns"
// sanctioned by node §9; their CHECK makes the environment requirement hold even
// for a raw INSERT that bypasses recordEdge.
//
// AI-10 boundary: metadata only, no media bytes, so no BLOB column exists.
import {
  PROVENANCE_EDGE_KINDS,
  PROVENANCE_NODE_KINDS,
} from "../provenance.js";
import type { Migration } from "./types.js";

function sqlEnum(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(", ");
}

export const migration004ProvenanceEdges: Migration = {
  version: 4,
  name: "004-provenance-edges",
  sql: `
CREATE TABLE provenance_edges (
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

CREATE INDEX idx_provenance_edges_from
  ON provenance_edges (from_node_kind, from_node_id);

CREATE INDEX idx_provenance_edges_to
  ON provenance_edges (to_node_kind, to_node_id);

CREATE INDEX idx_provenance_edges_revision
  ON provenance_edges (revision_id);
`,
};
