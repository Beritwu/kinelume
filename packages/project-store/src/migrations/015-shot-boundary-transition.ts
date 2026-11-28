// FP26-sequence-assembly-transitions migration 015-shot-boundary-transition.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP26-001.md
// (APPROVED 2026-10-15) §8 and reserved as migration 015 (conditional) in
// docs/construction/VM-FACTORY-001/INDEX.md ("Migration number reservations").
//
// The owner decision (e) permits taking 015 only if the implementation truly
// needs a new column/table. The project-level receipt is emitted in memory and
// recorded only as existing provenance edges (no new table), but the Shot
// boundary field `transitionOut` is a NEW Shot field with no existing JSON
// structure to hold it (the `shots` table is fully relational and
// `shot.schema.json` is `additionalProperties: false`), so one additive nullable
// column is genuinely required. 015 is therefore TAKEN.
//
// Additive and minimal: exactly one nullable column on `shots`. No existing
// column is rewritten, no row is backfilled (existing shots keep `NULL`, which
// means "no transitionOut" — the exact behaviour of a shot without a transition),
// and no other table is touched. Append-only: integrated after 013 (FP23) and
// 014 (FP28), per "A migration number IS its execution order".
import type { Migration } from "./types.js";

export const migration015ShotBoundaryTransition: Migration = {
  version: 15,
  name: "015-shot-boundary-transition",
  sql: `
ALTER TABLE shots ADD COLUMN transition_out_json TEXT;
`,
};
