// FP01-session-identity-tool-surface-procedure — §10 real gateway integration
// tests: a real migrated project store plus the real Core Agent Facade behind
// the N08-02 `callTool` entry point, exercising the ACR-FACTORY-FP01-001 §6.1
// session admission on every ordinary-session tool path.
//
// These are genuine end-to-end results (no mock facade, no injected harness
// seam): every rejection is produced by the production admission check reading
// real `project_heads`/`shots` rows, and every "state unchanged" assertion
// compares raw store rows before and after.
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createAgentFacade,
  createProjectCommandApi,
  resolveRendererAdapter,
  type AgentFacade,
  type ArtifactProbePort,
  type ContentHash,
  type ExportInvoker,
  type ProjectCommandApi,
  type RendererAdapter,
  type SessionContext,
} from "@motion/core";
import { getProjectHead, sha256Prefixed, type ProjectStoreConnection } from "@motion/project-store";
import {
  buildMinimalProjectInput,
  createTestDbConnection,
  disposeTestDbConnection,
  FIXTURE_COMPOSITION,
  FIXTURE_PROJECT_ID,
} from "@motion/test-support";

import { TOOL_SURFACE_SIZE } from "../../tools/contract.js";
import { TOOL_NAMES } from "../../tools/registry.js";
import { modelVisibleToolsListResponse } from "../../tools/visibility.js";
import { callTool } from "./invoke.js";

/** A second, independent tenant/identity used to prove no cross-write. */
const OTHER_PROJECT_ID = "other-project";

const RENDERER_VERSION = "test-1.0.0";

const remotionAdapter: RendererAdapter = resolveRendererAdapter({
  rendererId: "remotion",
  rendererVersion: RENDERER_VERSION,
  capabilities: { still: true, range: true, video: false },
  async renderStill(frame: number) {
    return {
      rendererId: "remotion",
      rendererVersion: RENDERER_VERSION,
      preview_mode: "same_pipeline_lowq",
      reference_eligible: true,
      diagnostics: [],
      kind: "still",
      frame,
      contentHash: sha256Prefixed(`still:${frame}`) as ContentHash,
      format: "png",
    };
  },
  async renderRange(startFrame: number, endFrame: number) {
    return {
      rendererId: "remotion",
      rendererVersion: RENDERER_VERSION,
      preview_mode: "same_pipeline_lowq",
      reference_eligible: true,
      diagnostics: [],
      kind: "frames",
      startFrame,
      endFrame,
      frames: [],
    };
  },
});

const unusedExport: ExportInvoker = async () => {
  throw new Error("export is not expected in this session-admission test");
};

const unusedProbe: ArtifactProbePort = async () => {
  throw new Error("artifact probe is not expected in this session-admission test");
};

let connection: ProjectStoreConnection;
let api: ProjectCommandApi;
let facade: AgentFacade;

function headOf(projectId: string): string {
  const head = getProjectHead(connection, projectId);
  return head === null ? "" : head.revisionId;
}

function ctxFor(projectId: string): SessionContext {
  return { projectId, headRevisionId: headOf(projectId) };
}

/** Run a prepared read and return the raw rows (no projection, no coercion). */
function rowsOf(sql: string, ...params: readonly (string | number)[]): readonly unknown[] {
  return connection.db.prepare(sql).all(...params) as unknown as readonly unknown[];
}

/**
 * Full-row store snapshot for before/after comparisons.
 *
 * FP01-FIX-01 finding B: the earlier snapshot compared only shot *ids*, so it
 * could not see a mutation of any other column and would silently pass a
 * failure that changed a row. This snapshot dumps every business column of the
 * project's mutable tables (all `shots` columns, `renderer_bindings`,
 * `capability_invocations`, `acceptance_refs`, `shot_acceptance_refs`,
 * `escape_hatches`, `project_revisions`, `project_heads`, `assets`) so a
 * rejection that changes *anything* is detected. It is deterministic: every
 * query fixes both the column list and the ORDER BY.
 */
function storeSnapshot(projectId: string): string {
  const shots = rowsOf(
    `SELECT id, project_id, order_index, start_frame, duration_frames FROM shots
      WHERE project_id = ? ORDER BY id`,
    projectId,
  );
  const rendererBindings = rowsOf(
    `SELECT b.shot_id, b.renderer_id, b.document_kind, b.document_ref, b.deterministic_json
       FROM renderer_bindings AS b JOIN shots AS s ON s.id = b.shot_id
      WHERE s.project_id = ? ORDER BY b.shot_id`,
    projectId,
  );
  const capabilityInvocations = rowsOf(
    `SELECT c.id, c.shot_id, c.capability_id, c.version, c.params_json, c.target, c.time_json, c.seed
       FROM capability_invocations AS c JOIN shots AS s ON s.id = c.shot_id
      WHERE s.project_id = ? ORDER BY c.id`,
    projectId,
  );
  const acceptanceRefs = rowsOf(
    `SELECT a.id, a.shot_id, a.spec_id, a.params_json
       FROM acceptance_refs AS a JOIN shots AS s ON s.id = a.shot_id
      WHERE s.project_id = ? ORDER BY a.id`,
    projectId,
  );
  const shotAcceptanceRefs = rowsOf(
    `SELECT r.shot_id, r.acceptance_ref_id, r.position
       FROM shot_acceptance_refs AS r JOIN shots AS s ON s.id = r.shot_id
      WHERE s.project_id = ? ORDER BY r.shot_id, r.position`,
    projectId,
  );
  const escapeHatches = rowsOf(
    `SELECT e.shot_id, e.renderer_id, e.document_ref
       FROM escape_hatches AS e JOIN shots AS s ON s.id = e.shot_id
      WHERE s.project_id = ? ORDER BY e.shot_id`,
    projectId,
  );
  const revisions = rowsOf(
    `SELECT revision_id, project_id, parent_revision_id, snapshot_json, created_at
       FROM project_revisions WHERE project_id = ? ORDER BY revision_id`,
    projectId,
  );
  const heads = rowsOf(
    `SELECT project_id, revision_id, updated_at FROM project_heads
      WHERE project_id = ? ORDER BY project_id`,
    projectId,
  );
  const assets = rowsOf(
    `SELECT id, project_id, kind, uri, meta_json FROM assets
      WHERE project_id = ? ORDER BY id`,
    projectId,
  );
  return JSON.stringify({
    shots,
    rendererBindings,
    capabilityInvocations,
    acceptanceRefs,
    shotAcceptanceRefs,
    escapeHatches,
    revisions,
    heads,
    assets,
  });
}

beforeEach(async () => {
  connection = createTestDbConnection();
  api = createProjectCommandApi(connection);
  await api.createProject(buildMinimalProjectInput());
  await api.createProject({
    id: OTHER_PROJECT_ID,
    composition: { ...FIXTURE_COMPOSITION },
    seed: 7,
  });
  facade = createAgentFacade({
    connection,
    adapters: [remotionAdapter],
    exportInvoker: unusedExport,
    artifactProbe: unusedProbe,
    outputSpec: { outputPath: join(dirname(connection.dbPath), "out.mp4"), format: "mp4" },
    finalArtifactDirectory: dirname(connection.dbPath),
    toolchainVersion: "test-toolchain",
    now: () => 0,
  });
});

afterEach(() => {
  disposeTestDbConnection(connection);
});

describe("§10 — an unknown project is project-not-found, not unauthenticated", () => {
  it("rejects an unknown project id on every ordinary-session tool path", async () => {
    const unknown: SessionContext = { projectId: "no-such-project", headRevisionId: "" };
    for (const tool of TOOL_NAMES) {
      const outcome = await callTool(facade, unknown, tool, {});
      expect(outcome, tool).toMatchObject({ isError: true, code: "project-not-found" });
    }
  });
});

describe("§10 — a stale claimed head is stale-revision on reads and writes", () => {
  it("rejects every ordinary-session tool path and leaves the store unchanged", async () => {
    const before = headOf(FIXTURE_PROJECT_ID);
    const created = await callTool(
      facade,
      { projectId: FIXTURE_PROJECT_ID, headRevisionId: before },
      "create_shot",
      { durationFrames: 30 },
    );
    expect(created.isError).toBe(false);
    const headAfterWrite = headOf(FIXTURE_PROJECT_ID);
    expect(headAfterWrite).not.toBe(before);
    const snapshot = storeSnapshot(FIXTURE_PROJECT_ID);

    const stale: SessionContext = { projectId: FIXTURE_PROJECT_ID, headRevisionId: before };

    // The four paths §10 names explicitly: a write (create_shot), a write by id
    // (update_shot), and the reads list_shots / find_recipe.
    for (const tool of ["create_shot", "update_shot", "list_shots", "find_recipe"]) {
      const outcome = await callTool(facade, stale, tool, {});
      expect(outcome, tool).toMatchObject({ isError: true, code: "stale-revision" });
      if (outcome.isError) {
        // No read may serve current state labelled with the claimed head: the
        // stale call returns a failure envelope, never a result payload.
        expect("result" in outcome, tool).toBe(false);
      }
    }

    // Every other ordinary-session tool path is rejected identically.
    for (const tool of TOOL_NAMES) {
      const outcome = await callTool(facade, stale, tool, {});
      expect(outcome, tool).toMatchObject({ isError: true, code: "stale-revision" });
    }

    expect(storeSnapshot(FIXTURE_PROJECT_ID)).toBe(snapshot);
    expect(headOf(FIXTURE_PROJECT_ID)).toBe(headAfterWrite);
  });

  it("the Core read path itself refuses a stale listShots (defense in depth)", async () => {
    const before = headOf(FIXTURE_PROJECT_ID);
    await callTool(
      facade,
      { projectId: FIXTURE_PROJECT_ID, headRevisionId: before },
      "create_shot",
      { durationFrames: 30 },
    );
    await expect(
      facade.listShots({ projectId: FIXTURE_PROJECT_ID, headRevisionId: before }),
    ).rejects.toMatchObject({ code: "stale-revision" });
  });
});

describe("§10 — identity failures keep their own codes", () => {
  it("missing or blank identity is unauthenticated; reserved sentinels are anonymous-identity", async () => {
    const head = headOf(FIXTURE_PROJECT_ID);
    const cases: readonly (readonly [SessionContext, string])[] = [
      [{ projectId: "", headRevisionId: head }, "unauthenticated"],
      [{ projectId: "   ", headRevisionId: head }, "unauthenticated"],
      [{ projectId: FIXTURE_PROJECT_ID, headRevisionId: "" }, "unauthenticated"],
      [{ projectId: FIXTURE_PROJECT_ID, headRevisionId: "  " }, "unauthenticated"],
      [{ projectId: "anonymous", headRevisionId: head }, "anonymous-identity"],
      [{ projectId: "default", headRevisionId: head }, "anonymous-identity"],
      [{ projectId: FIXTURE_PROJECT_ID, headRevisionId: "shared" }, "anonymous-identity"],
    ];
    for (const [ctx, code] of cases) {
      const outcome = await callTool(facade, ctx, "list_shots", {});
      expect(outcome, JSON.stringify(ctx)).toMatchObject({ isError: true, code });
    }
  });
});

describe("§10 — two sessions with different identities never cross-write", () => {
  it("keeps each project's shots and head isolated, verified by reading the store", async () => {
    const createdA = await callTool(facade, ctxFor(FIXTURE_PROJECT_ID), "create_shot", {
      durationFrames: 30,
    });
    const createdB = await callTool(facade, ctxFor(OTHER_PROJECT_ID), "create_shot", {
      durationFrames: 30,
    });
    expect(createdA.isError).toBe(false);
    expect(createdB.isError).toBe(false);

    const shotsA = await api.listShots({ projectId: FIXTURE_PROJECT_ID });
    const shotsB = await api.listShots({ projectId: OTHER_PROJECT_ID });
    expect(shotsA.map((shot) => shot.id)).toEqual([`${FIXTURE_PROJECT_ID}:shot-1`]);
    expect(shotsB.map((shot) => shot.id)).toEqual([`${OTHER_PROJECT_ID}:shot-1`]);
    expect(headOf(FIXTURE_PROJECT_ID)).not.toBe(headOf(OTHER_PROJECT_ID));

    const snapshotB = storeSnapshot(OTHER_PROJECT_ID);
    const cross = await callTool(facade, ctxFor(FIXTURE_PROJECT_ID), "update_shot", {
      shotId: `${OTHER_PROJECT_ID}:shot-1`,
      patch: { order: 5 },
    });
    expect(cross).toMatchObject({ isError: true, code: "facade-target-not-found" });
    expect(storeSnapshot(OTHER_PROJECT_ID)).toBe(snapshotB);
  });
});

describe("§10 — every failure leaves project state unchanged", () => {
  it("compares head and shot rows before and after each failure", async () => {
    const snapshotA = storeSnapshot(FIXTURE_PROJECT_ID);
    const snapshotB = storeSnapshot(OTHER_PROJECT_ID);
    const head = headOf(FIXTURE_PROJECT_ID);

    const outcomes = await Promise.all([
      callTool(facade, { projectId: "no-such-project", headRevisionId: "" }, "create_shot", {
        durationFrames: 30,
      }),
      callTool(facade, { projectId: FIXTURE_PROJECT_ID, headRevisionId: "sha256:stale" }, "create_shot", {
        durationFrames: 30,
      }),
      callTool(facade, { projectId: FIXTURE_PROJECT_ID, headRevisionId: "sha256:stale" }, "list_shots", {}),
      callTool(facade, { projectId: FIXTURE_PROJECT_ID, headRevisionId: "sha256:stale" }, "find_recipe", {
        query: "title",
      }),
      callTool(facade, { projectId: "", headRevisionId: head }, "create_shot", { durationFrames: 30 }),
      callTool(facade, { projectId: "shared", headRevisionId: head }, "create_shot", {
        durationFrames: 30,
      }),
    ]);
    for (const outcome of outcomes) {
      expect(outcome.isError).toBe(true);
    }

    expect(storeSnapshot(FIXTURE_PROJECT_ID)).toBe(snapshotA);
    expect(storeSnapshot(OTHER_PROJECT_ID)).toBe(snapshotB);
    expect(getProjectHead(connection, "no-such-project")).toBeNull();
  });
});

describe("§10 — the state snapshot compares full rows, not only ids", () => {
  it("detects a raw column mutation that an id-only snapshot would have missed", async () => {
    const created = await callTool(facade, ctxFor(FIXTURE_PROJECT_ID), "create_shot", {
      durationFrames: 30,
    });
    expect(created.isError).toBe(false);

    const before = storeSnapshot(FIXTURE_PROJECT_ID);
    const row = connection.db
      .prepare("SELECT id, order_index FROM shots WHERE project_id = ? ORDER BY id LIMIT 1")
      .get(FIXTURE_PROJECT_ID) as { id: string; order_index: number } | undefined;
    expect(row).toBeDefined();
    connection.db
      .prepare("UPDATE shots SET order_index = ? WHERE id = ?")
      .run((row?.order_index ?? 0) + 7, row?.id ?? "");

    // The mutation keeps every shot id identical, so the old id-only snapshot
    // would have reported "unchanged"; the full-row snapshot must catch it.
    expect(storeSnapshot(FIXTURE_PROJECT_ID)).not.toBe(before);
  });
});

describe("§10 — the frozen tool surface is unchanged", () => {
  it("tools/list still returns exactly 9 tools and TOOL_SURFACE_SIZE is unchanged", () => {
    expect(TOOL_SURFACE_SIZE).toBe(9);
    expect(TOOL_NAMES).toHaveLength(9);
    expect(modelVisibleToolsListResponse().tools).toHaveLength(9);
  });
});
