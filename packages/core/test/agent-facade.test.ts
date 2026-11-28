// CORE-AGENT-FACADE-01 — Core Agent Facade tests.
//
// Covers the node's acceptance evidence: the facade owns id minting, start-frame
// derivation, renderer selection, acceptance defaulting, CAS stale-write
// protection, the N02-06 `listShots`/`removeShot` extensions, the N05-03/N05-05
// render path and the N06-02 validate path, with a truth-free caller that only
// passes `(tool input, SessionContext)`.
//
// The file lives under `packages/core/test/` (discovered by the frozen root
// vitest.config.ts). All injectable Core seams are faked deterministically; no
// concrete renderer/export package is imported (ARCHITECTURE.md §9 rule B).
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AUDIO_DOCUMENT_SCHEMA_VERSION,
  CAPTION_TRACK_SCHEMA_VERSION,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getProjectHead,
  getRevision,
  insertRevision,
  openProjectStore,
  putAudioDocument,
  putCaptionSidecar,
  putCaptionTrack,
  recordEdge,
  runMigrations,
  serializeCaptionSidecar,
  sha256Prefixed,
  type ProjectStoreConnection,
} from "@motion/project-store";
import type { DeliveryArtifactFacts, DeliveryExpectedSpec } from "@motion/verifier";
import type {
  ContentHash,
  EffectModule,
  NarrationDeliveryPort,
  RendererAdapter,
  RenderStep,
} from "@motion/core";
import {
  createAgentFacade,
  createProjectCommandApi,
  MeasurementArtifactMismatchError,
  resolveRendererAdapter,
  sha256OfFile,
  StaleRevisionError,
  type AgentFacade,
  type ArtifactProbePort,
  type ExportInvoker,
  type MeasureShotArtifactPort,
  type SessionContext,
} from "@motion/core";

import { CapabilityRejectedError } from "../src/agent-facade/index.js";

const PROJECT_ID = "proj-facade";
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };

let tempDir: string;
let framesDir: string;
let artifactDir: string;
let CAS_ROOT: string;
let connection: ProjectStoreConnection;
let facade: AgentFacade;
let ctx: SessionContext;

function fakeAdapter(rendererId: "canvas" | "remotion"): RendererAdapter {
  const rendererVersion = "test-1.0.0";
  const base = {
    rendererId,
    rendererVersion,
    preview_mode: "same_pipeline_lowq" as const,
    reference_eligible: true,
    diagnostics: [],
  };
  function writeFrame(frame: number): ContentHash {
    const path = join(framesDir, `${rendererId}-${frame}.png`);
    writeFileSync(path, Buffer.from(`${rendererId}:${frame}`));
    return sha256OfFile(path) as ContentHash;
  }
  return resolveRendererAdapter({
    rendererId,
    rendererVersion,
    capabilities: { still: true, range: true, video: false },
    async renderStill(frame: number) {
      return { ...base, kind: "still", frame, contentHash: writeFrame(frame), format: "png" };
    },
    async renderRange(startFrame: number, endFrame: number) {
      const frames = [];
      for (let frame = startFrame; frame < endFrame; frame += 1) {
        frames.push({ frame, contentHash: writeFrame(frame), format: "png", diagnostics: [] });
      }
      return { ...base, kind: "frames", startFrame, endFrame, frames };
    },
  });
}

const renderStep: RenderStep = async (_selection, context) => {
  const path = join(framesDir, "render-step-frame.png");
  writeFileSync(path, Buffer.from("render-step"));
  return {
    artifacts: [{ path, contentHash: sha256OfFile(path), format: "png" }],
    executedDocument: {
      ref: context.declaredDocument.ref,
      kind: context.declaredDocument.kind,
      version: "1",
      admissionId: -1,
    },
  };
};

const exportInvoker: ExportInvoker = async (request) => {
  const outputPath = request.outputSpec.outputPath;
  writeFileSync(outputPath, Buffer.from("fake-export-bytes"));
  const contentHash = sha256OfFile(outputPath);
  // FP04-FIX-01: the frame-sequence export now carries `imageSequence`; legacy
  // timeline callers still carry `timeline`. The fake only needs a stable input
  // identity, so it hashes whichever operation payload it received.
  const identity = request.imageSequence ?? request.timeline;
  const timelineHash = sha256Prefixed(JSON.stringify(identity));
  return {
    inputTimelineHash: timelineHash,
    invocation: {
      operation: "edit",
      command: "kinocut",
      argv: ["kinocut", "edit"],
      kinocutVersion: "test",
      timelineHash,
    },
    output: {
      path: outputPath,
      contentHash,
      sizeBytes: statSync(outputPath).size,
      mimeType: "video/mp4",
      durationSeconds: null,
      resolution: null,
    },
    resourceUsage: { wallClockMs: 1, stdoutBytes: 0, stderrBytes: 0, timelineBytes: 0 },
    frameEvidence: null,
    diagnostics: [],
  };
};

function matchingFacts(spec: DeliveryExpectedSpec): DeliveryArtifactFacts {
  return {
    width: spec.width,
    height: spec.height,
    frameRate: spec.frameRate,
    frameCount: spec.frameCount,
    video: spec.video,
    audioTracks: [],
    durationSeconds: spec.durationSeconds,
    videoDurationSeconds: spec.durationSeconds,
    audioDurationSeconds: null,
    integrity: {
      readable: true,
      sizeBytes: 123,
      contentHash: sha256Prefixed("validated-artifact"),
    },
    loudnessLufs: null,
    truePeakDbtp: null,
    // FP51: the probe measured only container facts, so the three detector
    // arrays are `null` ("not measured"), never a vacuous empty array.
    silenceSegments: null,
    blackSegments: null,
    maskingWarnings: null,
  };
}

const artifactProbe: ArtifactProbePort = async (request) => ({
  renderedArtifactRef: { casRef: sha256Prefixed(`artifact:${request.targetRef}`) },
  facts: matchingFacts(request.expectedSpec),
});

function makeFacade(measureShotArtifact?: MeasureShotArtifactPort): AgentFacade {
  return createAgentFacade({
    connection,
    adapters: [fakeAdapter("canvas"), fakeAdapter("remotion")],
    exportInvoker,
    outputSpec: { outputPath: join(artifactDir, "out.mp4"), format: "mp4" },
    finalArtifactDirectory: artifactDir,
    toolchainVersion: "node-22/test-toolchain",
    artifactProbe,
    ...(measureShotArtifact !== undefined ? { measureShotArtifact } : {}),
    renderStep,
    now: () => 0,
  });
}

async function seedProject(): Promise<void> {
  await createProjectCommandApi(connection).createProject({
    id: PROJECT_ID,
    composition: COMPOSITION,
    seed: 7,
  });
  const head = getProjectHead(connection, PROJECT_ID);
  ctx = { projectId: PROJECT_ID, headRevisionId: head === null ? "" : head.revisionId };
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-agent-facade-"));
  framesDir = join(tempDir, "frames");
  artifactDir = join(tempDir, "artifacts");
  CAS_ROOT = join(tempDir, "cas");
  mkdirSync(framesDir, { recursive: true });
  mkdirSync(artifactDir, { recursive: true });
  mkdirSync(CAS_ROOT, { recursive: true });
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  await seedProject();
  facade = makeFacade();
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

function countRows(table: string): number {
  const row = connection.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as unknown as {
    n: number;
  };
  return row.n;
}

function currentHead(): string {
  const head = getProjectHead(connection, PROJECT_ID);
  return head === null ? "" : head.revisionId;
}

describe("CORE-AGENT-FACADE-01 createShot", () => {
  it("mints the id, derives startFrame, selects the host, defaults acceptance and advances the head", async () => {
    const first = await facade.createShot(ctx, { durationFrames: 30 });
    expect(first.shot.id).toBe(`${PROJECT_ID}:shot-1`);
    expect(first.shot.order).toBe(0);
    expect(first.shot.time).toEqual({ startFrame: 0, durationInFrames: 30 });
    expect(first.shot.renderer.rendererId).toBe("remotion");
    expect(first.shot.acceptance).toEqual([]);
    expect(first.headRevisionId).not.toBe(ctx.headRevisionId);
    expect(currentHead()).toBe(first.headRevisionId);

    const next = { ...ctx, headRevisionId: first.headRevisionId };
    const second = await facade.createShot(next, { durationFrames: 20, order: 1 });
    expect(second.shot.id).toBe(`${PROJECT_ID}:shot-2`);
    expect(second.shot.time.startFrame).toBe(30);
    expect(countRows("shots")).toBe(2);
    expect(countRows("renderer_bindings")).toBe(2);
  });

  it("rejects a stale SessionContext before writing anything", async () => {
    const stale: SessionContext = { projectId: PROJECT_ID, headRevisionId: "sha256:stale" };
    await expect(facade.createShot(stale, { durationFrames: 30 })).rejects.toBeInstanceOf(
      StaleRevisionError,
    );
    expect(countRows("shots")).toBe(0);
  });
});

describe("CORE-AGENT-FACADE-01 updateShot / listShots", () => {
  it("patches a shot and advances the head", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const updated = await facade.updateShot(afterCreate, {
      shotId: created.shot.id,
      patch: { time: { startFrame: 5, durationInFrames: 15 } },
    });
    expect(updated.removed).toBe(false);
    expect(updated.shot?.time).toEqual({ startFrame: 5, durationInFrames: 15 });
    expect(updated.headRevisionId).not.toBe(afterCreate.headRevisionId);
  });

  it("removes a shot (N02-06 removeShot extension) and its dependent rows", async () => {
    const first = await facade.createShot(ctx, { durationFrames: 30, order: 0 });
    const second = await facade.createShot({ ...ctx, headRevisionId: first.headRevisionId }, {
      durationFrames: 20,
      order: 1,
    });
    const removed = await facade.updateShot(
      { ...ctx, headRevisionId: second.headRevisionId },
      { shotId: first.shot.id, op: "remove" },
    );
    expect(removed.removed).toBe(true);
    expect(removed.shot).toBeNull();
    expect(countRows("shots")).toBe(1);
    expect(countRows("renderer_bindings")).toBe(1);

    const listed = await facade.listShots({ ...ctx, headRevisionId: removed.headRevisionId });
    expect(listed.shots.map((shot) => shot.id)).toEqual([second.shot.id]);
  });

  it("lists shots in order", async () => {
    const a = await facade.createShot(ctx, { durationFrames: 10, order: 0 });
    const b = await facade.createShot({ ...ctx, headRevisionId: a.headRevisionId }, {
      durationFrames: 20,
      order: 1,
    });
    const listed = await facade.listShots({ ...ctx, headRevisionId: b.headRevisionId });
    expect(listed.shots.map((shot) => shot.id)).toEqual([a.shot.id, b.shot.id]);
  });
});

describe("CORE-AGENT-FACADE-01 readSessionHead + stale read guard (ACR-FACTORY-FP01-001)", () => {
  it("readSessionHead returns the stored head, or null for an unknown project", () => {
    expect(facade.readSessionHead(ctx)).toBe(ctx.headRevisionId);
    expect(facade.readSessionHead({ projectId: "no-such-project", headRevisionId: "" })).toBeNull();
  });

  it("listShots rejects a stale session instead of labelling current state with the claimed head", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const stale: SessionContext = { ...ctx, headRevisionId: "sha256:stale" };
    await expect(facade.listShots(stale)).rejects.toBeInstanceOf(StaleRevisionError);
    const listed = await facade.listShots({ ...ctx, headRevisionId: created.headRevisionId });
    expect(listed.headRevisionId).toBe(created.headRevisionId);
    expect(listed.shots.map((shot) => shot.id)).toEqual([created.shot.id]);
  });
});

describe("CORE-AGENT-FACADE-01 renderTarget", () => {
  it("refuses to export a legacy synthetic document declaration (FP03 fail-closed)", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    // Without the production `defaultRendererBindingFor` seam, createShot mints a
    // legacy synthetic ref. ACR-FACTORY-FP03-001 §6.1 refuses to render a
    // declaration that is not a known asset reference, with no export.
    const outcome = await facade.renderTarget(afterCreate, {
      targetRef: `shot:${created.shot.id}`,
      mode: "export",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected refusal");
    expect(outcome.stage).toBe("validate");
    expect(outcome.reason).toBe("EXPORT_DECLARED_DOCUMENT_UNREGISTERED");
    expect(countRows("provenance_edges")).toBe(0);
  });

  it("rejects a non-shot target for render", async () => {
    await expect(
      facade.renderTarget(ctx, { targetRef: `project:${PROJECT_ID}`, mode: "preview" }),
    ).rejects.toBeInstanceOf(Error);
  });

  it("FP16-AUDIT-002: renderTarget(mode=preview) with no previewRender port fails closed as PREVIEW_RENDER_UNAVAILABLE and invokes no export port", async () => {
    // makeFacade() wires no previewRender, so the preview path cannot run; it must
    // return the structured PREVIEW_RENDER_UNAVAILABLE failure — not fall back to
    // the full export path (agent-facade contract: "fails closed ... rather than
    // falling back to the full export path").
    const facadeWithoutPreview = createAgentFacade({
      connection,
      adapters: [fakeAdapter("canvas"), fakeAdapter("remotion")],
      exportInvoker,
      outputSpec: { outputPath: join(artifactDir, "out.mp4"), format: "mp4" },
      finalArtifactDirectory: artifactDir,
      toolchainVersion: "node-22/test-toolchain",
      artifactProbe,
      renderStep: async (_selection, context) => {
        const path = join(framesDir, "render-step-frame.png");
        writeFileSync(path, Buffer.from("render-step"));
        return {
          artifacts: [{ path, contentHash: sha256OfFile(path), format: "png" }],
          executedDocument: {
            ref: context.declaredDocument.ref,
            kind: context.declaredDocument.kind,
            version: "1",
            admissionId: -1,
          },
        };
      },
      // intentionally NO previewRender port
      now: () => 0,
    });
    const shot = await facadeWithoutPreview.createShot(ctx, { durationFrames: 8 });
    // createShot advanced the canonical head; refresh the session context so the
    // revision check passes and the branch under test (no previewRender port) is reached.
    const afterCreate = { ...ctx, headRevisionId: shot.headRevisionId };
    const outcome = await facadeWithoutPreview.renderTarget(afterCreate, {
      targetRef: `shot:${shot.shot.id}`,
      mode: "preview",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected refusal");
    expect(outcome.stage).toBe("preview");
    expect(outcome.reason).toBe("PREVIEW_RENDER_UNAVAILABLE");
    // the export pipeline was never entered: no edges written
    expect(countRows("provenance_edges")).toBe(0);
  });
});

describe("CORE-AGENT-FACADE-01 validateTarget", () => {
  it("probes the artifact, builds the expected spec and runs the N06-02 gate", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const run = await facade.validateTarget(afterCreate, {
      targetRef: `shot:${created.shot.id}`,
    });
    expect(run.results).toHaveLength(13);
    expect(run.entries).toHaveLength(13);
    expect(run.verdict).toBe("pass");
    expect(run.blockedBy).toEqual([]);
  });

  it("FP48-AUDIT-005: merges FP12 measurement checks (pass→clean, fail→suspect, n/a→n/a, never pass)", async () => {
    // A stub FP12 measurement port: the facade must map each verdict onto the
    // FP07 confidence vocabulary and must NEVER turn an unmeasured (`n/a`) check
    // into a pass (the "measured nothing but reported pass" defect).
    const measure: MeasureShotArtifactPort = async () => ({
      checks: [
        { checkId: "fp12.motion.stability", verdict: "pass", layerTag: "motion" },
        {
          checkId: "fp12.perceptual.blank",
          verdict: "fail",
          layerTag: "perceptual",
          reason: "blank frame",
        },
        { checkId: "fp12.semantic.coverage", verdict: "n/a", layerTag: "semantic" },
      ],
    });
    const measuredFacade = makeFacade(measure);
    const created = await measuredFacade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const run = await measuredFacade.validateTarget(afterCreate, {
      targetRef: `shot:${created.shot.id}`,
    });
    // The container gate entries are unchanged; the measurement checks are added.
    expect(run.results).toHaveLength(13);
    expect(run.entries).toHaveLength(16);
    const byId = new Map(run.entries.map((entry) => [entry.id, entry]));
    expect(byId.get("fp12.motion.stability")?.confidence).toBe("clean");
    expect(byId.get("fp12.perceptual.blank")?.confidence).toBe("suspect");
    expect(byId.get("fp12.semantic.coverage")?.confidence).toBe("n/a");
    expect(byId.get("fp12.semantic.coverage")?.confidence).not.toBe("clean");
    for (const entry of byId.values()) {
      expect(entry.measurement).toBeDefined();
    }
  });

  it("FP48-AUDIT-005: an empty measurement run fabricates no passing check", async () => {
    const emptyMeasure: MeasureShotArtifactPort = async () => ({ checks: [] });
    const measuredFacade = makeFacade(emptyMeasure);
    const created = await measuredFacade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const run = await measuredFacade.validateTarget(afterCreate, {
      targetRef: `shot:${created.shot.id}`,
    });
    expect(run.entries).toHaveLength(13);
  });

  it("FP51 test 6: a probe-only run reports D12/D13 as n/a (unmeasured), never clean", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const run = await facade.validateTarget(afterCreate, {
      targetRef: `shot:${created.shot.id}`,
    });
    const byId = new Map(run.entries.map((entry) => [entry.id, entry]));
    for (const id of ["D12", "D13"]) {
      expect(byId.get(id)?.confidence, id).toBe("n/a");
      expect(byId.get(id)?.confidence, id).not.toBe("clean");
    }
  });

  it("FP51 test 6: merges probe and measurement into ONE entry per id with fixed precedence", async () => {
    // A measurement port that reports facts for ids the probe ALSO reports:
    //   * D1 fails  (suspect) while the probe's D1 is clean -> fail wins
    //   * D13 passes (clean)  while the probe's D13 is n/a   -> clean beats n/a
    //   * D12 n/a     while the probe's D12 is n/a           -> two n/a stay one
    const measure: MeasureShotArtifactPort = async (request) => ({
      checks: [
        { checkId: "D1", verdict: "fail", layerTag: "delivery-container", reason: "container" },
        { checkId: "D13", verdict: "pass", layerTag: "delivery-container" },
        { checkId: "D12", verdict: "n/a", layerTag: "delivery-container" },
      ],
      artifactRef: { casRef: request.renderedArtifactRef.casRef },
    });
    const measuredFacade = makeFacade(measure);
    const created = await measuredFacade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const run = await measuredFacade.validateTarget(afterCreate, {
      targetRef: `shot:${created.shot.id}`,
    });
    const ids = run.entries.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(run.entries).toHaveLength(13);
    const byId = new Map(run.entries.map((entry) => [entry.id, entry]));
    expect(byId.get("D1")?.confidence).toBe("suspect");
    expect(byId.get("D13")?.confidence).toBe("clean");
    expect(byId.get("D12")?.confidence).toBe("n/a");
    // FP51-FIX-02 part V (ACR-FACTORY-FP51-FIX-02-001): the aggregate is judged again
    // after the merge, so a fail-closed D1 measured as a failure now blocks. Before
    // part V this pinned the probe-only verdict (`blockedBy` stayed empty); that is
    // the one existing assertion the V3 compatibility list names.
    expect(run.verdict).toBe("fail");
    expect([...run.blockedBy]).toEqual(["D1"]);
  });

  it("FP51 test 7: the measurement port is called with the artifact the probe resolved", async () => {
    let seen: string | null = null;
    const measure: MeasureShotArtifactPort = async (request) => {
      seen = request.renderedArtifactRef.casRef;
      return { checks: [], artifactRef: { casRef: request.renderedArtifactRef.casRef } };
    };
    const measuredFacade = makeFacade(measure);
    const created = await measuredFacade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    await measuredFacade.validateTarget(afterCreate, { targetRef: `shot:${created.shot.id}` });
    expect(seen).toBe(sha256Prefixed(`artifact:shot:${created.shot.id}`));
  });

  it("FP51 test 7: a measurement port that read a different artifact fails closed", async () => {
    const measure: MeasureShotArtifactPort = async () => ({
      checks: [{ checkId: "D1", verdict: "pass", layerTag: "delivery-container" }],
      artifactRef: { casRef: sha256Prefixed("some-other-file") },
    });
    const measuredFacade = makeFacade(measure);
    const created = await measuredFacade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    await expect(
      measuredFacade.validateTarget(afterCreate, { targetRef: `shot:${created.shot.id}` }),
    ).rejects.toBeInstanceOf(MeasurementArtifactMismatchError);
  });

  // FP49 item 9: when the delivered artifact carries a caption block, validate
  // runs the FP25 caption delivery gate on the published sidecar and the
  // CaptionTrack (re-read from CAS) and reports its `delivery.captions` entry.
  function captionFacade(artifactRef: string): AgentFacade {
    return createAgentFacade({
      connection,
      adapters: [fakeAdapter("canvas"), fakeAdapter("remotion")],
      exportInvoker,
      outputSpec: { outputPath: join(artifactDir, "out.mp4"), format: "mp4" },
      finalArtifactDirectory: artifactDir,
      toolchainVersion: "node-22/test-toolchain",
      artifactProbe: async (request) => ({
        renderedArtifactRef: { casRef: artifactRef },
        facts: matchingFacts(request.expectedSpec),
      }),
      captionEvidence: { casRoot: CAS_ROOT },
      renderStep: async (_selection, context) => {
        const path = join(framesDir, "render-step-frame.png");
        writeFileSync(path, Buffer.from("render-step"));
        return {
          artifacts: [{ path, contentHash: sha256OfFile(path), format: "png" }],
          executedDocument: {
            ref: context.declaredDocument.ref,
            kind: context.declaredDocument.kind,
            version: "1",
            admissionId: -1,
          },
        };
      },
      now: () => 0,
    });
  }

  function seedCaptionArtifact(
    revisionId: string,
    artifactRef: string,
    track: {
      readonly schemaVersion: "0.1";
      readonly language: string;
      readonly cues: readonly { readonly startFrame: number; readonly endFrame: number; readonly text: string }[];
    },
    sidecarText: string,
  ): void {
    const trackAdmission = putCaptionTrack(connection, CAS_ROOT, {
      projectId: PROJECT_ID,
      document: track as never,
    });
    const sidecarAdmission = putCaptionSidecar(connection, CAS_ROOT, {
      projectId: PROJECT_ID,
      bytes: new TextEncoder().encode(sidecarText),
    });
    const recordedAt = "1970-01-01T00:00:00.000Z";
    for (const ref of [trackAdmission.ref, sidecarAdmission.ref]) {
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "asset",
        fromNodeId: ref,
        toNodeKind: "final_artifact",
        toNodeId: artifactRef,
        revisionId,
        recordedAt,
      });
    }
  }

  it("FP49 item 9: runs the caption delivery gate on a delivered caption block (pass)", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const artifactRef = sha256Prefixed(`artifact:caption-ok:${created.shot.id}`);
    const track = {
      schemaVersion: "0.1" as const,
      language: "zh",
      cues: [{ startFrame: 0, endFrame: 15, text: "你好" }],
    };
    seedCaptionArtifact(
      afterCreate.headRevisionId,
      artifactRef,
      track,
      serializeCaptionSidecar(track as never, { fps: 30, format: "srt" }),
    );
    const run = await captionFacade(artifactRef).validateTarget(afterCreate, {
      targetRef: `shot:${created.shot.id}`,
    });
    expect(run.verdict).toBe("pass");
    const captions = run.entries.find((entry) => entry.id === "delivery.captions");
    expect(captions?.confidence).toBe("clean");
  });

  it("FP49 item 9: a sidecar that disagrees with the CaptionTrack fails validate closed", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const artifactRef = sha256Prefixed(`artifact:caption-bad:${created.shot.id}`);
    const track = {
      schemaVersion: "0.1" as const,
      language: "zh",
      cues: [{ startFrame: 0, endFrame: 15, text: "你好" }],
    };
    // The sidecar cue times do not match the track: the gate must fail closed.
    const mismatched = "1\n00:00:01,000 --> 00:00:02,000\n你好\n";
    seedCaptionArtifact(afterCreate.headRevisionId, artifactRef, track, mismatched);
    const run = await captionFacade(artifactRef).validateTarget(afterCreate, {
      targetRef: `shot:${created.shot.id}`,
    });
    expect(run.verdict).toBe("fail");
    expect(run.blockedBy).toContain("delivery.captions");
    expect(run.entries.find((entry) => entry.id === "delivery.captions")?.confidence).toBe("suspect");
  });
});

describe("FP49 narration delivery (facade seam)", () => {
  const NARRATION_TEXT = "你好";

  function narrationInvocation(atFrame = 0, durationInFrames = 12) {
    return {
      capabilityId: "narration.speak",
      version: "1",
      params: { text: NARRATION_TEXT, voiceId: "melo-zh-default", language: "zh" },
      time: { atFrame, durationInFrames },
    };
  }

  function admitBindingDocument(): { readonly ref: string; readonly kind: string } {
    const registry = createRendererDocumentRegistry();
    registry.register({
      rendererId: "remotion",
      kind: "remotion-composition",
      versions: ["1"],
      validate: () => undefined,
    });
    const store = createRendererDocumentStore(connection, join(tempDir, "binding-cas"), registry);
    const admitted = store.putRendererDocument({
      projectId: PROJECT_ID,
      rendererId: "remotion",
      kind: "remotion-composition",
      version: "1",
      bytes: new TextEncoder().encode("registerRoot(() => null);"),
      trustedSource: "facade-unit-test",
    });
    return { ref: admitted.ref, kind: "remotion-composition" };
  }

  // The facade injects exactly one internal `caption.burn-in` effect for a
  // narrated shot; the unit seam registers a stub that keeps the effect seam
  // resolvable without a real renderer module.
  const captionEffectModule: EffectModule = {
    id: "facade-unit-caption-burn-in",
    bindingId: "remotion",
    capabilityIds: ["caption.burn-in"],
    materialize: () => ({ inputProps: {} }),
  };

  const defaultMuxInvoker: NarrationDeliveryPort["mixAndMuxInvoker"] = async (request) => ({
    output: {
      path: request.outputPath,
      contentHash: sha256Prefixed(`mixed:${request.videoPath}`),
      sizeBytes: 1,
      mimeType: "video/mp4",
      durationSeconds: 1,
      resolution: null,
    },
    audioInputs: request.tracks.map((track) => ({
      casRef: track.casRef,
      startSeconds: track.startSeconds,
      gain: track.gain,
      fadeInSeconds: null,
      fadeOutSeconds: null,
    })),
    muxSettings: {
      keepSourceAudio: request.keepSourceAudio,
      audioBitrate: null,
      trackCount: request.tracks.length,
    },
    outputAudioTrackCount: 1,
    kinocutVersion: "test",
    diagnostics: [],
  });

  interface PortOptions {
    readonly synthesize?: NarrationDeliveryPort["synthesize"];
    readonly mixAndMuxInvoker?: NarrationDeliveryPort["mixAndMuxInvoker"];
    readonly omitMuxInvoker?: boolean;
  }

  function narrationPort(options: PortOptions = {}): {
    readonly port: NarrationDeliveryPort;
    readonly synthesizeCalls: string[];
  } {
    const synthesizeCalls: string[] = [];
    const port: NarrationDeliveryPort = {
      casRoot: CAS_ROOT,
      captionFormat: "srt",
      isConfigured: () => true,
      mixAndMuxInvoker: options.omitMuxInvoker
        ? (undefined as unknown as NarrationDeliveryPort["mixAndMuxInvoker"])
        : (options.mixAndMuxInvoker ?? defaultMuxInvoker),
      async synthesize(request, context) {
        synthesizeCalls.push(request.text);
        if (options.synthesize !== undefined) {
          return options.synthesize(request, context);
        }
        return {
          audioAssetRef: sha256Prefixed(`narration-audio:${request.text}`),
          canonicalRequestHash: `narration-request:${request.text}`,
          synthSeconds: 0.1,
        };
      },
      async probeAudioDurationSeconds() {
        return 0.2;
      },
      resolveAssetPath(ref) {
        const path = join(CAS_ROOT, `asset-${ref.slice("sha256:".length, "sha256:".length + 12)}.wav`);
        writeFileSync(path, Buffer.from("wav"));
        return path;
      },
    };
    return { port, synthesizeCalls };
  }

  function makeNarrationFacade(config: {
    readonly binding: { readonly ref: string; readonly kind: string } | null;
    readonly port: NarrationDeliveryPort;
    readonly probe?: ArtifactProbePort;
  }): AgentFacade {
    const binding = config.binding;
    return createAgentFacade({
      connection,
      adapters: [fakeAdapter("canvas"), fakeAdapter("remotion")],
      exportInvoker,
      outputSpec: { outputPath: join(artifactDir, "out.mp4"), format: "mp4" },
      finalArtifactDirectory: artifactDir,
      toolchainVersion: "node-22/test-toolchain",
      artifactProbe: config.probe ?? artifactProbe,
      effectModules: [captionEffectModule],
      narrationDelivery: config.port,
      ...(binding !== null
        ? {
            defaultRendererBindingFor: () => ({
              rendererId: "remotion",
              document: { kind: binding.kind, ref: binding.ref },
            }),
          }
        : {}),
      renderStep,
      previewRender: async () => {
        throw new Error("the preview render port must not run in these facade tests");
      },
      now: () => 0,
    });
  }

  async function createNarratedShot(
    facade: AgentFacade,
    durationFrames = 30,
  ): Promise<{ readonly shotId: string; readonly session: SessionContext }> {
    const created = await facade.createShot(ctx, { durationFrames });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const updated = await facade.updateShot(afterCreate, {
      shotId: created.shot.id,
      patch: { capability: [narrationInvocation()] },
    });
    return { shotId: created.shot.id, session: { ...ctx, headRevisionId: updated.headRevisionId } };
  }

  it("FP49 item 9: a narrated shot requires one audio stream and D5 fails a streamless artifact", async () => {
    const binding = admitBindingDocument();
    const { port } = narrationPort();
    let captured: DeliveryExpectedSpec | undefined;
    const probe: ArtifactProbePort = async (request) => {
      captured = request.expectedSpec;
      return {
        renderedArtifactRef: { casRef: sha256Prefixed(`artifact:streamless:${request.targetRef}`) },
        facts: { ...matchingFacts(request.expectedSpec), audioTracks: [] },
      };
    };
    const narrationFacade = makeNarrationFacade({ binding, port, probe });
    const narrated = await createNarratedShot(narrationFacade);

    const run = await narrationFacade.validateTarget(narrated.session, {
      targetRef: `shot:${narrated.shotId}`,
    });
    expect(captured?.audio).toEqual({ required: true, expectedTrackCount: 1 });
    expect(run.verdict).toBe("fail");
    expect(run.blockedBy).toContain("D5");

    // A shot with no narration keeps the video-only policy.
    const plain = await narrationFacade.createShot(narrated.session, { durationFrames: 30 });
    await narrationFacade.validateTarget(
      { ...ctx, headRevisionId: plain.headRevisionId },
      { targetRef: `shot:${plain.shot.id}` },
    );
    expect(captured?.audio).toEqual({ required: false });
  });

  it("FP49 item 4(b): an invalid host TTS runtime fails closed as NARRATION_RUNTIME_UNAVAILABLE", async () => {
    const binding = admitBindingDocument();
    const { port, synthesizeCalls } = narrationPort({
      synthesize: async () => {
        throw new Error("the host TTS runtime or PINS are invalid");
      },
    });
    const narrationFacade = makeNarrationFacade({ binding, port });
    const narrated = await createNarratedShot(narrationFacade);

    const outcome = await narrationFacade.renderTarget(narrated.session, {
      targetRef: `shot:${narrated.shotId}`,
      mode: "export",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected refusal");
    expect(outcome.stage).toBe("validate");
    expect(outcome.reason).toBe("NARRATION_RUNTIME_UNAVAILABLE");
    expect(synthesizeCalls).toHaveLength(1);
    expect(readdirSync(artifactDir)).toEqual([]);
    expect(currentHead()).toBe(narrated.session.headRevisionId);
  });

  it("FP49 item 4(g): a mux that reports zero audio streams fails closed as EXPORT_AUDIO_STREAM_MISSING", async () => {
    const binding = admitBindingDocument();
    const { port } = narrationPort({
      mixAndMuxInvoker: async (request) => ({
        ...(await defaultMuxInvoker(request)),
        outputAudioTrackCount: 0,
      }),
    });
    const narrationFacade = makeNarrationFacade({ binding, port });
    const narrated = await createNarratedShot(narrationFacade);

    const outcome = await narrationFacade.renderTarget(narrated.session, {
      targetRef: `shot:${narrated.shotId}`,
      mode: "export",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected refusal");
    expect(outcome.reason).toBe("EXPORT_AUDIO_STREAM_MISSING");
    expect(readdirSync(artifactDir)).toEqual([]);
    expect(currentHead()).toBe(narrated.session.headRevisionId);
  });

  it("FP49 item 4(a): a root without the mux invoker fails closed instead of delivering video-only", async () => {
    const binding = admitBindingDocument();
    const { port } = narrationPort({ omitMuxInvoker: true });
    const narrationFacade = makeNarrationFacade({ binding, port });
    const narrated = await createNarratedShot(narrationFacade);

    const outcome = await narrationFacade.renderTarget(narrated.session, {
      targetRef: `shot:${narrated.shotId}`,
      mode: "export",
    });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected refusal");
    expect(outcome.reason).toBe("EXPORT_AUDIO_FAILED");
    expect(outcome.diagnostics.map((entry) => entry.message).join(" ")).toContain(
      "refusing to deliver silently video-only",
    );
    expect(readdirSync(artifactDir)).toEqual([]);
    expect(currentHead()).toBe(narrated.session.headRevisionId);
  });

  it("FP49 item 9: a narrated shot bound to the pre-FP49 document is refused at preview, export and project export", async () => {
    const { port, synthesizeCalls } = narrationPort();
    const staleFacade = makeNarrationFacade({ binding: null, port });
    const narrated = await createNarratedShot(staleFacade);

    const preview = await staleFacade.renderTarget(narrated.session, {
      targetRef: `shot:${narrated.shotId}`,
      mode: "preview",
    });
    expect(preview.ok).toBe(false);
    if (preview.ok) throw new Error("expected refusal");
    expect(preview.reason).toBe("content-host-document-required");

    const exported = await staleFacade.renderTarget(narrated.session, {
      targetRef: `shot:${narrated.shotId}`,
      mode: "export",
    });
    expect(exported.ok).toBe(false);
    if (exported.ok) throw new Error("expected refusal");
    expect(exported.reason).toBe("content-host-document-required");

    const projectExport = await staleFacade.exportProject!(narrated.session);
    expect(projectExport.ok).toBe(false);
    if (projectExport.ok) throw new Error("expected refusal");
    expect(projectExport.reason).toBe("content-host-document-required");

    expect(synthesizeCalls).toHaveLength(0);
    expect(readdirSync(artifactDir)).toEqual([]);
  });

  it("FP49-AUDIT-001: a revision carrying an attached audio or caption ref is refused without synthesis", async () => {
    const binding = admitBindingDocument();
    const { port, synthesizeCalls } = narrationPort();
    const narrationFacade = makeNarrationFacade({ binding, port });
    const narrated = await createNarratedShot(narrationFacade);

    // Trusted app-side code attaches an AudioDocument to the exact revision being
    // rendered (the Core commit commands never do; see node §12).
    const head = getRevision(connection, currentHead());
    if (head === null) throw new Error("expected a stored revision");
    const audioDocument = putAudioDocument(connection, CAS_ROOT, {
      projectId: PROJECT_ID,
      document: { schemaVersion: AUDIO_DOCUMENT_SCHEMA_VERSION, tracks: [] },
    });
    const audioRevision = insertRevision(connection, {
      projectId: PROJECT_ID,
      snapshot: head.snapshot,
      parentRevisionId: head.revisionId,
      audioDocumentRef: audioDocument.ref,
    });
    const audioSession: SessionContext = {
      projectId: PROJECT_ID,
      headRevisionId: audioRevision.revisionId,
    };

    const rendered = await narrationFacade.renderTarget(audioSession, {
      targetRef: `shot:${narrated.shotId}`,
      mode: "export",
    });
    expect(rendered.ok).toBe(false);
    if (rendered.ok) throw new Error("expected refusal");
    expect(rendered.reason).toBe("NARRATION_REVISION_REF_UNSUPPORTED");

    const projectExport = await narrationFacade.exportProject!(audioSession);
    expect(projectExport.ok).toBe(false);
    if (projectExport.ok) throw new Error("expected refusal");
    expect(projectExport.reason).toBe("NARRATION_REVISION_REF_UNSUPPORTED");

    // The caption-track variant goes through the same refusal.
    const audioHead = getRevision(connection, currentHead());
    if (audioHead === null) throw new Error("expected a stored revision");
    const captionTrack = putCaptionTrack(connection, CAS_ROOT, {
      projectId: PROJECT_ID,
      document: { schemaVersion: CAPTION_TRACK_SCHEMA_VERSION, language: "zh", cues: [] },
    });
    const captionRevision = insertRevision(connection, {
      projectId: PROJECT_ID,
      snapshot: audioHead.snapshot,
      parentRevisionId: audioHead.revisionId,
      captionTrackRef: captionTrack.ref,
    });
    const captionRendered = await narrationFacade.renderTarget(
      { projectId: PROJECT_ID, headRevisionId: captionRevision.revisionId },
      { targetRef: `shot:${narrated.shotId}`, mode: "export" },
    );
    expect(captionRendered.ok).toBe(false);
    if (captionRendered.ok) throw new Error("expected refusal");
    expect(captionRendered.reason).toBe("NARRATION_REVISION_REF_UNSUPPORTED");

    expect(synthesizeCalls).toHaveLength(0);
    expect(readdirSync(artifactDir)).toEqual([]);
  });
});

describe("CORE-AGENT-FACADE-01 cameraMove / transition", () => {
  it("resolves and persists a camera.move invocation through N03-04", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const result = await facade.cameraMove(afterCreate, {
      shotId: created.shot.id,
      direction: "push",
      durationFrames: 15,
    });
    expect(result.resolution.status).toBe("resolved");
    expect(result.shot.capability?.[0]).toMatchObject({
      capabilityId: "camera.move",
      params: { direction: "push", durationInFrames: 15 },
    });
    expect(result.headRevisionId).not.toBe(afterCreate.headRevisionId);
  });

  it("rejects the surface-advertised `track` direction that N03-04 does not register", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    await expect(
      facade.cameraMove(afterCreate, {
        shotId: created.shot.id,
        direction: "track",
        durationFrames: 15,
      }),
    ).rejects.toBeInstanceOf(CapabilityRejectedError);
  });

  it("accepts and persists the registered `amount` ratio (FP08 parameter-domain extension)", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const result = await facade.cameraMove(afterCreate, {
      shotId: created.shot.id,
      direction: "push",
      amount: 0.5,
      durationFrames: 15,
    });
    expect(result.resolution.status).toBe("resolved");
    expect(result.shot.capability?.[0]).toMatchObject({
      capabilityId: "camera.move",
      params: { direction: "push", durationInFrames: 15, amount: 0.5 },
    });
  });

  it("rejects an out-of-range `amount` at the registry contract (FP08)", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    await expect(
      facade.cameraMove(afterCreate, {
        shotId: created.shot.id,
        direction: "push",
        amount: 2,
        durationFrames: 15,
      }),
    ).rejects.toBeInstanceOf(CapabilityRejectedError);
  });

  it("resolves and persists a transition invocation", async () => {
    const created = await facade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    const result = await facade.transition(afterCreate, {
      shotId: created.shot.id,
      kind: "fade",
      durationFrames: 12,
    });
    expect(result.resolution.status).toBe("resolved");
    expect(result.shot.capability?.[0]).toMatchObject({
      capabilityId: "transition",
      params: { style: "fade", durationInFrames: 12 },
    });
  });
});

describe("CORE-AGENT-FACADE-01 findRecipe / setTime", () => {
  it("retrieves recipes through N03-05", async () => {
    const result = await facade.findRecipe(ctx, { query: "title" });
    expect(result.recipes.map((recipe) => recipe.id)).toContain("soft-title-intro");
  });

  it("keeps set_time as a U-layer session cursor, never a Core Command", async () => {
    const result = await facade.setTime(ctx, { shotId: "shot-x", frame: 12 });
    expect(result.cursor).toEqual({ shotId: "shot-x", frame: 12 });
    expect(facade.currentTime(ctx, "shot-x")).toBe(12);
    expect(currentHead()).toBe(ctx.headRevisionId);
  });
});

// FP51-FIX-02: the `validate` response carries two arrays, `results` (the D-check
// rows) and `entries` (merged with the caption gate and the FP12 measurement
// producers). After ACR-FACTORY-FP51-FIX-02-001 option A both follow the merged
// real entries; these tests pin that and the guards around it.
describe("FP51-FIX-02 validate `results` vs `entries` views", () => {
  const measureD12D13: MeasureShotArtifactPort = async (request) => ({
    checks: [
      { checkId: "D13", verdict: "pass", layerTag: "delivery-container" },
      { checkId: "D12", verdict: "fail", layerTag: "delivery-container", reason: "segments" },
    ],
    artifactRef: { casRef: request.renderedArtifactRef.casRef },
  });

  async function runWithMeasurement() {
    const measuredFacade = makeFacade(measureD12D13);
    const created = await measuredFacade.createShot(ctx, { durationFrames: 30 });
    const afterCreate = { ...ctx, headRevisionId: created.headRevisionId };
    return measuredFacade.validateTarget(afterCreate, { targetRef: `shot:${created.shot.id}` });
  }

  it("entries is the merged, single-id-per-check view and never promotes n/a or suspect to clean", async () => {
    const run = await runWithMeasurement();
    const ids = run.entries.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    const byId = new Map(run.entries.map((entry) => [entry.id, entry]));
    // measured values win over the probe's unmeasured n/a, as recorded in FP51 test 6
    expect(byId.get("D13")?.confidence).toBe("clean");
    expect(byId.get("D12")?.confidence).toBe("suspect");
  });

  it("results shows each measured value as the merged entry does, and never a clean the entry does not carry", async () => {
    const run = await runWithMeasurement();
    const entryById = new Map(run.entries.map((entry) => [entry.id, entry]));
    for (const result of run.results) {
      const entry = entryById.get(result.checkId);
      expect(result.confidence, result.checkId).toBe(entry?.confidence);
      if (result.confidence === "clean") {
        expect(entry?.confidence, result.checkId).toBe("clean");
      }
    }
    // FP51-FIX-02 option A: the measured values reach `results` (was n/a before the fix)
    const byId = new Map(run.results.map((result) => [result.checkId, result]));
    expect(byId.get("D13")?.confidence).toBe("clean");
    expect(byId.get("D12")?.confidence).toBe("suspect");
    // the D-check row set is unchanged: 13 rows, while entries also carries the merge's extra ids
    expect(run.results).toHaveLength(13);
  });

  // FP51-FIX-02 (ACR-FACTORY-FP51-FIX-02-001 APPROVED, option A): for a check id
  // present in both arrays `results` and `entries` agree. This was registered as
  // `it.fails` while the defect existed (raw red form: evidence file
  // FP51-FIX-02-evidence/reports/failing-before-results-entries-agree.log,
  // `AssertionError: D12: expected 'n/a' to be 'suspect'`); the fix turns it into a
  // plain test, as the marker required.
  it("results and entries agree on every shared check id", async () => {
    const run = await runWithMeasurement();
    const entryById = new Map(run.entries.map((entry) => [entry.id, entry.confidence]));
    for (const result of run.results) {
      expect(result.confidence, result.checkId).toBe(entryById.get(result.checkId));
    }
  });
});
