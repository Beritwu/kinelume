// FP03-executed-document-receipt-fail-closed migration 009-shot-parent-rev: the
// persisted Shot binding-history anchor.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP03-001.md
// section 6 item 4 (APPROVED 2026-10-09) and reserved as migration 009 in
// docs/construction/VM-FACTORY-001/INDEX.md ("Migration number reservations").
//
// Additive and minimal: exactly one nullable column `parent_shot_rev` on the
// existing `shots` table. It stores the Core-derived `provenance.parentShotRev`
// (the string form of the integer id of the Shot's previous `asset -> shot`
// binding edge), so the binding history is reconstructable without storing bytes
// in the Shot. Existing rows keep NULL (their history predates this column), and
// no other migration is edited.
//
// Append-only, never edited: 001-initial through 008-cost-governance are DONE
// node artifacts. FP03 follows both (INDEX.md "A migration number IS its
// execution order"), so this file is 009 and must be integrated after 008.
import type { Migration } from "./types.js";

export const migration009ShotParentRev: Migration = {
  version: 9,
  name: "009-shot-parent-rev",
  sql: `
ALTER TABLE shots ADD COLUMN parent_shot_rev TEXT;
`,
};
