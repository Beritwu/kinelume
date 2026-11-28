import type { Migration } from "./types.js";

/**
 * Migration 024 (S3, VM-REQ-RUNTIME-ASSET-SEPARATION-001) — persistent library
 * installation / activation facts.
 *
 * Immutable package bytes live on disk (`<rootDir>/packages/<id>/<version>/<digest>.json`);
 * this table is the durable install state, kept SEPARATE from those bytes so a
 * status change never rewrites an asset payload. The primary key is
 * `(pin_key, scope_key)` because the same exact pin may be activated in
 * different project/workspace scopes.
 *
 * `status` and `verification_status` encode the honest lifecycle/proof verdicts
 * from `packages/core/src/library/contract.ts`; a `ready` row is re-evaluated
 * against the current host build and dependency bytes on restart.
 */
export const migration024LibraryInstallations: Migration = {
  version: 24,
  name: "library-installations",
  sql: `
    CREATE TABLE library_installations (
      pin_key TEXT NOT NULL,
      scope_key TEXT NOT NULL,
      id TEXT NOT NULL,
      version TEXT NOT NULL,
      digest TEXT NOT NULL,
      kind TEXT NOT NULL,
      scope_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN (
        'discovered','downloaded','verifying','ready','missing-dependency',
        'incompatible','review-pending','failed','deprecated'
      )),
      verification_status TEXT NOT NULL CHECK(verification_status IN (
        'verified','legacy-boolean','declared','unverified','invalid'
      )),
      host_build TEXT,
      failure_reason TEXT,
      installed_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      source_url TEXT,
      publisher_proof_json TEXT,
      local_proof_json TEXT,
      PRIMARY KEY(pin_key, scope_key)
    );

    CREATE INDEX idx_library_installations_id_version
      ON library_installations (id, version);

    CREATE INDEX idx_library_installations_status
      ON library_installations (status);
  `,
};
