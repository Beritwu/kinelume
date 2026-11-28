// N09-07-identity-enforcement-sessions — I-8 security regression tests.
//
// Node doc docs/construction/N09-security-hardening/N09-07-identity-enforcement-sessions.md
// §10 Test 1/2/3 + §11 AC1/AC2/AC3. These tests make the identity boundary
// executable: (1) a missing or reserved identity is rejected, never merged into a
// shared bucket; (2) two identities are isolated — A cannot read or modify B's
// Project/Shot; (3) identity is validated at the data layer (the Core facade /
// command layer) for both CAS reads and writes, not only at the gateway.
//
// They drive a real migrated store + real Core Agent Facade (the same seam the
// N08-02/N08-06 integration suites use), so a pass is a genuine end-to-end
// identity-isolation result, not a mock assertion.
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  RevisionNotFoundError,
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
import { getProjectHead, getRevision, type ProjectStoreConnection } from "@motion/project-store";
import {
  FIXTURE_COMPOSITION,
  FIXTURE_PROJECT_ID,
  buildMinimalProjectInput,
  createTestDbConnection,
  disposeTestDbConnection,
} from "@motion/test-support";

import { callTool } from "../gateway/translate/invoke.js";
import { assertSessionKey, createSessionProjection } from "../gateway/session/projection.js";
import { assertAuthenticatedGatewayCall } from "./network-binding.js";
import {
  RESERVED_IDENTITY_KEYS,
  assertExplicitGatewayIdentity,
  assertExplicitIdentity,
  isReservedIdentity,
} from "./identity-enforcement.js";

/** A second, independent tenant/identity used to prove cross-identity isolation. */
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
      contentHash: `sha256:${"c".repeat(64)}` as ContentHash,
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
  throw new Error("export is not expected in this identity-isolation test");
};

const unusedProbe: ArtifactProbePort = async () => {
  throw new Error("artifact probe is not expected in this identity-isolation test");
};

let connection: ProjectStoreConnection;
let api: ProjectCommandApi;
let facade: AgentFacade;

function headRevisionIdOf(projectId: string): string {
  const head = getProjectHead(connection, projectId);
  return head === null ? "" : head.revisionId;
}

function ctxFor(projectId: string): SessionContext {
  return { projectId, headRevisionId: headRevisionIdOf(projectId) };
}

async function createShotAs(projectId: string): Promise<string> {
  const outcome = await callTool(facade, ctxFor(projectId), "create_shot", { durationFrames: 30 });
  if (outcome.isError) {
    throw new Error(`create_shot as ${projectId} failed: ${outcome.code} ${outcome.message}`);
  }
  return (outcome.result as { shot: { id: string } }).shot.id;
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

describe("§10 Test 1 / AC1 — a missing or invalid identity is rejected, never shared", () => {
  it("N09-03 auth rejects a blank projectId or headRevisionId before dispatch (I-5)", () => {
    expect(() => assertAuthenticatedGatewayCall({ projectId: "", headRevisionId: "r" })).toThrow(
      /authenticated/,
    );
    expect(() =>
      assertAuthenticatedGatewayCall({ projectId: "p", headRevisionId: "   " }),
    ).toThrow(/authenticated/);
  });

  it("the reserved-identity guard rejects every shared/anonymous sentinel (I-8)", () => {
    expect(RESERVED_IDENTITY_KEYS).toEqual(
      expect.arrayContaining(["", "anonymous", "default", "shared"]),
    );
    for (const sentinel of ["anonymous", "DEFAULT", " shared ", "Shared"]) {
      expect(isReservedIdentity(sentinel)).toBe(true);
      expect(() => assertExplicitIdentity("projectId", sentinel)).toThrow(/shared anonymous/);
      expect(() => assertExplicitIdentity("headRevisionId", sentinel)).toThrow(/shared anonymous/);
    }
    expect(isReservedIdentity("fixture-project")).toBe(false);
    expect(() =>
      assertExplicitGatewayIdentity({ projectId: FIXTURE_PROJECT_ID, headRevisionId: "sha256:h" }),
    ).not.toThrow();
  });

  it("callTool fails closed with unauthenticated/anonymous-identity before any facade call", async () => {
    const empty = await callTool(facade, { projectId: "", headRevisionId: "" }, "list_shots", {});
    expect(empty.isError).toBe(true);
    if (empty.isError) expect(empty.code).toBe("unauthenticated");

    const blankHead = await callTool(
      facade,
      { projectId: FIXTURE_PROJECT_ID, headRevisionId: "  " },
      "list_shots",
      {},
    );
    expect(blankHead.isError).toBe(true);
    if (blankHead.isError) expect(blankHead.code).toBe("unauthenticated");

    const anonymous = await callTool(
      facade,
      { projectId: "anonymous", headRevisionId: "sha256:h" },
      "list_shots",
      {},
    );
    expect(anonymous.isError).toBe(true);
    if (anonymous.isError) expect(anonymous.code).toBe("anonymous-identity");
  });

  it("the S layer rejects a reserved session key, so no session shares a bucket (R-S3)", () => {
    for (const key of RESERVED_IDENTITY_KEYS) {
      expect(() => assertSessionKey(key)).toThrow();
    }
    expect(() =>
      createSessionProjection({
        sessionKey: "anonymous",
        projectRef: { projectId: FIXTURE_PROJECT_ID, headRevisionId: "sha256:h" },
        readonlyProjection: { shots: [] },
      }),
    ).toThrow(/session key/);
  });
});

describe("§10 Test 2 / AC2 — identity A cannot read or modify identity B's data", () => {
  it("list_shots returns only the caller's project shots (no cross-identity leak)", async () => {
    const aShotId = await createShotAs(FIXTURE_PROJECT_ID);
    const bShotId = await createShotAs(OTHER_PROJECT_ID);
    expect(aShotId).toBe(`${FIXTURE_PROJECT_ID}:shot-1`);
    expect(bShotId).toBe(`${OTHER_PROJECT_ID}:shot-1`);

    const listedA = await callTool(facade, ctxFor(FIXTURE_PROJECT_ID), "list_shots", {});
    expect(listedA.isError).toBe(false);
    if (!listedA.isError) {
      const ids = (listedA.result as { shots: { id: string }[] }).shots.map((shot) => shot.id);
      expect(ids).toEqual([aShotId]);
      expect(ids).not.toContain(bShotId);
    }

    // The data layer (command API) is scoped too: B's own read returns B's shot.
    const listedB = await api.listShots({ projectId: OTHER_PROJECT_ID });
    expect(listedB.map((shot) => shot.id)).toEqual([bShotId]);
  });

  it("identity A cannot modify identity B's shot through update_shot", async () => {
    const bShotId = await createShotAs(OTHER_PROJECT_ID);
    const cross = await callTool(facade, ctxFor(FIXTURE_PROJECT_ID), "update_shot", {
      shotId: bShotId,
      patch: { order: 5 },
    });
    expect(cross.isError).toBe(true);
    if (cross.isError) expect(cross.code).toBe("facade-target-not-found");
  });

  it("identity A cannot render identity B's shot", async () => {
    const bShotId = await createShotAs(OTHER_PROJECT_ID);
    const cross = await callTool(facade, ctxFor(FIXTURE_PROJECT_ID), "render", {
      targetRef: `shot:${bShotId}`,
      mode: "preview",
    });
    expect(cross.isError).toBe(true);
    if (cross.isError) expect(cross.code).toBe("facade-target-not-found");
  });
});

describe("§10 Test 3 / AC3 — identity is validated at the data layer (CAS reads + writes)", () => {
  it("a cross-identity rollback target is rejected, even though the revision exists globally", async () => {
    await createShotAs(OTHER_PROJECT_ID);
    const bRevisionId = headRevisionIdOf(OTHER_PROJECT_ID);
    const aHead = headRevisionIdOf(FIXTURE_PROJECT_ID);

    // The content-addressed revision is globally readable by hash...
    expect(getRevision(connection, bRevisionId)).not.toBeNull();
    expect(getRevision(connection, bRevisionId)?.projectId).toBe(OTHER_PROJECT_ID);

    // ...but the command layer validates ownership: A may not point its head at B.
    await expect(
      api.setProjectHeadIfHead({
        projectId: FIXTURE_PROJECT_ID,
        expectedHeadRevisionId: aHead,
        targetRevisionId: bRevisionId,
      }),
    ).rejects.toBeInstanceOf(RevisionNotFoundError);

    // The rejected CAS left A's head untouched.
    expect(headRevisionIdOf(FIXTURE_PROJECT_ID)).toBe(aHead);
  });

  it("a stale session is rejected with stale-revision before any write", async () => {
    // Updated by FP01 (ACR-FACTORY-FP01-001 §6.1) with recorded rationale: the
    // gateway admission now rejects a claimed head that differs from stored
    // truth before dispatch, and Core's CAS (`assertHead`) still enforces the
    // same condition at the data layer. Both carry the one code
    // `stale-revision`; this asserts the observable outcome, not the layer.
    const stale: SessionContext = { projectId: FIXTURE_PROJECT_ID, headRevisionId: "sha256:stale" };
    const outcome = await callTool(facade, stale, "create_shot", { durationFrames: 30 });
    expect(outcome.isError).toBe(true);
    if (outcome.isError) expect(outcome.code).toBe("stale-revision");
  });

  it("listShots requires a project identity and rejects an unknown one", async () => {
    await expect(api.listShots({ projectId: "no-such-project" })).rejects.toThrow(/no project/);
  });
});
