// ACR-001 / N02-EXT-01 — CAS + rollback command extension tests.
//
// Acceptance criteria derive from ACR-001 §6 (APPROVED WITH AMENDMENT) and the
// N02-EXT-01 node document §11:
//   * `commitRevisionIfHead` succeeds iff head == expected; otherwise rejects with
//     `stale-revision` and writes nothing.
//   * `setProjectHeadIfHead` is a CAS rollback: it moves the canonical head to a
//     target revision of the same project iff head == expected; otherwise rejects
//     with `stale-revision`; a missing/foreign target is rejected.
//   * The append-only revision chain is never mutated by a rollback.
//   * The four frozen N02-06 commands keep their behavior (regression suite).
//
// Note: a revision id is the hash of the snapshot content only (N02-03), so every
// commit below first mutates project state; committing an unchanged snapshot is a
// content-addressing PRIMARY KEY collision by design, not a CAS outcome.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getLatestRevision,
  getProjectHead,
  getRevision,
  listRevisionHistory,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  RevisionNotFoundError,
  StaleRevisionError,
  createProjectCommandApi,
  type ProjectCommandApi,
} from "../src/index.js";

const PROJECT_ID = "proj-1";
const OTHER_PROJECT_ID = "proj-2";
const SHOT_ID = "shot-1";
const ASSET_HASH = `sha256:${"a".repeat(64)}`;
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };

let tempDir: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;

function headRevisionId(projectId: string): string | null {
  return getProjectHead(connection, projectId)?.revisionId ?? null;
}

async function seedProject(
  id: string = PROJECT_ID,
  seed = 42,
  withAsset = true,
): Promise<void> {
  await api.createProject({
    id,
    composition: COMPOSITION,
    seed,
    ...(withAsset ? { assets: [{ id: ASSET_HASH, kind: "image", uri: "file:///asset.png" }] } : {}),
  });
}

async function addShot(id: string = SHOT_ID, order = 0): Promise<void> {
  await api.createShot({
    projectId: PROJECT_ID,
    id,
    order,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: ASSET_HASH } },
    acceptance: [{ specId: "deterministic" }],
  });
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-ext-01-core-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("N02-EXT-01 command surface", () => {
  it("extends N02-06 §9 with the declared ACR-001/ACR-002 commands, keeping the frozen four", () => {
    expect(Object.keys(api).sort()).toEqual([
      "commitRevision",
      "commitRevisionIfHead",
      "createProject",
      "createShot",
      "listShots",
      "removeShot",
      "setProjectHeadIfHead",
      "updateShot",
    ]);
  });
});

describe("N02-EXT-01 commitRevisionIfHead (CAS commit)", () => {
  it("§11.1: commits when head == expected and advances the head", async () => {
    await seedProject();
    await addShot();
    const r1 = headRevisionId(PROJECT_ID);
    expect(r1).not.toBeNull();

    const committed = await api.commitRevisionIfHead({
      projectId: PROJECT_ID,
      expectedHeadRevisionId: r1 as string,
    });

    expect(committed.parentRevisionId).toBe(r1);
    expect(headRevisionId(PROJECT_ID)).toBe(committed.revisionId);
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(committed.revisionId);
    expect(getRevision(connection, committed.revisionId)).toEqual(committed);
    expect(listRevisionHistory(connection, PROJECT_ID)).toHaveLength(2);
  });

  it("§11.2: rejects with stale-revision and writes nothing when head != expected", async () => {
    await seedProject();
    await addShot();
    const r1 = headRevisionId(PROJECT_ID) as string;

    const advanced = await api.commitRevisionIfHead({
      projectId: PROJECT_ID,
      expectedHeadRevisionId: r1,
    });
    const revCountAfterSuccess = listRevisionHistory(connection, PROJECT_ID).length;

    let caught: unknown;
    try {
      await api.commitRevisionIfHead({ projectId: PROJECT_ID, expectedHeadRevisionId: r1 });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(StaleRevisionError);
    expect((caught as StaleRevisionError).code).toBe("stale-revision");
    expect((caught as StaleRevisionError).expectedRevisionId).toBe(r1);
    expect((caught as StaleRevisionError).actualRevisionId).toBe(advanced.revisionId);

    // No new revision was appended and the head did not move.
    expect(listRevisionHistory(connection, PROJECT_ID)).toHaveLength(revCountAfterSuccess);
    expect(headRevisionId(PROJECT_ID)).toBe(advanced.revisionId);
  });

  it("§11.2: concurrent CAS commits admit exactly one winner", async () => {
    await seedProject();
    await addShot();
    const r1 = headRevisionId(PROJECT_ID) as string;

    const results = await Promise.allSettled([
      api.commitRevisionIfHead({ projectId: PROJECT_ID, expectedHeadRevisionId: r1 }),
      api.commitRevisionIfHead({ projectId: PROJECT_ID, expectedHeadRevisionId: r1 }),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(StaleRevisionError);
    expect(listRevisionHistory(connection, PROJECT_ID)).toHaveLength(2);
  });
});

describe("N02-EXT-01 setProjectHeadIfHead (CAS rollback)", () => {
  it("§11.3: moves the head to the target revision when head == expected", async () => {
    await seedProject();
    await addShot();
    const r1 = headRevisionId(PROJECT_ID) as string;
    const r2 = (
      await api.commitRevisionIfHead({ projectId: PROJECT_ID, expectedHeadRevisionId: r1 })
    ).revisionId;

    const moved = await api.setProjectHeadIfHead({
      projectId: PROJECT_ID,
      expectedHeadRevisionId: r2,
      targetRevisionId: r1,
    });

    expect(moved).toMatchObject({ projectId: PROJECT_ID, revisionId: r1 });
    expect(headRevisionId(PROJECT_ID)).toBe(r1);
    expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(r1);

    // Append-only: rolling the pointer back deletes nothing.
    expect(listRevisionHistory(connection, PROJECT_ID).map((r) => r.revisionId)).toEqual([r2, r1]);

    // A new CAS commit now branches from the rolled-back head. Mutate state so the
    // new snapshot is content-distinct from r2 (else content addressing collides).
    await api.updateShot({ shotId: SHOT_ID, patch: { order: 5 } });
    const r3 = await api.commitRevisionIfHead({
      projectId: PROJECT_ID,
      expectedHeadRevisionId: r1,
    });
    expect(r3.parentRevisionId).toBe(r1);
    expect(headRevisionId(PROJECT_ID)).toBe(r3.revisionId);
  });

  it("§11.4: rejects with stale-revision when head != expected", async () => {
    await seedProject();
    await addShot();
    const r1 = headRevisionId(PROJECT_ID) as string;
    const r2 = (
      await api.commitRevisionIfHead({ projectId: PROJECT_ID, expectedHeadRevisionId: r1 })
    ).revisionId;

    // Move head to r1, then attempt a rollback that still expects r2.
    await api.setProjectHeadIfHead({
      projectId: PROJECT_ID,
      expectedHeadRevisionId: r2,
      targetRevisionId: r1,
    });

    let caught: unknown;
    try {
      await api.setProjectHeadIfHead({
        projectId: PROJECT_ID,
        expectedHeadRevisionId: r2,
        targetRevisionId: r1,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(StaleRevisionError);
    expect((caught as StaleRevisionError).code).toBe("stale-revision");
    expect(headRevisionId(PROJECT_ID)).toBe(r1);
  });

  it("§11.5: rejects a target revision that does not exist in the project", async () => {
    await seedProject();
    const r1 = headRevisionId(PROJECT_ID) as string;

    let caught: unknown;
    try {
      await api.setProjectHeadIfHead({
        projectId: PROJECT_ID,
        expectedHeadRevisionId: r1,
        targetRevisionId: `sha256:${"f".repeat(64)}`,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(RevisionNotFoundError);
    expect((caught as RevisionNotFoundError).code).toBe("revision_not_found");
    expect(headRevisionId(PROJECT_ID)).toBe(r1);
  });

  it("§11.5: rejects a target revision owned by another project", async () => {
    await seedProject(PROJECT_ID, 42);
    await seedProject(OTHER_PROJECT_ID, 7, false);
    const r1 = headRevisionId(PROJECT_ID) as string;
    const otherHead = headRevisionId(OTHER_PROJECT_ID) as string;

    await expect(
      api.setProjectHeadIfHead({
        projectId: PROJECT_ID,
        expectedHeadRevisionId: r1,
        targetRevisionId: otherHead,
      }),
    ).rejects.toBeInstanceOf(RevisionNotFoundError);

    expect(headRevisionId(PROJECT_ID)).toBe(r1);
  });
});
