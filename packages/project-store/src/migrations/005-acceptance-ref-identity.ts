// N02-06-FIX-01 (R3) migration 005-acceptance-ref-identity: make acceptance-ref
// entity identity immutable across the legacy upgrade and all future writes.
//
// Finding AF-N02-06-001 has two parts. This migration addresses the part that is
// actually fixable with the data the schema holds, and deliberately does NOT
// fabricate the part that is not.
//
// 1. APPEND-ONLY ENTITY HISTORY (identity preservation).
//    The pre-fix `updateShot` replaced the Shot's acceptance set with
//    DELETE-then-INSERT on `acceptance_refs`. Historical `provenance_edges` rows
//    with `from_node_kind = 'acceptance_ref'` reference `acceptance_refs(id)` and
//    are append-only (N02-05 §6.4; N02-06 §14 deviation 6), so deleting an entity
//    either left the historical edge dangling (acceptance cleared) or let a new
//    entity reuse the freed id and silently re-point the edge (A -> B). This
//    migration separates the Shot's *current* acceptance membership
//    (`shot_acceptance_refs`) from the append-only entity rows, so no code path
//    ever needs to delete an entity again.
//
// 2. NO ID REALLOCATION FOR ALREADY-FREED IDS (legacy protection).
//    `acceptance_refs.id` was a plain `INTEGER PRIMARY KEY`, whose rowid
//    allocation reuses a freed high-water id (delete the max row, or empty the
//    table). A legacy database can therefore still hold a *dangling* acceptance
//    edge whose id a later INSERT would reallocate, silently re-pointing the
//    historical edge. Rebuilding the table with `AUTOINCREMENT` makes allocation
//    monotonic, and seeding `sqlite_sequence` to the highest id referenced by any
//    historical acceptance edge guarantees every already-freed id stays reserved.
//
// 3. WHAT THIS DOES NOT DO (honest scope). When the freed id was already
//    reallocated *before* this upgrade, the surviving row is a legitimate row and
//    its original specId is recorded nowhere: revision snapshots store
//    `AcceptanceRef = { specId, params }` with no entity id, and there is no
//    event/audit log to correlate an edge's numeric `from_node_id` with the specId
//    that id denoted at write time. That history is unrecoverable without an
//    authoritative external source (backup / WAL / signed log); this migration
//    neither guesses nor rewrites it. It only guarantees the corruption cannot be
//    introduced or worsened by a post-upgrade INSERT.
//
// Appended, never edited: 001-initial / 002-revisions / 003-cas-refs /
// 004-provenance-edges are DONE node artifacts (migrations/index.ts "append-only:
// never renumber or edit").
//
// AI-10 boundary: metadata only, no media bytes, so no BLOB column exists.
import type { Migration } from "./types.js";

export const migration005AcceptanceRefIdentity: Migration = {
  version: 5,
  name: "005-acceptance-ref-identity",
  sql: `
-- (1) Rebuild acceptance_refs with AUTOINCREMENT so a freed id is never
--     reallocated by SQLite's plain-INTEGER-PRIMARY-KEY rowid reuse. Column set
--     and semantics are unchanged; only the allocation behaviour is hardened.
CREATE TABLE acceptance_refs_rebuilt (
  id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  shot_id TEXT NOT NULL REFERENCES shots(id),
  spec_id TEXT NOT NULL,
  params_json TEXT
);

INSERT INTO acceptance_refs_rebuilt (id, shot_id, spec_id, params_json)
  SELECT id, shot_id, spec_id, params_json FROM acceptance_refs;

DROP TABLE acceptance_refs;
ALTER TABLE acceptance_refs_rebuilt RENAME TO acceptance_refs;

-- (2) Separate the Shot's *current* acceptance membership from the append-only
--     entity history. Backfill: on a pre-005 database every existing
--     acceptance_refs row is current (the old writer kept only the current set).
CREATE TABLE shot_acceptance_refs (
  shot_id TEXT NOT NULL REFERENCES shots(id),
  acceptance_ref_id INTEGER NOT NULL REFERENCES acceptance_refs(id),
  position INTEGER NOT NULL,
  PRIMARY KEY (shot_id, position)
);

CREATE INDEX idx_shot_acceptance_refs_ref
  ON shot_acceptance_refs (acceptance_ref_id);

INSERT INTO shot_acceptance_refs (shot_id, acceptance_ref_id, position)
SELECT ref.shot_id, ref.id,
       (SELECT COUNT(*) FROM acceptance_refs AS earlier
        WHERE earlier.shot_id = ref.shot_id AND earlier.id < ref.id)
FROM acceptance_refs AS ref;

-- (3) Seed the AUTOINCREMENT high-water mark to the highest id referenced by a
--     historical ACCEPTANCE provenance edge (edge_kind = 'acceptance') whose
--     dangling endpoint is an acceptance_ref (either the from or the to endpoint),
--     so an id freed before this migration — and still referenced by a dangling
--     acceptance edge — is never reallocated. Ids are stored as decimal text by
--     recordEdge.
--
--     The filter is deliberately narrowed to edge_kind = 'acceptance' AND
--     node_kind = 'acceptance_ref' on the referenced endpoint: acceptance_ref
--     numeric ids are minted by the acceptance_refs id space, and only
--     acceptance edges are contractually allowed to name an acceptance_ref
--     endpoint (N02-05 recordEdge). A non-acceptance edge that happens to carry
--     an acceptance_ref-kind endpoint with a large numeric id belongs to a
--     different id space, so it must NOT inflate the acceptance_refs seed
--     (round-3 gap: the unfiltered query let such a row move the high-water mark).
INSERT INTO sqlite_sequence (name, seq)
  SELECT 'acceptance_refs', 0
  WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'acceptance_refs');

UPDATE sqlite_sequence
  SET seq = (
    SELECT MAX(candidate) FROM (
      SELECT seq AS candidate FROM sqlite_sequence WHERE name = 'acceptance_refs'
      UNION ALL
      SELECT COALESCE(MAX(CAST(node_id AS INTEGER)), 0) FROM (
        SELECT from_node_id AS node_id FROM provenance_edges
          WHERE edge_kind = 'acceptance'
            AND from_node_kind = 'acceptance_ref'
            AND length(from_node_id) > 0
            AND from_node_id NOT GLOB '*[^0-9]*'
        UNION ALL
        SELECT to_node_id AS node_id FROM provenance_edges
          WHERE edge_kind = 'acceptance'
            AND to_node_kind = 'acceptance_ref'
            AND length(to_node_id) > 0
            AND to_node_id NOT GLOB '*[^0-9]*'
      )
    )
  )
  WHERE name = 'acceptance_refs';
`,
};
