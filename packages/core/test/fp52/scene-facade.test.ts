// FP52 §10 items 5, 7, 14, 15 + ACR-SCENE-STUDIO-001 (ST-05/ST-08): facade write
// path, 3-way AI landing merge (`prefer: "mine"`), exact-head resolution matrix,
// stale-document refusal, and write-time fail-closed matrix.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bindShotScene,
  computeContentHash,
  createCasByteStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getProjectHead,
  listSceneJournalEntries,
  openProjectStore,
  readSceneAiBase,
  readShotSceneBindings,
  runMigrations,
  sha256Prefixed,
  upsertProjectHead,
  type ProjectStoreConnection,
} from "@motion/project-store";
import type { DeliveryArtifactFacts, DeliveryExpectedSpec } from "@motion/verifier";
import type {
  AgentFacade,
  ArtifactProbePort,
  ExportInvoker,
  RenderStep,
  RendererAdapter,
  SessionContext,
} from "@motion/core";
import {
  createAgentFacade,
  createProjectCommandApi,
  resolveRendererAdapter,
  sha256OfFile,
} from "@motion/core";
import type { AdapterOutput } from "@motion/core/renderer-adapter";

import {
  canonicalizeSceneJson,
  validateMotionSceneValue,
  type MotionScene,
} from "../../src/motion-scene/index.js";
import { applyOps } from "../../src/scene-studio/index.js";
import { SCENE } from "./fixtures.js";

const PROJECT_ID = "proj-fp52-facade";
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };

let tempDir: string;
let framesDir: string;
let artifactDir: string;
let casRoot: string;
let connection: ProjectStoreConnection;
let ctx: SessionContext;
let capturedProps: Record<string, unknown> | undefined;

function fakeAdapter(): RendererAdapter {
  const rendererVersion = "test-1.0.0";
  const base = {
    rendererId: "remotion" as const,
    rendererVersion,
    preview_mode: "same_pipeline_lowq" as const,
    reference_eligible: true,
    diagnostics: [],
  };
  function writeFrame(frame: number): string {
    const path = join(framesDir, `frame-${frame}.png`);
    writeFileSync(path, Buffer.from(`frame:${frame}`));
    return sha256OfFile(path);
  }
  return resolveRendererAdapter({
    rendererId: "remotion",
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
  const path = join(framesDir, "render-step.png");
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
  writeFileSync(request.outputSpec.outputPath, Buffer.from("fake-export-bytes"));
  const contentHash = sha256OfFile(request.outputSpec.outputPath);
  const timelineHash = sha256Prefixed(JSON.stringify(request.timeline));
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
      path: request.outputSpec.outputPath,
      contentHash,
      sizeBytes: statSync(request.outputSpec.outputPath).size,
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
    integrity: { readable: true, sizeBytes: 1, contentHash: sha256Prefixed("artifact") },
    loudnessLufs: null,
    truePeakDbtp: null,
    silenceSegments: null,
    blackSegments: null,
    maskingWarnings: null,
  };
}

const artifactProbe: ArtifactProbePort = async (request) => ({
  renderedArtifactRef: { casRef: sha256Prefixed(`artifact:${request.targetRef}`) },
  facts: matchingFacts(request.expectedSpec),
});

function admitDocument(name: string): { ref: string; kind: string } {
  const registry = createRendererDocumentRegistry();
  registry.register({
    rendererId: "remotion",
    kind: "remotion-composition",
    versions: ["1"],
    validate: () => undefined,
  });
  const store = createRendererDocumentStore(connection, join(tempDir, `cas-${name}`), registry);
  const admitted = store.putRendererDocument({
    projectId: PROJECT_ID,
    rendererId: "remotion",
    kind: "remotion-composition",
    version: "1",
    bytes: new TextEncoder().encode(`registerRoot(() => null); // ${name}`),
    trustedSource: `facade-unit-test-${name}`,
  });
  return { ref: admitted.ref, kind: "remotion-composition" };
}

function makeFacade(options: {
  binding: { ref: string; kind: string };
  sceneHost: boolean;
}): AgentFacade {
  return createAgentFacade({
    connection,
    adapters: [fakeAdapter()],
    exportInvoker,
    outputSpec: { outputPath: join(artifactDir, "out.mp4"), format: "mp4" },
    finalArtifactDirectory: artifactDir,
    toolchainVersion: "node-22/test-toolchain",
    artifactProbe,
    defaultRendererBindingFor: () => ({
      rendererId: "remotion",
      document: { kind: options.binding.kind, ref: options.binding.ref },
    }),
    ...(options.sceneHost ? { motionScene: { casRoot } } : {}),
    renderStep,
    previewRender: async (request) => {
      capturedProps = request.effectInputProps as Record<string, unknown> | undefined;
      const output: AdapterOutput = {
        rendererId: "remotion",
        rendererVersion: "test-1.0.0",
        preview_mode: "same_pipeline_lowq",
        reference_eligible: true,
        diagnostics: [],
        kind: "frames",
        startFrame: 0,
        endFrame: request.config.durationInFrames,
        frames: Array.from({ length: request.config.durationInFrames }, (_, frame) => ({
          frame,
          contentHash: sha256Prefixed(`preview:${request.revisionId}:${frame}`),
          format: "png",
          diagnostics: [],
        })),
      };
      const workDirectory = join(
        tempDir,
        `preview-${request.sessionId.replace(/[^a-z0-9]/gi, "_")}`,
      );
      mkdirSync(workDirectory, { recursive: true });
      return { output, workDirectory };
    },
    now: () => 0,
  });
}

function scenePatch(params: Record<string, unknown>): {
  capability: { capabilityId: string; version: string; params: Record<string, unknown> }[];
} {
  return { capability: [{ capabilityId: "motion.scene", version: "1", params }] };
}

function sceneDocument(durationFrames = 90, fps = 30): MotionScene {
  const scene = JSON.parse(JSON.stringify(SCENE)) as MotionScene;
  (scene as { fps: number }).fps = fps;
  const main = scene.compositions.main;
  if (main !== undefined) {
    (main as { durationFrames: number }).durationFrames = durationFrames;
  }
  return scene;
}

function counts(): { capability: number; bindings: number } {
  const capability = connection.db
    .prepare("SELECT COUNT(*) AS n FROM capability_invocations WHERE shot_id LIKE ?")
    .get(`${PROJECT_ID}%`) as unknown as { n: number };
  const bindings = connection.db
    .prepare("SELECT COUNT(*) AS n FROM shot_scene_bindings WHERE project_id = ?")
    .get(PROJECT_ID) as unknown as { n: number };
  return { capability: capability.n, bindings: bindings.n };
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp52-facade-"));
  framesDir = join(tempDir, "frames");
  artifactDir = join(tempDir, "artifacts");
  casRoot = join(tempDir, "cas");
  mkdirSync(framesDir, { recursive: true });
  mkdirSync(artifactDir, { recursive: true });
  mkdirSync(casRoot, { recursive: true });
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  await createProjectCommandApi(connection).createProject({
    id: PROJECT_ID,
    composition: COMPOSITION,
    seed: 7,
  });
  const head = getProjectHead(connection, PROJECT_ID);
  ctx = { projectId: PROJECT_ID, headRevisionId: head === null ? "" : head.revisionId };
  capturedProps = undefined;
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP52 facade write path (§10 tests 5 and 15)", () => {
  it("persists only a marker plus a binding row in the same transaction", async () => {
    const facade = makeFacade({ binding: admitDocument("a"), sceneHost: true });
    const created = await facade.createShot(ctx, { durationFrames: 90 });
    const session = { ...ctx, headRevisionId: created.headRevisionId };
    const updated = await facade.updateShot(session, {
      shotId: created.shot.id,
      patch: scenePatch(sceneDocument() as unknown as Record<string, unknown>),
    });
    expect(updated.removed).toBe(false);
    const params = updated.shot?.capability?.[0]?.params as Record<string, unknown>;
    expect(Object.keys(params).sort()).toEqual(["kind", "sceneBytes", "sceneRef", "sceneVersion"]);
    expect(String(params.sceneRef)).toMatch(/^sha256:[0-9a-f]{64}$/);
    const head = getProjectHead(connection, PROJECT_ID)?.revisionId ?? "";
    const rows = readShotSceneBindings(connection, PROJECT_ID, created.shot.id, head);
    expect(rows.map((row) => row.sceneRef)).toEqual([params.sceneRef]);
    expect(JSON.stringify(params).includes('sceneVersion":"1","fps')).toBe(false);
    expect(readSceneAiBase(connection, PROJECT_ID, created.shot.id)?.sceneRef).toBe(
      params.sceneRef,
    );
  });

  it("3-way merges stale AI whole-document replacement over human Studio edits (prefer: mine)", async () => {
    const facade = makeFacade({ binding: admitDocument("m3"), sceneHost: true });
    const created = await facade.createShot(ctx, { durationFrames: 90 });
    const s1 = { ...ctx, headRevisionId: created.headRevisionId };
    const initial = sceneDocument();
    const u1 = await facade.updateShot(s1, {
      shotId: created.shot.id,
      patch: scenePatch(initial as unknown as Record<string, unknown>),
    });

    // Simulate a Studio human edit moving matteSrc from [300,300] to [340,300] while leaving ai_base = initial.
    const humanEdited = applyOps(initial, [
      {
        t: "track.setStatic",
        comp: "main",
        layerId: "matteSrc",
        prop: "position",
        value: [340, 300],
      },
    ]).scene;
    const humanBytes = new TextEncoder().encode(canonicalizeSceneJson(humanEdited));
    createCasByteStore(connection, casRoot).putObject(humanBytes);
    const humanRef = computeContentHash(humanBytes);
    const api = createProjectCommandApi(connection);
    await api.updateShot({
      shotId: created.shot.id,
      patch: {
        capability: [
          {
            capabilityId: "motion.scene",
            version: "1",
            params: {
              kind: "scene-ref",
              sceneRef: humanRef,
              sceneBytes: humanBytes.byteLength,
              sceneVersion: "1",
            },
          },
        ],
      },
      expectedHeadRevisionId: u1.headRevisionId,
      sceneBindingWriter: (c) => {
        bindShotScene(c, {
          projectId: PROJECT_ID,
          shotId: created.shot.id,
          revisionId: u1.headRevisionId,
          sceneRef: humanRef,
          sceneVersion: "1",
          sceneBytes: humanBytes.byteLength,
        });
      },
    });
    const rHuman = await api.commitRevisionIfHead({
      projectId: PROJECT_ID,
      expectedHeadRevisionId: u1.headRevisionId,
    });

    // Now AI sends a stale replacement based on `initial` (matteSrc still [300,300]) changing label text to "HI".
    const staleAi = JSON.parse(JSON.stringify(initial)) as MotionScene;
    const label = staleAi.compositions.main?.layers.find((l) => l.layerId === "label");
    if (label !== undefined && label.kind === "text") {
      (label.source as { text: string }).text = "HI";
    }
    const u2 = await facade.updateShot(
      { ...ctx, headRevisionId: rHuman.revisionId },
      {
        shotId: created.shot.id,
        patch: scenePatch(staleAi as unknown as Record<string, unknown>),
      },
    );

    const marker2 = u2.shot?.capability?.[0]?.params as { sceneRef: string };
    const landedBytes = createCasByteStore(connection, casRoot).readObject(marker2.sceneRef);
    const landed = validateMotionSceneValue(
      JSON.parse(new TextDecoder().decode(landedBytes)) as unknown,
    ).scene;
    const landedMatte = landed.compositions.main?.layers.find((l) => l.layerId === "matteSrc");
    const landedLabel = landed.compositions.main?.layers.find((l) => l.layerId === "label");
    expect(landedMatte?.transform.position).toEqual({ kind: "static", value: [340, 300] });
    expect(landedLabel?.kind === "text" ? landedLabel.source.text : "").toBe("HI");

    const journal = listSceneJournalEntries(connection, PROJECT_ID, created.shot.id);
    expect(journal.some((entry) => entry.actor === "ai")).toBe(true);
  });

  it("commits capability + revision + studioSync atomically and never collides on op_id when repeating an R1 -> R2 write after rollback", async () => {
    const facade = makeFacade({ binding: admitDocument("atomic-r1-r2"), sceneHost: true });
    const created = await facade.createShot(ctx, { durationFrames: 90 });
    const sceneA = sceneDocument();
    const u1 = await facade.updateShot(
      { ...ctx, headRevisionId: created.headRevisionId },
      {
        shotId: created.shot.id,
        patch: scenePatch(sceneA as unknown as Record<string, unknown>),
      },
    );
    const r1 = u1.headRevisionId;
    const r1BindingsBefore = readShotSceneBindings(connection, PROJECT_ID, created.shot.id, r1);
    expect(r1BindingsBefore).toHaveLength(1);

    const sceneB = JSON.parse(JSON.stringify(sceneA)) as MotionScene;
    const label = sceneB.compositions.main?.layers.find((l) => l.layerId === "label");
    if (label !== undefined && label.kind === "text") {
      (label.source as { text: string }).text = "SCENE_B";
    }
    const u2 = await facade.updateShot(
      { ...ctx, headRevisionId: r1 },
      {
        shotId: created.shot.id,
        patch: scenePatch(sceneB as unknown as Record<string, unknown>),
      },
    );
    const r2 = u2.headRevisionId;
    expect(r2).not.toBe(r1);
    // R1 binding set was NOT polluted with Scene B's ref during the R1 -> R2 transition!
    expect(readShotSceneBindings(connection, PROJECT_ID, created.shot.id, r1)).toEqual(
      r1BindingsBefore,
    );

    // Roll head back to R1 (and restore live shot row to R1 via Scene A write or direct head switch)
    await facade.updateShot(
      { ...ctx, headRevisionId: r2 },
      {
        shotId: created.shot.id,
        patch: scenePatch(sceneA as unknown as Record<string, unknown>),
      },
    );
    expect(getProjectHead(connection, PROJECT_ID)?.revisionId).toBe(r1);
    upsertProjectHead(connection, { projectId: PROJECT_ID, revisionId: r1 });

    // Re-apply identical Scene B (`R1 -> R2` again): monotonic `seq` in `opId` avoids UNIQUE collision!
    const u3 = await facade.updateShot(
      { ...ctx, headRevisionId: r1 },
      {
        shotId: created.shot.id,
        patch: scenePatch(sceneB as unknown as Record<string, unknown>),
      },
    );
    expect(u3.headRevisionId).toBe(r2);
    const aiEntries = listSceneJournalEntries(connection, PROJECT_ID, created.shot.id).filter(
      (e) => e.actor === "ai",
    );
    expect(aiEntries.length).toBeGreaterThanOrEqual(2);
    expect(new Set(aiEntries.map((e) => e.opId)).size).toBe(aiEntries.length);

    // Verify full single-transaction rollback if studioSync fails mid-transaction
    connection.db.exec(
      "CREATE TRIGGER fail_journal_once BEFORE INSERT ON scene_edit_journal BEGIN SELECT RAISE(ABORT, 'simulated-journal-failure'); END;",
    );
    const sceneC = JSON.parse(JSON.stringify(sceneA)) as MotionScene;
    const labelC = sceneC.compositions.main?.layers.find((l) => l.layerId === "label");
    if (labelC !== undefined && labelC.kind === "text") {
      (labelC.source as { text: string }).text = "SCENE_C";
    }
    await expect(
      facade.updateShot(
        { ...ctx, headRevisionId: r2 },
        {
          shotId: created.shot.id,
          patch: scenePatch(sceneC as unknown as Record<string, unknown>),
        },
      ),
    ).rejects.toThrow("simulated-journal-failure");
    connection.db.exec("DROP TRIGGER fail_journal_once;");
    // Head and R2 bindings remain completely intact (atomic rollback!)
    expect(getProjectHead(connection, PROJECT_ID)?.revisionId).toBe(r2);
  });

  it("refuses every invalid write with typed pointer paths and persists nothing", async () => {
    const facade = makeFacade({ binding: admitDocument("b"), sceneHost: true });
    const created = await facade.createShot(ctx, { durationFrames: 90 });
    const session = { ...ctx, headRevisionId: created.headRevisionId };
    const before = counts();
    const revisionsBefore = getProjectHead(connection, PROJECT_ID)?.revisionId;

    const unknownParent = sceneDocument() as unknown as Record<string, unknown>;
    (
      (unknownParent.compositions as Record<string, { layers: Record<string, unknown>[] }>).main
        .layers[1] as Record<string, unknown>
    ).parent = "nope";
    await expect(
      facade.updateShot(session, { shotId: created.shot.id, patch: scenePatch(unknownParent) }),
    ).rejects.toThrow();

    await expect(
      facade.updateShot(session, {
        shotId: created.shot.id,
        patch: scenePatch(sceneDocument(60) as unknown as Record<string, unknown>),
      }),
    ).rejects.toThrow(/duration/i);

    await expect(
      facade.updateShot(session, {
        shotId: created.shot.id,
        patch: scenePatch(sceneDocument(90, 24) as unknown as Record<string, unknown>),
      }),
    ).rejects.toThrow(/fps/i);

    await expect(
      facade.updateShot(session, {
        shotId: created.shot.id,
        patch: {
          capability: [
            {
              capabilityId: "motion.scene",
              version: "2",
              params: sceneDocument() as unknown as Record<string, unknown>,
            },
          ],
        },
      }),
    ).rejects.toThrow(/version/i);

    await expect(
      facade.updateShot(session, {
        shotId: created.shot.id,
        patch: {
          capability: [
            {
              capabilityId: "motion.scene",
              version: "1",
              params: sceneDocument() as unknown as Record<string, unknown>,
            },
            {
              capabilityId: "motion.scene",
              version: "1",
              params: sceneDocument() as unknown as Record<string, unknown>,
            },
          ],
        },
      }),
    ).rejects.toThrow(/MOTION_SCENE_DUPLICATE/);

    await expect(
      facade.updateShot(session, {
        shotId: created.shot.id,
        patch: scenePatch({ kind: "scene-ref", sceneRef: `sha256:${"c".repeat(64)}` }),
      }),
    ).rejects.toThrow(/motion-scene-binding-missing/);

    const after = counts();
    expect(after.capability).toBe(before.capability);
    expect(after.bindings).toBe(before.bindings);
    expect(getProjectHead(connection, PROJECT_ID)?.revisionId).toBe(revisionsBefore);
    expect(existsSync(join(casRoot, "."))).toBe(true);
  });

  it("refuses a motion.scene invocation when no Scene host is configured", async () => {
    const facade = makeFacade({ binding: admitDocument("c"), sceneHost: false });
    const created = await facade.createShot(ctx, { durationFrames: 90 });
    const session = { ...ctx, headRevisionId: created.headRevisionId };
    await expect(
      facade.updateShot(session, {
        shotId: created.shot.id,
        patch: scenePatch(sceneDocument() as unknown as Record<string, unknown>),
      }),
    ).rejects.toThrow(/MOTION_SCENE_HOST_UNAVAILABLE/);
  });
});

describe("FP52 exact-head resolution matrix (§10 test 7)", () => {
  async function writeScene(): Promise<{
    facade: AgentFacade;
    binding: { ref: string; kind: string };
    shotId: string;
    session: SessionContext;
    sceneRef: string;
  }> {
    const binding = admitDocument("d");
    const facade = makeFacade({ binding, sceneHost: true });
    const created = await facade.createShot(ctx, { durationFrames: 90 });
    const session = { ...ctx, headRevisionId: created.headRevisionId };
    const updated = await facade.updateShot(session, {
      shotId: created.shot.id,
      patch: scenePatch(sceneDocument() as unknown as Record<string, unknown>),
    });
    const sceneRef = String(
      (updated.shot?.capability?.[0]?.params as Record<string, unknown>).sceneRef,
    );
    return {
      facade,
      binding,
      shotId: created.shot.id,
      session: { ...ctx, headRevisionId: updated.headRevisionId },
      sceneRef,
    };
  }

  it("renders with the binding at the exact head", async () => {
    const { facade, shotId, session } = await writeScene();
    const preview = await facade.renderTarget(session, {
      targetRef: `shot:${shotId}`,
      mode: "preview",
    });
    expect(preview.ok).toBe(true);
    expect(capturedProps?.motionScene).toBeDefined();
  });

  it("refuses a missing binding, a mismatching binding and an unreadable CAS object", async () => {
    const { facade, shotId, session, sceneRef } = await writeScene();
    const head = getProjectHead(connection, PROJECT_ID)?.revisionId ?? "";

    connection.db
      .prepare(
        "DELETE FROM shot_scene_bindings WHERE project_id = ? AND shot_id = ? AND revision_id = ?",
      )
      .run(PROJECT_ID, shotId, head);
    let preview = await facade.renderTarget(session, {
      targetRef: `shot:${shotId}`,
      mode: "preview",
    });
    expect(preview.ok).toBe(false);
    if (preview.ok) throw new Error("expected refusal");
    expect(preview.reason).toBe("motion-scene-binding-missing");

    const alt = JSON.parse(JSON.stringify(sceneDocument())) as MotionScene;
    const card = alt.compositions.main?.layers.find((layer) => layer.layerId === "card");
    const position = card?.transform.position;
    if (position?.kind === "keyframes") {
      (position.keys[1] as { value: unknown }).value = [999, 111];
    }
    const altBytes = new TextEncoder().encode(canonicalizeSceneJson(alt));
    createCasByteStore(connection, casRoot).putObject(altBytes);
    bindShotScene(connection, {
      projectId: PROJECT_ID,
      shotId,
      revisionId: head,
      sceneRef: computeContentHash(altBytes),
      sceneVersion: "1",
      sceneBytes: altBytes.byteLength,
    });
    preview = await facade.renderTarget(session, { targetRef: `shot:${shotId}`, mode: "preview" });
    expect(preview.ok).toBe(false);
    if (preview.ok) throw new Error("expected refusal");
    expect(preview.reason).toBe("motion-scene-binding-mismatch");

    connection.db
      .prepare(
        "DELETE FROM shot_scene_bindings WHERE project_id = ? AND shot_id = ? AND revision_id = ?",
      )
      .run(PROJECT_ID, shotId, head);
    const rightBytes = new TextEncoder().encode(canonicalizeSceneJson(sceneDocument()));
    createCasByteStore(connection, casRoot).putObject(rightBytes);
    bindShotScene(connection, {
      projectId: PROJECT_ID,
      shotId,
      revisionId: head,
      sceneRef: computeContentHash(rightBytes),
      sceneVersion: "1",
      sceneBytes: rightBytes.byteLength,
    });
    const digest = sceneRef.slice("sha256:".length);
    const path = join(casRoot, digest.slice(0, 2), digest.slice(2));
    if (existsSync(path)) {
      rmSync(path, { force: true });
    }
    preview = await facade.renderTarget(session, { targetRef: `shot:${shotId}`, mode: "preview" });
    expect(preview.ok).toBe(false);
    if (preview.ok) throw new Error("expected refusal");
    expect(preview.reason).toBe("motion-scene-bytes-unavailable");
  });

  it("refuses a persisted marker when the root has no Scene host", async () => {
    const { binding, shotId, session } = await writeScene();
    const noHost = makeFacade({ binding, sceneHost: false });
    const preview = await noHost.renderTarget(session, {
      targetRef: `shot:${shotId}`,
      mode: "preview",
    });
    expect(preview.ok).toBe(false);
    if (preview.ok) throw new Error("expected refusal");
    expect(preview.reason).toBe("motion-scene-host-unavailable");
  });
});

describe("FP52 stale host document (§10 test 14)", () => {
  it("refuses a Scene shot bound to the pre-FP52 document at preview, export and project export", async () => {
    const first = admitDocument("f");
    const second = admitDocument("g");
    const writer = makeFacade({ binding: first, sceneHost: true });
    const created = await writer.createShot(ctx, { durationFrames: 90 });
    const session = { ...ctx, headRevisionId: created.headRevisionId };
    const updated = await writer.updateShot(session, {
      shotId: created.shot.id,
      patch: scenePatch(sceneDocument() as unknown as Record<string, unknown>),
    });
    const staleSession = { ...ctx, headRevisionId: updated.headRevisionId };
    const stale = makeFacade({ binding: second, sceneHost: true });
    for (const mode of ["preview", "export"] as const) {
      const outcome = await stale.renderTarget(staleSession, {
        targetRef: `shot:${created.shot.id}`,
        mode,
      });
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.reason).toBe("content-host-document-required");
    }
    const projectExport = await stale.exportProject!(staleSession);
    expect(projectExport.ok).toBe(false);
    if (projectExport.ok) throw new Error("expected refusal");
    expect(projectExport.reason).toBe("content-host-document-required");
    expect(readdirSync(artifactDir)).toEqual([]);
  });
});
