// FP28-asset-schema-media-cas migration 014-asset-schema-media-cas: the extended
// Asset entity columns (ACR-FACTORY-FP28-001 §6.1/§8; node document §6 item 8).
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP28-001.md
// (APPROVED 2026-10-15) and reserved as migration 014 in
// docs/construction/VM-FACTORY-001/INDEX.md ("Migration number reservations").
//
// Additive and minimal: eight nullable columns on the existing `assets` table
// (migration 001, the B-prime Asset entity) that carry the fields the research
// recorded as missing (MF002-17) — the recorded source token, declared
// license / attribution (the gate is FP29), a `schema_hash` for `data` assets,
// the header-detected `media_type`, the verified `size_bytes` and the ingest
// `created_at`. Every existing row keeps NULL in all eight, so a pre-FP28 asset
// stays valid; no row is deleted and no column is rewritten.
//
// Append-only, never edited: 001-initial through 013-audio-document-revision are
// the lower reserved numbers. Per INDEX.md "A migration number IS its execution
// order" this file is 014 and must be integrated after 013.
import type { Migration } from "./types.js";

export const migration014AssetSchemaMediaCas: Migration = {
  version: 14,
  name: "014-asset-schema-media-cas",
  sql: `
ALTER TABLE assets ADD COLUMN source_type TEXT;
ALTER TABLE assets ADD COLUMN source_ref TEXT;
ALTER TABLE assets ADD COLUMN license TEXT;
ALTER TABLE assets ADD COLUMN attribution TEXT;
ALTER TABLE assets ADD COLUMN schema_hash TEXT;
ALTER TABLE assets ADD COLUMN media_type TEXT;
ALTER TABLE assets ADD COLUMN size_bytes INTEGER;
ALTER TABLE assets ADD COLUMN created_at TEXT;
`,
};
