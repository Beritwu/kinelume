// N02-06-FIX-03 — `commitRevision` parent-revision project-scope guard.
//
// Finding (single technical fact): the N02-03 `parent_revision_id` column is a
// global foreign key that does not constrain the parent to the same project, and
// N02-03's `insertRevision` is a frozen low-level primitive that (by its node §8)
// must not add validation. The command layer is the sole legitimate revision
// appender, so it must enforce the invariant: a non-null parent link must
// reference an existing revision that belongs to the same project. Otherwise a
// cross-project parent makes `listRevisionHistory` silently truncate the chain.
//
// This file lives under `packages/core/test/`; the frozen root
// `vitest.config.ts` discovers `packages/*/test/**/*.test.ts`.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  insertRevision,
  listRevisionHistory,
  openProjectStore,
  runMigrations,
  type ProjectSnapshot,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  CommandValidationError,
  createProjectCommandApi,
  type ProjectCommandApi,
} from "../src/index.js";

const PROJECT_A = "proj-a";
const PROJECT_B = "proj-b";
const DOC_REF = `sha256:${"c".repeat(64)}`;
const COMPOSITION = { width: 320, height: 240, fps: 24, durationInFrames: 12 };

let tempDir: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;

function countRevisions(): number {
  const row = connection.db
    .prepare("SELECT COUNT(*) AS n FROM project_revisions")
    .get() as unknown as { n: number };
  return row.n;
}

function foreignSnapshot(projectId: string, seed: number): ProjectSnapshot {
  return {
    schemaVersion: "0.1",
    id: projectId,
    composition: COMPOSITION,
    seed,
    assets: [],
    shots: [],
  } as unknown as ProjectSnapshot;
}

async function seedProjects(): Promise<{ bTip: string }> {
  await api.createProject({ id: PROJECT_A, composition: COMPOSITION, seed: 1 });
  await api.createProject({ id: PROJECT_B, composition: COMPOSITION, seed: 2 });
  const bTip = listRevisionHistory(connection, PROJECT_B)[0];
  if (!bTip) {
    throw new Error("expected project B to have a first revision");
  }
  return { bTip: bTip.revisionId };
}

async function addShot(): Promise<void> {
  await api.createShot({
    projectId: PROJECT_A,
    id: "shot-a",
    order: 0,
    time: { startFrame: 0, durationInFrames: 12 },
    renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: DOC_REF } },
    acceptance: [],
  });
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-06-fix-03-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("N02-06-FIX-03 commitRevision parent-project guard", () => {
  it("baseline fact: the low-level primitive accepts a cross-project parent and the chain silently truncates", async () => {
    const { bTip } = await seedProjects();

    // N02-03's frozen `insertRevision` does not constrain the parent to the same
    // project: this write succeeds on the baseline.
    insertRevision(connection, {
      projectId: PROJECT_A,
      snapshot: foreignSnapshot(PROJECT_A, 999),
      parentRevisionId: bTip,
    });

    // `listRevisionHistory` filters rows by project, so the cross-project parent
    // is absent from project A's map and the walk stops: the chain is silently
    // truncated (project A's root is unreachable).
    const history = listRevisionHistory(connection, PROJECT_A);
    expect(history).toHaveLength(1);
    expect(history[0]?.parentRevisionId).toBe(bTip);
  });

  it("rejects commitRevision when a project revision links to another project's revision", async () => {
    const { bTip } = await seedProjects();

    insertRevision(connection, {
      projectId: PROJECT_A,
      snapshot: foreignSnapshot(PROJECT_A, 999),
      parentRevisionId: bTip,
    });

    // Change project A's state so the next snapshot differs from every existing
    // revision hash (content addressing would otherwise collide).
    await addShot();

    const before = countRevisions();
    await expect(api.commitRevision({ projectId: PROJECT_A })).rejects.toBeInstanceOf(
      CommandValidationError,
    );
    expect(countRevisions()).toBe(before);
  });

  it("still commits normally when every parent link stays within the project", async () => {
    await api.createProject({ id: PROJECT_A, composition: COMPOSITION, seed: 1 });
    await addShot();

    const tip = listRevisionHistory(connection, PROJECT_A)[0];
    expect(tip).toBeDefined();

    const committed = await api.commitRevision({ projectId: PROJECT_A });
    expect(committed.parentRevisionId).toBe(tip?.revisionId);
    expect(listRevisionHistory(connection, PROJECT_A)).toHaveLength(2);
  });
});
