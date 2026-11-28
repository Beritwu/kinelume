// FP26-sequence-assembly-transitions — unit + seam tests.
//
// Authority: docs/construction/VM-FACTORY-001/FP26-sequence-assembly-transitions.md
// §10/§11 and ACR-FACTORY-FP26-001 (APPROVED 2026-10-15) §6/§8.
//
// Covers: sequence normalization (all negatives + idempotence), the two
// counterexamples (relaxed tolerance; insertion-order determinism), the
// frame-pure transition component (hand-computed weights + blends), the PNG
// codec round trip, and the project-level assembly over injected seams
// (single kinocut call, project receipt, fail-closed before any render).
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  openProjectStore,
  runMigrations,
  sha256Prefixed,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  blendRgbaFrames,
  classifyBoundary,
  composeTransitionFrame,
  createProjectCommandApi,
  crossShotTransitionComponent,
  decodePng,
  encodePng,
  exportProject,
  normalizeSequence,
  orderShots,
  sha256OfFile,
  transitionOverlapWeight,
  validateTransitionOut,
  type CreateShotInput,
  type ExportInvoker,
  type ExportInvokerResult,
  type ExportProjectOptions,
  type RenderedArtifact,
  type RendererAdapter,
  type RenderStep,
  type RgbaImage,
  resolveRendererAdapter,
  type ShotEntity,
} from "../src/index.js";

const COMPOSITION = { width: 4, height: 4, fps: 25, durationInFrames: 100 };
const SEED = 7;

let tempDir: string;
let connection: ProjectStoreConnection;

const PROJECT = "fp26-proj";

async function newProject(shots: readonly CreateShotInput[]): Promise<void> {
  const api = createProjectCommandApi(connection);
  await api.createProject({ id: PROJECT, composition: COMPOSITION, seed: SEED, assets: [] });
  for (const shot of shots) {
    await api.createShot(shot);
  }
}

function shot(
  id: string,
  order: number,
  startFrame: number,
  durationInFrames: number,
  transitionOut?: ShotEntity["transitionOut"],
): CreateShotInput {
  return {
    projectId: PROJECT,
    id,
    order,
    time: { startFrame, durationInFrames },
    renderer: {
      rendererId: "remotion",
      document: { kind: "remotion-composition", ref: sha256Prefixed(`doc:${id}`) },
    },
    acceptance: [],
    ...(transitionOut !== undefined ? { transitionOut } : {}),
  };
}

/** A 4x4 solid-colour RGBA frame. */
function solid(r: number, g: number, b: number): RgbaImage {
  const rgba = new Uint8Array(4 * 4 * 4);
  for (let i = 0; i < 16; i += 1) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return { width: 4, height: 4, rgba };
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "fp26-unit-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// normalizeSequence — positives
// ---------------------------------------------------------------------------

describe("normalizeSequence", () => {
  it("orders contiguous shots by `order` and totals their durations", async () => {
    await newProject([shot("a", 0, 0, 4), shot("b", 1, 4, 4), shot("c", 2, 8, 4)]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sequence.spans.map((s) => s.shotId)).toEqual(["a", "b", "c"]);
    expect(result.sequence.totalFrames).toBe(12);
    expect(result.sequence.spans.map((s) => s.deliveryStartFrame)).toEqual([0, 4, 8]);
    expect(result.sequence.spans.every((s) => s.overlapWithNextFrames === 0)).toBe(true);
  });

  it("accepts a declared integer overlap and subtracts it exactly once", async () => {
    await newProject([
      shot("a", 0, 0, 4, { toShotId: "b", kind: "crossfade", overlapFrames: 1 }),
      shot("b", 1, 3, 4, { toShotId: "c", kind: "push-left", overlapFrames: 2 }),
      shot("c", 2, 5, 4),
    ]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sequence.totalFrames).toBe(4 - 1 + (4 - 2) + 4);
    expect(result.sequence.spans.map((s) => s.deliveryStartFrame)).toEqual([0, 3, 5]);
    expect(result.sequence.spans[0]?.transitionOut).toEqual({
      toShotId: "b",
      kind: "crossfade",
      overlapFrames: 1,
    });
  });

  it("is idempotent: two normalizations of the same state are equal", async () => {
    await newProject([
      shot("a", 0, 0, 4, { toShotId: "b", kind: "crossfade", overlapFrames: 1 }),
      shot("b", 1, 3, 4),
    ]);
    const first = normalizeSequence(connection, PROJECT);
    const second = normalizeSequence(connection, PROJECT);
    expect(first).toEqual(second);
  });

  it("is order-authoritative: insertion order does not change the result", async () => {
    // Create b before a; `order` still decides.
    await newProject([shot("b", 1, 4, 4), shot("a", 0, 0, 4)]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.sequence.spans.map((s) => s.shotId)).toEqual(["a", "b"]);
  });

  it("rejects an empty project", async () => {
    await newProject([]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result).toMatchObject({ ok: false, code: "SEQUENCE_EMPTY" });
  });

  it("rejects duplicate `order` values", async () => {
    await newProject([shot("a", 0, 0, 4), shot("b", 0, 4, 4)]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result).toMatchObject({ ok: false, code: "SEQUENCE_DUPLICATE_ORDER" });
  });

  it("rejects a gap (tolerance 0)", async () => {
    await newProject([shot("a", 0, 0, 4), shot("b", 1, 5, 4)]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result).toMatchObject({ ok: false, code: "SEQUENCE_GAP" });
  });

  it("rejects an implicit overlap with no declared transition (tolerance 0)", async () => {
    await newProject([shot("a", 0, 0, 4), shot("b", 1, 3, 4)]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result).toMatchObject({ ok: false, code: "SEQUENCE_OVERLAP_NOT_DECLARED" });
  });

  it("rejects a non-integer overlapFrames stored in the (defensively re-validated) column", async () => {
    await newProject([shot("a", 0, 0, 4), shot("b", 1, 3, 4)]);
    // The command layer refuses a malformed transitionOut at write time; a
    // corrupt/legacy row is still re-validated by normalize (fail-closed).
    connection.db
      .prepare("UPDATE shots SET transition_out_json = ? WHERE id = ?")
      .run(JSON.stringify({ toShotId: "b", kind: "crossfade", overlapFrames: 1.5 }), "a");
    const result = normalizeSequence(connection, PROJECT);
    expect(result).toMatchObject({ ok: false, code: "SEQUENCE_NON_INTEGER_OVERLAP" });
  });

  it("rejects a transition to a missing shot", async () => {
    await newProject([
      shot("a", 0, 0, 4, { toShotId: "ghost", kind: "crossfade", overlapFrames: 1 }),
      shot("b", 1, 3, 4),
    ]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result).toMatchObject({ ok: false, code: "SEQUENCE_MISSING_TARGET" });
  });

  it("rejects a self transition", async () => {
    await newProject([shot("a", 0, 0, 4, { toShotId: "a", kind: "crossfade", overlapFrames: 1 })]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result).toMatchObject({ ok: false, code: "SEQUENCE_SELF_TRANSITION" });
  });

  it("rejects a circular transition", async () => {
    await newProject([
      shot("a", 0, 0, 4, { toShotId: "b", kind: "crossfade", overlapFrames: 1 }),
      shot("b", 1, 3, 4, { toShotId: "a", kind: "crossfade", overlapFrames: 1 }),
    ]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result).toMatchObject({ ok: false, code: "SEQUENCE_CIRCULAR" });
  });

  it("rejects an unknown transition kind stored in the (defensively re-validated) column", async () => {
    await newProject([shot("a", 0, 0, 4), shot("b", 1, 3, 4)]);
    connection.db
      .prepare("UPDATE shots SET transition_out_json = ? WHERE id = ?")
      .run(JSON.stringify({ toShotId: "b", kind: "fade", overlapFrames: 1 }), "a");
    const result = normalizeSequence(connection, PROJECT);
    expect(result).toMatchObject({ ok: false, code: "SEQUENCE_UNKNOWN_TRANSITION_KIND" });
  });

  it("rejects a declared overlap that does not match the frame arithmetic", async () => {
    await newProject([
      shot("a", 0, 0, 4, { toShotId: "b", kind: "crossfade", overlapFrames: 2 }),
      shot("b", 1, 3, 4),
    ]);
    const result = normalizeSequence(connection, PROJECT);
    expect(result).toMatchObject({ ok: false, code: "SEQUENCE_OVERLAP_MISMATCH" });
  });
});

// ---------------------------------------------------------------------------
// Counterexamples (node §反证)
// ---------------------------------------------------------------------------

describe("counterexamples", () => {
  it("(a) relaxing the tolerance makes the implicit-overlap rejection disappear", async () => {
    await newProject([shot("a", 0, 0, 4), shot("b", 1, 3, 4)]);

    // Production (tolerance 0) rejects.
    expect(normalizeSequence(connection, PROJECT)).toMatchObject({
      ok: false,
      code: "SEQUENCE_OVERLAP_NOT_DECLARED",
    });

    // The pure boundary classifier with a non-zero implicit-overlap tolerance no
    // longer rejects the same boundary: this is exactly the code path the
    // overlap-rejection test above asserts is strict. If tolerance were relaxed
    // in production, that test would fail.
    const relaxed = classifyBoundary({
      prevShotId: "a",
      nextShotId: "b",
      prevStart: 0,
      prevDuration: 4,
      nextStart: 3,
      declaredOverlap: null,
      implicitOverlapFrames: 1,
      gapToleranceFrames: 0,
    });
    expect(relaxed.ok).toBe(true);

    // And the whole normalization accepts it under the relaxed option.
    expect(normalizeSequence(connection, PROJECT, { implicitOverlapFrames: 1 }).ok).toBe(true);
  });

  it("(b) an insertion-order source changes the result (determinism is not free)", async () => {
    await newProject([shot("b", 1, 4, 4), shot("a", 0, 0, 4)]);
    // `readShotsForProject` returns rows already ordered by `order`, so the
    // dependence on the order source is demonstrated directly on a raw array
    // whose array order (insertion) differs from the `order` field.
    const raw = [
      { id: "b", order: 1 } as unknown as ShotEntity,
      { id: "a", order: 0 } as unknown as ShotEntity,
    ];
    expect(orderShots(raw, "order").map((s) => s.id)).toEqual(["a", "b"]);
    expect(orderShots(raw, "insertion").map((s) => s.id)).toEqual(["b", "a"]);

    // The production normalization is order-authoritative: it picks a before b.
    const byOrder = normalizeSequence(connection, PROJECT);
    expect(byOrder.ok).toBe(true);
    if (!byOrder.ok) return;
    expect(byOrder.sequence.spans.map((s) => s.shotId)).toEqual(["a", "b"]);
  });
});

// ---------------------------------------------------------------------------
// Transition component (frame purity)
// ---------------------------------------------------------------------------

describe("frame-pure transition component", () => {
  it("computes the hand-checked crossfade weights for a 2-frame overlap", () => {
    expect(transitionOverlapWeight("crossfade", 0, 2)).toBeCloseTo(1 / 3, 12);
    expect(transitionOverlapWeight("crossfade", 1, 2)).toBeCloseTo(2 / 3, 12);
    expect(transitionOverlapWeight("push-left", 0, 2)).toBeCloseTo(1 / 9, 12);
    expect(transitionOverlapWeight("push-left", 1, 2)).toBeCloseTo(4 / 9, 12);
    expect(transitionOverlapWeight("whip-pan", 0, 2)).toBeCloseTo(5 / 9, 12);
    expect(transitionOverlapWeight("whip-pan", 1, 2)).toBeCloseTo(8 / 9, 12);
  });

  it("blends frames exactly as hand-computed", () => {
    const red = solid(255, 0, 0);
    const blue = solid(0, 0, 255);
    const blended = composeTransitionFrame("crossfade", 0, 2, red, blue);
    // weight = 1/3 -> round(255 * 2/3) = 170, round(255 * 1/3) = 85.
    expect([...blended.rgba.slice(0, 4)]).toEqual([170, 0, 85, 255]);
    const full = blendRgbaFrames(red, blue, 1);
    expect([...full.rgba.slice(0, 4)]).toEqual([0, 0, 255, 255]);
  });

  it("the component returns a pure plan derived only from (kind, frame, overlap)", () => {
    const plan = crossShotTransitionComponent.render({
      time: 0,
      frame: 1,
      fps: 25,
      seed: SEED,
      rng: { seed: SEED, next: () => 0.5 },
      props: { kind: "crossfade", overlapFrames: 2, outgoing: solid(255, 0, 0), incoming: solid(0, 0, 255) },
    });
    expect(plan).toEqual({ kind: "crossfade", indexInOverlap: 1, overlapFrames: 2, incomingWeight: 2 / 3 });
    expect(crossShotTransitionComponent.readiness()).toEqual({ ready: true, pending: [] });
  });
});

// ---------------------------------------------------------------------------
// PNG codec round trip
// ---------------------------------------------------------------------------

describe("PNG codec", () => {
  it("round-trips an RGBA image byte-for-byte", () => {
    const image = solid(10, 20, 30);
    image.rgba[5] = 200;
    const decoded = decodePng(encodePng(image));
    expect(decoded.width).toBe(4);
    expect(decoded.height).toBe(4);
    expect([...decoded.rgba]).toEqual([...image.rgba]);
  });
});

describe("validateTransitionOut", () => {
  it("accepts a well-formed value and rejects the closed-set/integer violations", () => {
    expect(validateTransitionOut({ toShotId: "b", kind: "crossfade", overlapFrames: 2 })).toEqual({
      ok: true,
      value: { toShotId: "b", kind: "crossfade", overlapFrames: 2 },
    });
    expect(validateTransitionOut({ toShotId: "b", kind: "fade", overlapFrames: 2 })).toMatchObject({
      ok: false,
      code: "SEQUENCE_UNKNOWN_TRANSITION_KIND",
    });
    expect(validateTransitionOut({ toShotId: "b", kind: "crossfade", overlapFrames: 0 })).toMatchObject({
      ok: false,
      code: "SEQUENCE_NEGATIVE_OVERLAP",
    });
  });
});

// ---------------------------------------------------------------------------
// exportProject over injected seams
// ---------------------------------------------------------------------------

const COLORS: Readonly<Record<string, readonly [number, number, number]>> = {
  a: [255, 0, 0],
  b: [0, 0, 255],
  c: [0, 255, 0],
};

function makeAdapter(): RendererAdapter {
  return resolveRendererAdapter({
    rendererId: "remotion",
    rendererVersion: "fp26-test-1",
    capabilities: { still: true, range: true, video: false },
    renderStill: async (frame) => ({
      rendererId: "remotion",
      rendererVersion: "fp26-test-1",
      preview_mode: "same_pipeline_lowq",
      reference_eligible: true,
      diagnostics: [],
      kind: "still",
      frame,
      contentHash: sha256Prefixed(`still:${frame}`),
      format: "png",
    }),
    renderRange: async (startFrame, endFrame) => ({
      rendererId: "remotion",
      rendererVersion: "fp26-test-1",
      preview_mode: "same_pipeline_lowq",
      reference_eligible: true,
      diagnostics: [],
      kind: "frames",
      startFrame,
      endFrame,
      frames: [],
    }),
  });
}

function makeRenderStep(): RenderStep {
  return async (_selection, context) => ({
    artifacts: [],
    executedDocument: {
      ref: context.declaredDocument.ref,
      kind: context.declaredDocument.kind,
      version: "1",
      admissionId: 1,
    },
  });
}
void makeRenderStep;

/** Write `count` solid-colour PNG frames for a shot into a temp dir. */
function writeFrames(dir: string, shotId: string, count: number): RenderedArtifact[] {
  const color = COLORS[shotId] ?? [0, 0, 0];
  const artifacts: RenderedArtifact[] = [];
  for (let i = 0; i < count; i += 1) {
    const path = join(dir, `${shotId}-${i}.png`);
    writeFileSync(path, encodePng(solid(color[0], color[1], color[2])));
    artifacts.push({ path, contentHash: sha256OfFile(path), format: "png" });
  }
  return artifacts;
}

interface FakeInvoker {
  readonly invoker: ExportInvoker;
  readonly requests: { readonly timeline: Record<string, unknown> }[];
}

function makeInvoker(): FakeInvoker {
  const requests: { timeline: Record<string, unknown> }[] = [];
  const invoker: ExportInvoker = async (request): Promise<ExportInvokerResult> => {
    requests.push({ timeline: request.timeline as Record<string, unknown> });
    writeFileSync(request.outputSpec.outputPath, Buffer.from("fake-mp4-bytes"));
    return {
      inputTimelineHash: sha256Prefixed("timeline"),
      invocation: {
        operation: "edit",
        command: "kinocut",
        argv: ["edit"],
        kinocutVersion: "1.16.1",
        timelineHash: sha256Prefixed("timeline"),
      },
      output: {
        path: request.outputSpec.outputPath,
        contentHash: sha256OfFile(request.outputSpec.outputPath),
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
  return { invoker, requests };
}

async function registerDocument(shotId: string): Promise<void> {
  connection.db
    .prepare(
      "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
    )
    .run(sha256Prefixed(`doc:${shotId}`), "renderer-document", `${shotId}.json`, new Date().toISOString());
}

describe("exportProject", () => {
  it("assembles three shots plus a declared overlap into ONE delivery with a project receipt", async () => {
    await newProject([
      shot("a", 0, 0, 4, { toShotId: "b", kind: "crossfade", overlapFrames: 1 }),
      shot("b", 1, 3, 4, { toShotId: "c", kind: "crossfade", overlapFrames: 2 }),
      shot("c", 2, 5, 4),
    ]);
    for (const id of ["a", "b", "c"]) {
      await registerDocument(id);
    }
    const framesDir = join(tempDir, "frames");
    mkdirSync(framesDir, { recursive: true });
    const perShot: Record<string, RenderedArtifact[]> = {
      a: writeFrames(framesDir, "a", 4),
      b: writeFrames(framesDir, "b", 4),
      c: writeFrames(framesDir, "c", 4),
    };
    const invoker = makeInvoker();
    const renderStep: RenderStep = async (_selection, context) => ({
      artifacts: perShot[context.shotId] ?? [],
      executedDocument: {
        ref: context.declaredDocument.ref,
        kind: context.declaredDocument.kind,
        version: "1",
        admissionId: 1,
      },
    });
    const outputDir = join(tempDir, "artifacts");
    mkdirSync(outputDir, { recursive: true });

    const options: ExportProjectOptions = {
      requirement: { assetForm: "procedural-2d" },
      adapters: [makeAdapter()],
      exportInvoker: invoker.invoker,
      toolchainVersion: "fp26-unit",
      outputSpec: { outputPath: join(outputDir, "delivery.mp4"), format: "mp4" },
      finalArtifactDirectory: outputDir,
      renderStep,
    };
    const outcome = await exportProject(connection, PROJECT, "", options);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    // normalized total = (4-1) + (4-2) + 4 = 9
    expect(outcome.receipt.totalFrames).toBe(9);
    expect(outcome.receipt.shots.map((s) => s.shotId)).toEqual(["a", "b", "c"]);
    expect(outcome.receipt.shots.map((s) => s.deliveryStartFrame)).toEqual([0, 3, 5]);
    expect(outcome.receipt.shots.every((s) => s.compositionId.startsWith("sha256:"))).toBe(true);
    expect(outcome.receipt.shots[0]?.transitionOut).toMatchObject({ kind: "crossfade", overlapFrames: 1 });

    // Exactly one kinocut invocation, over the whole delivery.
    expect(invoker.requests).toHaveLength(1);
    const timeline = invoker.requests[0]?.timeline as {
      duration: number;
      tracks: { clips: unknown[] }[];
    };
    expect(timeline.tracks[0]?.clips).toHaveLength(9);
    expect(timeline.duration).toBeCloseTo(9 / COMPOSITION.fps, 12);
  });

  it("fails closed BEFORE any render when the sequence is invalid", async () => {
    await newProject([shot("a", 0, 0, 4), shot("b", 1, 3, 4)]); // implicit overlap
    let renderStepCalls = 0;
    const invoker = makeInvoker();
    const outputDir = join(tempDir, "artifacts");
    mkdirSync(outputDir, { recursive: true });
    const options: ExportProjectOptions = {
      requirement: { assetForm: "procedural-2d" },
      adapters: [makeAdapter()],
      exportInvoker: invoker.invoker,
      toolchainVersion: "fp26-unit",
      outputSpec: { outputPath: join(outputDir, "delivery.mp4"), format: "mp4" },
      finalArtifactDirectory: outputDir,
      renderStep: (async () => {
        renderStepCalls += 1;
        return { artifacts: [], executedDocument: { ref: "x", kind: "y", version: "1", admissionId: 1 } };
      }) as RenderStep,
    };
    const outcome = await exportProject(connection, PROJECT, "", options);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.stage).toBe("validate");
    expect(outcome.reason).toBe("EXPORT_PROJECT_SEQUENCE_REJECTED");
    expect(renderStepCalls).toBe(0);
    expect(invoker.requests).toHaveLength(0);
  });
});
