// FP50-FIX-02 Part A (docs/construction/VM-FACTORY-001/FP50-FIX-02-update-shot-noop-revision-collision.md):
// a mutating call whose resulting project snapshot equals the CURRENT head is an
// idempotent no-op that returns the existing head id (no raw SQLite error, no new
// revision row). Part B (a revert to an EARLIER, non-head revision) is open until
// its ACR is approved: it stays a recorded known-failing item (`it.fails`).
// Real SQLite store, real facade; only the host ports are injected.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getProjectHead } from "@motion/project-store";
import { StaleRevisionError } from "@motion/core";

import { createRig, type Rig } from "../fp51-fix-02/fixtures.js";

let rig: Rig;

beforeEach(async () => {
  rig = await createRig();
});

afterEach(() => {
  rig.dispose();
});

function countRevisions(): number {
  const row = rig.connection.db
    .prepare("SELECT COUNT(*) AS n FROM project_revisions WHERE project_id = ?")
    .get(rig.ctx.projectId) as unknown as { n: number };
  return row.n;
}

function headId(): string | undefined {
  return getProjectHead(rig.connection, rig.ctx.projectId)?.revisionId;
}

describe("FP50-FIX-02 Part A — no-op writes are idempotent", () => {
  it("N1 update_shot with a patch that changes nothing returns the existing head and appends no revision", async () => {
    const { shotId } = await rig.seedShot(60);
    const before = (await rig.facade.listShots(rig.ctx)).shots.find((s) => s.id === shotId)!;
    const headBefore = rig.ctx.headRevisionId;
    const revisionsBefore = countRevisions();

    const result = await rig.facade.updateShot(rig.ctx, {
      shotId,
      patch: { time: { ...before.time } },
    });

    expect(result.removed).toBe(false);
    expect(result.headRevisionId).toBe(headBefore);
    expect(headId()).toBe(headBefore);
    expect(countRevisions()).toBe(revisionsBefore);
    expect(result.shot).toEqual(before);
  });

  it("N2 the same no-op patch twice in a row stays a no-op both times", async () => {
    const { shotId } = await rig.seedShot(60);
    const before = (await rig.facade.listShots(rig.ctx)).shots.find((s) => s.id === shotId)!;
    const headBefore = rig.ctx.headRevisionId;
    const revisionsBefore = countRevisions();

    const first = await rig.facade.updateShot(rig.ctx, { shotId, patch: { time: { ...before.time } } });
    const second = await rig.facade.updateShot(rig.ctx, { shotId, patch: { time: { ...before.time } } });

    expect(first.headRevisionId).toBe(headBefore);
    expect(second.headRevisionId).toBe(headBefore);
    expect(countRevisions()).toBe(revisionsBefore);
  });

  it("N3 a patch with the same values in a different key order is a no-op", async () => {
    const { shotId } = await rig.seedShot(60);
    const before = (await rig.facade.listShots(rig.ctx)).shots.find((s) => s.id === shotId)!;
    const headBefore = rig.ctx.headRevisionId;
    const revisionsBefore = countRevisions();
    const reversed = Object.fromEntries(Object.entries(before.time).reverse());

    const result = await rig.facade.updateShot(rig.ctx, {
      shotId,
      patch: { time: reversed as typeof before.time },
    });

    expect(result.headRevisionId).toBe(headBefore);
    expect(countRevisions()).toBe(revisionsBefore);
  });

  it("N4 camera_move twice with identical params: the first appends a revision, the second is a no-op", async () => {
    const { shotId } = await rig.seedShot(60);
    const first = await rig.facade.cameraMove(rig.ctx, { shotId, direction: "push", durationFrames: 30 });
    expect(first.headRevisionId).not.toBe(rig.ctx.headRevisionId);
    rig.ctx = { projectId: rig.ctx.projectId, headRevisionId: first.headRevisionId };
    const revisionsAfterFirst = countRevisions();

    const second = await rig.facade.cameraMove(rig.ctx, { shotId, direction: "push", durationFrames: 30 });

    expect(second.headRevisionId).toBe(first.headRevisionId);
    expect(headId()).toBe(first.headRevisionId);
    expect(countRevisions()).toBe(revisionsAfterFirst);
    expect(second.shot).toEqual(first.shot);
  });

  it("N5 transition twice with identical params: the second is a no-op", async () => {
    const { shotId } = await rig.seedShot(60);
    const first = await rig.facade.transition(rig.ctx, { shotId, kind: "fade", durationFrames: 12 });
    rig.ctx = { projectId: rig.ctx.projectId, headRevisionId: first.headRevisionId };
    const revisionsAfterFirst = countRevisions();

    const second = await rig.facade.transition(rig.ctx, { shotId, kind: "fade", durationFrames: 12 });

    expect(second.headRevisionId).toBe(first.headRevisionId);
    expect(countRevisions()).toBe(revisionsAfterFirst);
  });

  it("N6 a real change after a no-op still appends a revision whose parent is the unchanged head", async () => {
    const { shotId } = await rig.seedShot(60);
    const before = (await rig.facade.listShots(rig.ctx)).shots.find((s) => s.id === shotId)!;
    const headBefore = rig.ctx.headRevisionId;
    await rig.facade.updateShot(rig.ctx, { shotId, patch: { time: { ...before.time } } });
    const revisionsBefore = countRevisions();

    const changed = await rig.facade.updateShot(rig.ctx, {
      shotId,
      patch: { time: { ...before.time, durationInFrames: 61 } },
    });

    expect(changed.headRevisionId).not.toBe(headBefore);
    expect(headId()).toBe(changed.headRevisionId);
    expect(countRevisions()).toBe(revisionsBefore + 1);
    const parent = rig.connection.db
      .prepare("SELECT parent_revision_id AS p FROM project_revisions WHERE revision_id = ?")
      .get(changed.headRevisionId) as unknown as { p: string | null };
    expect(parent.p).toBe(headBefore);
  });

  it("N7 the CAS head check still rejects a stale session on a would-be no-op", async () => {
    const { shotId } = await rig.seedShot(60);
    const before = (await rig.facade.listShots(rig.ctx)).shots.find((s) => s.id === shotId)!;
    const staleCtx = { ...rig.ctx };
    const changed = await rig.facade.updateShot(rig.ctx, {
      shotId,
      patch: { time: { ...before.time, durationInFrames: 61 } },
    });
    expect(changed.headRevisionId).not.toBe(staleCtx.headRevisionId);
    const revisionsBefore = countRevisions();

    await expect(
      rig.facade.updateShot(staleCtx, { shotId, patch: { time: { ...before.time } } }),
    ).rejects.toBeInstanceOf(StaleRevisionError);
    expect(countRevisions()).toBe(revisionsBefore);
    expect(headId()).toBe(changed.headRevisionId);
  });

  it("N8 a real database error is not swallowed: only the no-op is special-cased", async () => {
    const { shotId } = await rig.seedShot(60);
    // A revision-table failure that is NOT the no-op case still propagates.
    rig.connection.db.exec("CREATE TRIGGER fp50fix02_block BEFORE INSERT ON project_revisions BEGIN SELECT RAISE(ABORT, 'fp50fix02 injected failure'); END;");
    await expect(
      rig.facade.updateShot(rig.ctx, { shotId, patch: { time: { startFrame: 0, durationInFrames: 61 } } }),
    ).rejects.toThrow(/fp50fix02 injected failure/);
  });
});

describe("FP50-FIX-02 Part B — recorded as open (ACR-FACTORY-FP50-FIX-02-001, PROPOSED)", () => {
  // R4: a revert to the content of an EARLIER, non-head revision. Desired
  // behaviour (to be specified by the ACR): no raw SQLite error escapes and the
  // live Shot state matches the project head. Today the call throws the raw
  // UNIQUE error and the Shot write persists while the head stays behind.
  // `it.fails` passes while the defect exists and turns red when a Part B fix
  // lands, forcing a conscious change to a plain `it`. Part A must not hide it.
  it.fails("R4 a revert to an earlier revision's content throws no raw error and leaves live state equal to the head", async () => {
    const { shotId } = await rig.seedShot(60);
    const shot0 = (await rig.facade.listShots(rig.ctx)).shots.find((s) => s.id === shotId)!;
    const toB = await rig.facade.updateShot(rig.ctx, {
      shotId,
      patch: { time: { ...shot0.time, durationInFrames: 61 } },
    });
    rig.ctx = { projectId: rig.ctx.projectId, headRevisionId: toB.headRevisionId };

    await rig.facade.updateShot(rig.ctx, { shotId, patch: { time: { ...shot0.time } } });

    const live = (await rig.facade.listShots({ ...rig.ctx, headRevisionId: headId()! })).shots.find(
      (s) => s.id === shotId,
    )!;
    const snapshotJson = rig.connection.db
      .prepare("SELECT snapshot_json AS s FROM project_revisions WHERE revision_id = ?")
      .get(headId()!) as unknown as { s: string };
    const inHead = (JSON.parse(snapshotJson.s) as { shots: { id: string; time: { durationInFrames: number } }[] }).shots.find(
      (s) => s.id === shotId,
    )!;
    expect(live.time.durationInFrames).toBe(inHead.time.durationInFrames);
  });
});
