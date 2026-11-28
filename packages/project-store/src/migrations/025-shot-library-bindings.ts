import type { Migration } from "./types.js";

/**
 * Migration 025 (S4, VM-REQ-RUNTIME-ASSET-SEPARATION-001) — persistent
 * invocation-instance identity and versioned library source bindings.
 *
 * Two facts are made durable here:
 *
 *   1. `capability_invocations` gains `instance_id`, `group_id` and
 *      `seed_policy`. S2 already produced these stable identities in the pure
 *      materializer and the entity contract, but they were never persisted, so a
 *      restart silently dropped them. The columns are nullable so existing rows
 *      keep their exact legacy shape (`instanceId`/`groupId` absent,
 *      `seedPolicy` omitted => `legacy-index`).
 *
 *   2. `shots` gains `library_binding_ref`, a `sha256:` CAS reference to the
 *      immutable canonical binding document listing every active application
 *      group (pin, provenance, dependency lock, parameter overrides, instance
 *      ids). The ref is part of the canonical project snapshot, so two packages
 *      that render the same params but carry a different pin/provenance/lock
 *      produce distinct revision identities (RA-07).
 *
 * `library_applications` is the durable idempotency record for one logical
 * apply operation: `(project_id, application_token)` is unique, and the stored
 * `request_fingerprint` distinguishes "same token, same request" (return the
 * original result) from "same token, different request" (fail closed).
 *
 * Append-only: migrations 001..024 are frozen and are never edited.
 */
export const migration025ShotLibraryBindings: Migration = {
  version: 25,
  name: "025-shot-library-bindings",
  sql: `
    ALTER TABLE capability_invocations ADD COLUMN instance_id TEXT;
    ALTER TABLE capability_invocations ADD COLUMN group_id TEXT;
    ALTER TABLE capability_invocations ADD COLUMN seed_policy TEXT
      CHECK(seed_policy IS NULL OR seed_policy IN ('legacy-index','instance-id-v1'));

    ALTER TABLE shots ADD COLUMN library_binding_ref TEXT;

    CREATE TABLE library_applications (
      id INTEGER NOT NULL PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id),
      application_token TEXT NOT NULL,
      request_fingerprint TEXT NOT NULL,
      shot_id TEXT NOT NULL,
      group_id TEXT NOT NULL,
      revision_id TEXT NOT NULL,
      result_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(project_id, application_token)
    );

    CREATE INDEX idx_library_applications_project_shot
      ON library_applications (project_id, shot_id);
  `,
};
