// ACR-001 (APPROVED WITH AMENDMENT) migration 006-project-heads: the canonical,
// mutable per-project head pointer.
//
// Authorized by docs/construction/architecture-changes/ACR-001.md §6 (APPROVED,
// with the amendment recorded on N02-EXT-01). N02-03 models revisions as an
// append-only, content-addressed parent chain with a *derived* head; that has no
// representation for AI-16's `base revision` (compare-and-swap) or `rollback`
// ("project pointer returns to the old revision, no reverse replay"). This
// migration adds that one mutable pointer.
//
// Appended, never edited: 001-initial / 002-revisions / 003-cas-refs /
// 004-provenance-edges / 005-acceptance-ref-identity are DONE node artifacts and
// must not be modified (N02-03 §8; CONSTRUCTION_RULES.md §6). The
// `project_revisions` table stays append-only, its rows immutable, its hash and
// parent relation untouched.
//
// Renumbered 005 -> 006 by AGG-ACR-INTEGRATION-01 (2026-10-06): ACR-001's line
// and the integration baseline each defined a *different* migration 005. The
// integration baseline's `005-acceptance-ref-identity` (N02-06-FIX-01) was
// already on the append-only chain, so this migration keeps the next free
// number, 006, and is appended after it. The SQL and backfill semantics are
// unchanged by the renumber.
//
//   project_heads <- one row per project: the revision the project currently
//                    "is". This is the canonical current head; the parent-chain
//                    tip query remains only for migration/backfill or historical
//                    inspection (never a second source of truth).
//
// Fail-closed backfill: every pre-existing project must derive exactly one head.
//   * A project whose revisions yield several chain tips inserts one duplicate
//     `project_id` and aborts on the PRIMARY KEY constraint — never an arbitrary
//     pick.
//   * A project with no derivable head trips the guard CHECK (missing <> 0) and
//     aborts. Both failures roll the whole migration transaction back.
import type { Migration } from "./types.js";

export const migration006ProjectHeads: Migration = {
  version: 6,
  name: "006-project-heads",
  sql: `
CREATE TABLE project_heads (
  project_id TEXT NOT NULL PRIMARY KEY REFERENCES projects(id),
  revision_id TEXT NOT NULL REFERENCES project_revisions(revision_id),
  updated_at TEXT NOT NULL
);

INSERT INTO project_heads (project_id, revision_id, updated_at)
SELECT
  p.id,
  r.revision_id,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM projects AS p
JOIN project_revisions AS r ON r.project_id = p.id
WHERE r.revision_id NOT IN (
  SELECT parent_revision_id
  FROM project_revisions
  WHERE parent_revision_id IS NOT NULL
);

DROP TABLE IF EXISTS _n02_ext_01_head_backfill_guard;
CREATE TEMP TABLE _n02_ext_01_head_backfill_guard (
  missing INTEGER NOT NULL CHECK (missing = 0)
);
INSERT INTO _n02_ext_01_head_backfill_guard (missing)
SELECT COUNT(*) FROM projects AS p
WHERE NOT EXISTS (SELECT 1 FROM project_heads AS h WHERE h.project_id = p.id);
DROP TABLE _n02_ext_01_head_backfill_guard;
`,
};
