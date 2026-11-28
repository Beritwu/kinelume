// N02-07 Project State test harness — reusable Project/Shot fixtures.
//
// Implements node document §6.1 and the §9 fixture contract: the single place a
// downstream major node (N03/N05/N06/N08) should look to obtain a migrated test
// database and a schema-valid minimal Project/Shot, instead of re-deriving them.
//
// These helpers only arrange state through the N02-02 connection factory and the
// N02-03/N02-05 read primitives. They never write canonical Project state
// directly: that is the N02-06 Command API's job (node §8).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { ProjectEntity, ShotEntity } from "@motion/core";
import {
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

/** Canonical content hash of the fixture asset: `sha256:aaaa…` (64 hex). */
export const FIXTURE_ASSET_HASH = `sha256:${"a".repeat(64)}`;

/** Project id returned by {@link buildMinimalProjectInput}. */
export const FIXTURE_PROJECT_ID = "fixture-project";

/** Frame-domain composition shared by the minimal fixtures. */
export const FIXTURE_COMPOSITION = {
  width: 1920,
  height: 1080,
  fps: 30,
  durationInFrames: 90,
} as const;

/**
 * Opens a throwaway SQLite store in a unique temp directory and applies the full
 * N02-02 migration set. A file (not `:memory:`) is used so the store runs under
 * the production WAL configuration. Dispose with
 * {@link disposeTestDbConnection}.
 */
export function createTestDbConnection(): ProjectStoreConnection {
  const dir = mkdtempSync(join(tmpdir(), "motion-n02-07-"));
  const connection = openProjectStore(join(dir, "store.sqlite"));
  runMigrations(connection);
  return connection;
}

/**
 * Closes `connection` and deletes the temp directory created by
 * {@link createTestDbConnection}. Only valid for connections returned by that
 * factory.
 */
export function disposeTestDbConnection(connection: ProjectStoreConnection): void {
  const dir = dirname(connection.dbPath);
  connection.close();
  rmSync(dir, { recursive: true, force: true });
}

/**
 * A minimal legal `project.schema.json` document (`ProjectEntity`), including the
 * one registered asset that {@link buildMinimalShotInput} references. It is
 * assignable to `createProject`'s `CreateProjectInput`, so it can be passed to
 * the N02-06 Command API unchanged.
 */
export function buildMinimalProjectInput(): ProjectEntity {
  return {
    schemaVersion: "0.1",
    id: FIXTURE_PROJECT_ID,
    composition: { ...FIXTURE_COMPOSITION },
    seed: 42,
    assets: [{ id: FIXTURE_ASSET_HASH, kind: "image", uri: "file:///fixture-asset.png" }],
    shots: [],
  };
}

/**
 * A minimal legal `shot.schema.json` document (`ShotEntity`): the simplest
 * RendererBinding whose document ref is {@link FIXTURE_ASSET_HASH} (so an
 * `asset → shot` provenance edge is recorded by N02-06) and exactly one
 * AcceptanceRef. `projectId` seeds the shot id; the caller adds `projectId` when
 * invoking `createShot`.
 */
export function buildMinimalShotInput(projectId: string): ShotEntity {
  return {
    id: `${projectId}:shot-1`,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: {
      rendererId: "remotion",
      document: { kind: "native-composition", ref: FIXTURE_ASSET_HASH },
    },
    acceptance: [{ specId: "deterministic" }],
  };
}
