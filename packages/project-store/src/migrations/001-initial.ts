// N02-02 migration 001-initial: the frozen physical schema for the 8 B'
// boundary-contract IR entities (ARCHITECTURE.md §4).
//
// Column mapping (see node document §6.1; "key columns" there are explicitly
// non-exhaustive, so every required/optional field of the N02-01 schemas is
// mapped, never invented):
//   projects                 <- Project (schemaVersion/composition/seed)
//   assets                   <- Asset (id/kind/uri/meta)
//   shots                    <- Shot (id/order/time); provenance deferred to N02-05
//   renderer_bindings        <- RendererBinding (rendererId/document/deterministic)
//   capability_invocations   <- CapabilityInvocation (capabilityId/version/params/target/time/seed)
//   acceptance_refs          <- AcceptanceRef (specId/params)
//   escape_hatches           <- EscapeHatch (rendererId/documentRef), at most one per shot
//
// AI-10 boundary: metadata lives in the DB; large bytes live in the FS and are
// referenced by `sha256:` TEXT handles. No column may carry actual media bytes,
// so no BLOB column exists anywhere in this schema (§6.4, §8).
import type { Migration } from "./types.js";

export const migration001Initial: Migration = {
  version: 1,
  name: "001-initial",
  sql: `
CREATE TABLE projects (
  id TEXT NOT NULL PRIMARY KEY,
  schema_version TEXT NOT NULL,
  composition_json TEXT NOT NULL,
  seed INTEGER NOT NULL
);

CREATE TABLE assets (
  id TEXT NOT NULL PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  kind TEXT NOT NULL,
  uri TEXT,
  meta_json TEXT
);

CREATE TABLE shots (
  id TEXT NOT NULL PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  order_index INTEGER NOT NULL,
  start_frame INTEGER NOT NULL,
  duration_frames INTEGER NOT NULL
);

CREATE TABLE renderer_bindings (
  shot_id TEXT NOT NULL PRIMARY KEY REFERENCES shots(id),
  renderer_id TEXT NOT NULL,
  document_kind TEXT NOT NULL,
  document_ref TEXT NOT NULL,
  deterministic_json TEXT
);

CREATE TABLE capability_invocations (
  id INTEGER NOT NULL PRIMARY KEY,
  shot_id TEXT NOT NULL REFERENCES shots(id),
  capability_id TEXT NOT NULL,
  version TEXT NOT NULL,
  params_json TEXT NOT NULL,
  target TEXT,
  time_json TEXT,
  seed INTEGER
);

CREATE TABLE acceptance_refs (
  id INTEGER NOT NULL PRIMARY KEY,
  shot_id TEXT NOT NULL REFERENCES shots(id),
  spec_id TEXT NOT NULL,
  params_json TEXT
);

CREATE TABLE escape_hatches (
  shot_id TEXT NOT NULL UNIQUE REFERENCES shots(id),
  renderer_id TEXT NOT NULL,
  document_ref TEXT NOT NULL
);
`,
};
