// FP51-FIX-01 part A §10 test 3: an `artifact:` target resolves the shot that
// produced it through the persisted export receipt, or fails typed. Real SQLite
// store, real facade; only the host ports (probe and measurement) are injected.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getProjectHead,
  openProjectStore,
  recordEdge,
  runMigrations,
  sha256Prefixed,
  type ProjectStoreConnection,
} from "@motion/project-store";
import type { DeliveryArtifactFacts, DeliveryExpectedSpec } from "@motion/verifier";
import {
  ArtifactProducerUnresolvedError,
  createAgentFacade,
  createProjectCommandApi,
  resolveRendererAdapter,
  type AgentFacade,
  type ArtifactProbePort,
  type ExportInvoker,
  type MeasureShotArtifactPort,
  type SessionContext,
} from "@motion/core";

const PROJECT_ID = "proj-fp51fix-a";
const COMPOSITION = { width: 1280, height: 720, fps: 30, durationInFrames: 90 };

let tempDir: string;
let artifactDir: string;
let connection: ProjectStoreConnection;
let facade: AgentFacade;
let ctx: SessionContext;

function adapter(): ReturnType<typeof resolveRendererAdapter> {
  return resolveRendererAdapter({
    rendererId: "remotion",
    rendererVersion: "test-1.0.0",
    capabilities: { still: true, range: true, video: false },
    async renderStill() {
      throw new Error("part A tests never render");
    },
    async renderRange() {
      throw new Error("part A tests never render");
    },
  });
}

const exportInvoker: ExportInvoker = async () => {
  throw new Error("part A tests never export");
};

function matchingFacts(spec: DeliveryExpectedSpec): DeliveryArtifactFacts {
  return {
    width: spec.width,
    height: spec.height,
    frameRate: spec.frameRate,
    frameCount: spec.frameCount,
    video: spec.video,
    audioTracks: spec.audio.required ? [{ codec: "aac" }] : [],
    durationSeconds: spec.durationSeconds,
    videoDurationSeconds: spec.durationSeconds,
    audioDurationSeconds: spec.audio.required ? spec.durationSeconds : null,
    integrity: { readable: true, sizeBytes: 123, contentHash: sha256Prefixed("a") },
    loudnessLufs: null,
    truePeakDbtp: null,
    silenceSegments: null,
    blackSegments: null,
    maskingWarnings: null,
  };
}

/** A probe that reports exactly the spec it was asked to judge. */
function specProbe(casRef = sha256Prefixed("artifact-file")): ArtifactProbePort {
  return async (request) => ({
    renderedArtifactRef: { casRef },
    facts: matchingFacts(request.expectedSpec),
  });
}

function failingProbe(): ArtifactProbePort {
  return async () => {
    throw new Error("the probe must not run when the artifact producer is unresolved");
  };
}

function makeFacade(probe: ArtifactProbePort, measure?: MeasureShotArtifactPort): AgentFacade {
  return createAgentFacade({
    connection,
    adapters: [adapter()],
    exportInvoker,
    outputSpec: { outputPath: join(artifactDir, "out.mp4"), format: "mp4" },
    finalArtifactDirectory: artifactDir,
    toolchainVersion: "node-test/toolchain",
    artifactProbe: probe,
    ...(measure !== undefined ? { measureShotArtifact: measure } : {}),
    now: () => 0,
  });
}

async function seedShot(durationFrames: number): Promise<{ shotId: string; revisionId: string }> {
  const created = await facade.createShot(ctx, { durationFrames });
  ctx = { projectId: PROJECT_ID, headRevisionId: created.headRevisionId };
  return { shotId: created.shot.id, revisionId: created.headRevisionId };
}

function recordReceipt(
  finalArtifactId: string,
  producing: readonly { readonly shotId: string; readonly revisionId: string }[],
): void {
  const recordedAt = "2026-10-20T00:00:00.000Z";
  const renderJobId = `render-job:${finalArtifactId}`;
  const compositionId = `composition:${finalArtifactId}`;
  const baseRevisionId = producing[0]?.revisionId ?? ctx.headRevisionId;
  for (const entry of producing) {
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "shot",
      fromNodeId: entry.shotId,
      toNodeKind: "render_job",
      toNodeId: renderJobId,
      revisionId: entry.revisionId,
      recordedAt,
    });
  }
  recordEdge(connection, {
    edgeKind: "data",
    fromNodeKind: "render_job",
    fromNodeId: renderJobId,
    toNodeKind: "composition",
    toNodeId: compositionId,
    revisionId: baseRevisionId,
    recordedAt,
  });
  recordEdge(connection, {
    edgeKind: "data",
    fromNodeKind: "composition",
    fromNodeId: compositionId,
    toNodeKind: "final_artifact",
    toNodeId: finalArtifactId,
    revisionId: baseRevisionId,
    recordedAt,
  });
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "fp51fix-a-"));
  artifactDir = join(tempDir, "artifacts");
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  await createProjectCommandApi(connection).createProject({
    id: PROJECT_ID,
    composition: COMPOSITION,
    seed: 7,
  });
  const head = getProjectHead(connection, PROJECT_ID);
  ctx = { projectId: PROJECT_ID, headRevisionId: head === null ? "" : head.revisionId };
  facade = makeFacade(failingProbe());
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP51-FIX-01 part B — an unavailable measurement is n/a, not a mismatch", () => {
  it("keeps the n/a entries and does not throw when the port returns no artifactRef", async () => {
    const produced = await seedShot(720);
    const measure: MeasureShotArtifactPort = async () => ({
      checks: [
        {
          checkId: "D12",
          verdict: "n/a",
          layerTag: "delivery-container",
          reason: "FRAME_COUNT_OVER_LIMIT: artifact has 720 frames",
        },
      ],
      unavailableReason: "FRAME_COUNT_OVER_LIMIT: artifact has 720 frames",
    });
    const measured = makeFacade(specProbe(), measure);
    const run = await measured.validateTarget(ctx, { targetRef: `shot:${produced.shotId}` });
    const d12 = run.entries.find((entry) => entry.id === "D12");
    expect(d12?.confidence).toBe("n/a");
    expect(d12?.confidence).not.toBe("clean");
    expect(d12?.["evidence-ref"]?.note).toContain("FRAME_COUNT_OVER_LIMIT");
  });
});

describe("FP51-FIX-01 part A — artifact target resolves its producing shot", () => {
  it("uses the publication revision snapshot's shot duration, not the project composition", async () => {
    const produced = await seedShot(720);
    const finalArtifactId = sha256Prefixed("final-720");
    recordReceipt(finalArtifactId, [produced]);

    let seenSpec: DeliveryExpectedSpec | null = null;
    let seenShotId: string | null = null;
    let seenRevisionId: string | null = null;
    const measure: MeasureShotArtifactPort = async (request) => {
      seenShotId = request.shotId;
      seenRevisionId = request.revisionId;
      return { checks: [] };
    };
    const measured = makeFacade(
      async (request) => {
        seenSpec = request.expectedSpec;
        return {
          renderedArtifactRef: { casRef: finalArtifactId },
          facts: matchingFacts(request.expectedSpec),
        };
      },
      measure,
    );

    const run = await measured.validateTarget(ctx, { targetRef: `artifact:${finalArtifactId}` });

    expect(seenSpec?.frameCount).toBe(720);
    expect(seenSpec?.durationSeconds).toBe(24);
    expect(seenShotId).toBe(produced.shotId);
    expect(seenRevisionId).toBe(produced.revisionId);
    expect(run.verdict).toBe("pass");
    expect(run.entries.find((entry) => entry.id === "D3")?.confidence).toBe("clean");
    expect(run.entries.find((entry) => entry.id === "D6")?.confidence).toBe("clean");
  });

  it("accepts the bare hex artifact form", async () => {
    const produced = await seedShot(720);
    const finalArtifactId = sha256Prefixed("final-bare-hex");
    recordReceipt(finalArtifactId, [produced]);
    const measured = makeFacade(specProbe(finalArtifactId));
    const bare = finalArtifactId.slice("sha256:".length);
    await expect(measured.validateTarget(ctx, { targetRef: `artifact:${bare}` })).resolves.toBeDefined();
  });

  it("shot and artifact targets of the same publication revision return the same entries", async () => {
    const produced = await seedShot(720);
    const finalArtifactId = sha256Prefixed("final-parity");
    recordReceipt(finalArtifactId, [produced]);
    const measure: MeasureShotArtifactPort = async (request) => ({
      checks: [{ checkId: "D12", verdict: "pass", layerTag: "delivery-container" }],
      artifactRef: { casRef: request.renderedArtifactRef.casRef },
    });
    const measured = makeFacade(specProbe(finalArtifactId), measure);

    const shotRun = await measured.validateTarget(ctx, { targetRef: `shot:${produced.shotId}` });
    const artifactRun = await measured.validateTarget(ctx, {
      targetRef: `artifact:${finalArtifactId}`,
    });
    expect(artifactRun.entries).toEqual(shotRun.entries);
    expect(artifactRun.verdict).toBe(shotRun.verdict);
  });

  it.each([
    ["no-receipt", () => sha256Prefixed("no-such-receipt")],
  ])("refuses with %s", async (reason, artifactOf) => {
    const run = facade.validateTarget(ctx, { targetRef: `artifact:${artifactOf()}` });
    await expect(run).rejects.toMatchObject({ code: "artifact-producer-unresolved", reason });
    await expect(run).rejects.toBeInstanceOf(ArtifactProducerUnresolvedError);
  });

  it("refuses no-producing-shot when the receipt has no shot -> render_job edge", async () => {
    const recordedAt = "2026-10-20T00:00:00.000Z";
    const finalArtifactId = sha256Prefixed("no-shot-edge");
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "composition",
      fromNodeId: "composition:no-shot",
      toNodeKind: "final_artifact",
      toNodeId: finalArtifactId,
      revisionId: ctx.headRevisionId,
      recordedAt,
    });
    await expect(
      facade.validateTarget(ctx, { targetRef: `artifact:${finalArtifactId}` }),
    ).rejects.toMatchObject({ reason: "no-producing-shot" });
  });

  it("refuses multiple-producing-shots for a project assembly receipt", async () => {
    const first = await seedShot(600);
    const second = await seedShot(600);
    const finalArtifactId = sha256Prefixed("assembly");
    recordReceipt(finalArtifactId, [first, second]);
    await expect(
      facade.validateTarget(ctx, { targetRef: `artifact:${finalArtifactId}` }),
    ).rejects.toMatchObject({ reason: "multiple-producing-shots" });
  });

  it("refuses revision-missing when the edge names an unknown revision", async () => {
    const produced = await seedShot(720);
    const finalArtifactId = sha256Prefixed("missing-revision");
    const missingRevisionId = sha256Prefixed("revision-that-does-not-exist");
    recordReceipt(finalArtifactId, [produced]);
    connection.db.exec("PRAGMA foreign_keys = OFF");
    connection.db
      .prepare(
        "INSERT INTO provenance_edges " +
          "(edge_kind, from_node_kind, from_node_id, to_node_kind, to_node_id, revision_id, recorded_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "data",
        "shot",
        produced.shotId,
        "render_job",
        "render-job:orphan",
        missingRevisionId,
        "2026-10-20T00:00:00.000Z",
      );
    connection.db.exec("PRAGMA foreign_keys = ON");
    // Reach the orphan render job from the final artifact so the walk sees it.
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "composition",
      fromNodeId: "composition:orphan",
      toNodeKind: "final_artifact",
      toNodeId: finalArtifactId,
      revisionId: produced.revisionId,
      recordedAt: "2026-10-20T00:00:00.000Z",
    });
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "render_job",
      fromNodeId: "render-job:orphan",
      toNodeKind: "composition",
      toNodeId: "composition:orphan",
      revisionId: produced.revisionId,
      recordedAt: "2026-10-20T00:00:00.000Z",
    });
    await expect(
      facade.validateTarget(ctx, { targetRef: `artifact:${finalArtifactId}` }),
    ).rejects.toMatchObject({ reason: "revision-missing" });
  });

  it("refuses foreign-project when the publication revision belongs to another project", async () => {
    const produced = await seedShot(720);
    await createProjectCommandApi(connection).createProject({
      id: "other-project",
      composition: COMPOSITION,
      seed: 3,
    });
    const otherHead = getProjectHead(connection, "other-project");
    const finalArtifactId = sha256Prefixed("foreign");
    recordReceipt(finalArtifactId, [
      { shotId: produced.shotId, revisionId: otherHead?.revisionId ?? "" },
    ]);
    await expect(
      facade.validateTarget(ctx, { targetRef: `artifact:${finalArtifactId}` }),
    ).rejects.toMatchObject({ reason: "foreign-project" });
  });

  it("refuses shot-not-in-revision when the snapshot does not carry the shot", async () => {
    const initialRevisionId = ctx.headRevisionId;
    const produced = await seedShot(720);
    const finalArtifactId = sha256Prefixed("shot-not-in-snapshot");
    recordReceipt(finalArtifactId, [
      { shotId: produced.shotId, revisionId: initialRevisionId },
    ]);
    await expect(
      facade.validateTarget(ctx, { targetRef: `artifact:${finalArtifactId}` }),
    ).rejects.toMatchObject({ reason: "shot-not-in-revision" });
  });

  it("refuses conflicting-specs for one shot with two differing publication revisions", async () => {
    const firstRevision = await seedShot(720);
    const api = createProjectCommandApi(connection);
    await api.updateShot({ shotId: firstRevision.shotId, patch: { time: { startFrame: 0, durationInFrames: 600 } } });
    const secondRevision = await api.commitRevision({ projectId: PROJECT_ID });
    const finalArtifactId = sha256Prefixed("conflicting");
    recordReceipt(finalArtifactId, [
      firstRevision,
      { shotId: firstRevision.shotId, revisionId: secondRevision.revisionId },
    ]);
    await expect(
      facade.validateTarget(ctx, { targetRef: `artifact:${finalArtifactId}` }),
    ).rejects.toMatchObject({ reason: "conflicting-specs" });
  });
});
