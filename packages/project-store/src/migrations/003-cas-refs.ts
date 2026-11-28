// N02-04 migration 003-cas-refs: CAS-lite reference tables.
//
// Node document §6.1 (equivalent TS form, continuing the N02-02 migrator system;
// see migrations/types.ts for why this project uses TS descriptors). Appended,
// never edited: 001-initial / 002-revisions are DONE node artifacts.
//
// Three of the four AI-11 CAS-lite objects get a reference table here. The fourth
// ("项目修订引用") deliberately gets none: it reuses N02-03's
// project_revisions.revision_id, which is already content-addressed, so this node
// only declares the relation (node §6.1). The tables are keyed by `content_hash`
// so a provenance edge added by N02-05 can reference them.
//
// AI-10 boundary: these tables hold metadata (kind / renderer_id / capability_id
// and an FS *relative path*), never media bytes, so no BLOB column exists. The
// `canonical_params_json` TEXT is canonical metadata, not a media payload.
import type { Migration } from "./types.js";

export const migration003CasRefs: Migration = {
  version: 3,
  name: "003-cas-refs",
  sql: `
CREATE TABLE cas_assets (
  content_hash TEXT NOT NULL PRIMARY KEY,
  kind TEXT NOT NULL,
  fs_relative_path TEXT NOT NULL,
  registered_at TEXT NOT NULL
);

CREATE TABLE cas_renderer_documents (
  content_hash TEXT NOT NULL PRIMARY KEY,
  renderer_id TEXT NOT NULL,
  document_kind TEXT NOT NULL,
  fs_relative_path TEXT NOT NULL,
  registered_at TEXT NOT NULL
);

CREATE TABLE cas_capability_params (
  content_hash TEXT NOT NULL PRIMARY KEY,
  capability_id TEXT NOT NULL,
  canonical_params_json TEXT NOT NULL,
  registered_at TEXT NOT NULL
);
`,
};
