// N05-05 Atomic Export + Provenance Receipt — tests.
//
// Covers node document §10 (Tests Required) and §11 (Acceptance Criteria), plus
// the ARCHITECTURE.md §7-4 ruling that the *actually selected* renderer (a
// fallback hit included) enters the provenance receipt.
//
// The per-node test file lives under `src/` because the frozen root
// `vitest.config.ts` discovers only `packages/*/src/**/*.test.ts` (N01-03), the
// same precedent N02-05/N05-03 follow.
//
// Boundary note: `@motion/core` must not import `@motion/export-ffmpeg`
// (ARCHITECTURE.md §9, N01-06 rule B), so the N05-04 seam is exercised through
// an injected fake invoker that writes a real artifact file on disk (real bytes,
// real content hash) without invoking kinocut/FFmpeg. The real kinocut path is
// covered by N05-04's own gated e2e and N05-07's harness.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import {
  bindShotMedia,
  getEdgesTo,
  getLatestRevision,
  getProjectHead,
  insertRevision,
  listRevisionHistory,
  openProjectStore,
  recordEdge,
  runMigrations,
  traceLineage,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createProjectCommandApi } from "../commands/index.js";
import { readProjectEntity } from "../commands/read-model.js";
import type {
  ContentHash,
  FramesAdapterOutput,
  RendererAdapter,
  StillAdapterOutput,
} from "../renderer-adapter/index.js";
import { resolveRendererAdapter } from "../renderer-adapter/index.js";
import {
  performAtomicExport,
  readExportReceipt,
  sha256OfBuffer,
  sha256OfFile,
  type AtomicExportOptions,
  type ExportInvoker,
  type ExportInvokerResult,
  type RenderedArtifact,
  type RenderStep,
  type RenderStepResult,
} from "./index.js";

const PROJECT_ID = "proj-n05-05";
const SHOT_ID = "shot-1";
const CANVAS_VERSION = "chrome-1.2.3";
const REMOTION_VERSION = "4.0.533";
const SEED = 42;
const TOOLCHAIN = "node-22/chrome-1.2.3/ffmpeg-7";
const RECORDED_AT = "2026-02-01T00:00:00.000Z";
const ASSET_HASH = `sha256:${"a".repeat(64)}`;
const FOREIGN_ASSET_HASH = `sha256:${"f".repeat(64)}`;

const COMPOSITION = { width: 64, height: 64, fps: 30, durationInFrames: 90, background: "#000" };

const ERROR_ENVELOPE: DiagnosticEnvelope = {
  phase: "capture",
  severity: "error",
  code: "FRAME_CAPTURE_FAILED",
  message: "synthetic capture failure",
};

const HASH_A = `sha256:${"a".repeat(64)}`;
const HASH_B = `sha256:${"b".repeat(64)}`;
const HASH_ZERO: ContentHash = `sha256:${"0".repeat(64)}`;
const CONTENT_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

type Behavior = "success" | "error";

function stillOutput(rendererId: string, rendererVersion: string): StillAdapterOutput {
  return {
    kind: "still",
    rendererId,
    rendererVersion,
    preview_mode: "same_pipeline_lowq",
    reference_eligible: true,
    diagnostics: [],
    frame: 0,
    contentHash: HASH_ZERO,
    format: "png",
  };
}

function frameBytes(frame: number): Buffer {
  return Buffer.from(`canvas-frame-${frame}`);
}

function framesOutput(rendererId: string, rendererVersion: string): FramesAdapterOutput {
  return {
    kind: "frames",
    rendererId,
    rendererVersion,
    preview_mode: "same_pipeline_lowq",
    reference_eligible: true,
    diagnostics: [],
    startFrame: 0,
    endFrame: 3,
    frames: [0, 1, 2].map((frame) => ({
      frame,
      contentHash: sha256OfBuffer(frameBytes(frame)),
      format: "png",
      diagnostics: [],
    })),
  };
}

function makeAdapter(rendererId: string, rendererVersion: string, behavior: Behavior): RendererAdapter {
  // Route the fake through the single mandatory access entry so it satisfies the
  // N05-03 fail-closed adapter trust gate (F-NEW-02), exactly like a production
  // renderer adapter.
  return resolveRendererAdapter({
    rendererId,
    rendererVersion,
    capabilities: { still: true, range: true, video: false },
    async renderStill(): Promise<StillAdapterOutput> {
      const output = stillOutput(rendererId, rendererVersion);
      return behavior === "error" ? { ...output, diagnostics: [ERROR_ENVELOPE] } : output;
    },
    async renderRange(): Promise<FramesAdapterOutput> {
      return framesOutput(rendererId, rendererVersion);
    },
  });
}

const canvasSuccess = makeAdapter("canvas", CANVAS_VERSION, "success");
const remotionSuccess = makeAdapter("remotion", REMOTION_VERSION, "success");

interface FakeInvoker {
  readonly invoker: ExportInvoker;
  readonly calls: number[];
}

function makeInvoker(mode: "success" | "throw"): FakeInvoker {
  const calls: number[] = [];
  const invoker: ExportInvoker = async (request): Promise<ExportInvokerResult> => {
    calls.push(calls.length);
    if (mode === "throw") {
      throw new Error("kinocut unavailable (simulated)");
    }
    const bytes = Buffer.from(`kinocut-output-${calls.length}`);
    writeFileSync(request.outputSpec.outputPath, bytes);
    const contentHash = sha256OfBuffer(bytes);
    return {
      inputTimelineHash: HASH_B,
      invocation: {
        operation: "edit",
        command: "kino",
        argv: ["--format", "json", "edit", "<timeline>", "-o", request.outputSpec.outputPath],
        kinocutVersion: "1.16.0",
        timelineHash: HASH_B,
      },
      output: {
        path: request.outputSpec.outputPath,
        contentHash,
        sizeBytes: bytes.byteLength,
        mimeType: "video/mp4",
        durationSeconds: 1,
        resolution: "64x64",
      },
      resourceUsage: { wallClockMs: 5, stdoutBytes: 10, stderrBytes: 0, timelineBytes: 20 },
      frameEvidence: null,
      diagnostics: [],
    };
  };
  return { invoker, calls };
}

/**
 * Like {@link makeInvoker} but always writes the *same* bytes, so a repeated
 * export produces byte-identical output (the N02-04 dedup path) and lets a test
 * observe revision idempotency without the artifact changing between rounds.
 */
function makeStableInvoker(): FakeInvoker {
  const calls: number[] = [];
  const invoker: ExportInvoker = async (request): Promise<ExportInvokerResult> => {
    calls.push(calls.length);
    const bytes = Buffer.from("kinocut-stable-output");
    writeFileSync(request.outputSpec.outputPath, bytes);
    const contentHash = sha256OfBuffer(bytes);
    return {
      inputTimelineHash: HASH_B,
      invocation: {
        operation: "edit",
        command: "kino",
        argv: ["--format", "json", "edit", "<timeline>", "-o", request.outputSpec.outputPath],
        kinocutVersion: "1.16.0",
        timelineHash: HASH_B,
      },
      output: {
        path: request.outputSpec.outputPath,
        contentHash,
        sizeBytes: bytes.byteLength,
        mimeType: "video/mp4",
        durationSeconds: 1,
        resolution: "64x64",
      },
      resourceUsage: { wallClockMs: 5, stdoutBytes: 10, stderrBytes: 0, timelineBytes: 20 },
      frameEvidence: null,
      diagnostics: [],
    };
  };
  return { invoker, calls };
}

let tempDir: string;
let workDir: string;
let finalDir: string;

function openSeededStore(name: string, withRevision: boolean): ProjectStoreConnection {
  const connection = openProjectStore(join(tempDir, `${name}.sqlite`));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT_ID, "0.1", JSON.stringify(COMPOSITION), SEED);
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 30);
  connection.db
    .prepare(
      "INSERT INTO renderer_bindings " +
        "(shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
        "VALUES (?, ?, ?, ?, NULL)",
    )
    .run(SHOT_ID, "canvas", "scene", ASSET_HASH);
  connection.db
    .prepare(
      "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) " +
        "VALUES (?, ?, ?, ?)",
    )
    .run(ASSET_HASH, "image", "assets/aa/asset.png", RECORDED_AT);
  // A registered asset the Shot does NOT reference: forging bait for
  // N05-05-FIX-03. It is registered in cas_assets, so only the binding check can
  // reject it.
  connection.db
    .prepare(
      "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) " +
        "VALUES (?, ?, ?, ?)",
    )
    .run(FOREIGN_ASSET_HASH, "image", "assets/ff/foreign.png", RECORDED_AT);

  if (withRevision) {
    const project = readProjectEntity(connection, PROJECT_ID);
    if (project === null) throw new Error("seed project missing");
    const revision = insertRevision(connection, {
      projectId: PROJECT_ID,
      snapshot: project as unknown as Record<string, unknown>,
      parentRevisionId: null,
      createdAt: RECORDED_AT,
    });
    // The declared binding edge (`asset -> shot`) is recorded on Shot create in
    // the real flow; this direct-seeded store reproduces it so the declared
    // lineage is reconstructable (ACR-FACTORY-FP03-001 §6.3).
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "asset",
      fromNodeId: ASSET_HASH,
      toNodeKind: "shot",
      toNodeId: SHOT_ID,
      revisionId: revision.revisionId,
      recordedAt: RECORDED_AT,
    });
  }
  return connection;
}

/**
 * Seed a store whose canonical head does NOT yet cover the Shot: the revision is
 * committed from the *project-only* snapshot, then the Shot is written directly
 * (no revision), exactly mirroring the real `createProject` → `createShot`
 * sequence — `createShot` records provenance under the current revision but does
 * NOT advance the head. This is the state a real export starts from.
 */
function openSeededStoreWithStaleHead(name: string): ProjectStoreConnection {
  const connection = openProjectStore(join(tempDir, `${name}.sqlite`));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT_ID, "0.1", JSON.stringify(COMPOSITION), SEED);
  const projectOnly = readProjectEntity(connection, PROJECT_ID);
  if (projectOnly === null) throw new Error("seed project missing");
  insertRevision(connection, {
    projectId: PROJECT_ID,
    snapshot: projectOnly as unknown as Record<string, unknown>,
    parentRevisionId: null,
    createdAt: RECORDED_AT,
  });
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 30);
  connection.db
    .prepare(
      "INSERT INTO renderer_bindings " +
        "(shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
        "VALUES (?, ?, ?, ?, NULL)",
    )
    .run(SHOT_ID, "canvas", "scene", ASSET_HASH);
  connection.db
    .prepare(
      "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) " +
        "VALUES (?, ?, ?, ?)",
    )
    .run(ASSET_HASH, "image", "assets/aa/asset.png", RECORDED_AT);
  return connection;
}

/**
 * Seed a store whose Shot names a renderer document ref that is *not* registered
 * in `cas_assets`, to exercise the registration half of the N05-05-FIX-03
 * source-asset binding check.
 */
function openSeededStoreWithUnregisteredRef(name: string): ProjectStoreConnection {
  const connection = openProjectStore(join(tempDir, `${name}.sqlite`));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT_ID, "0.1", JSON.stringify(COMPOSITION), SEED);
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 30);
  connection.db
    .prepare(
      "INSERT INTO renderer_bindings " +
        "(shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
        "VALUES (?, ?, ?, ?, NULL)",
    )
    .run(SHOT_ID, "canvas", "scene", HASH_B);
  // HASH_B is deliberately NOT inserted into cas_assets.
  return connection;
}

function edgeCount(connection: ProjectStoreConnection): number {
  const row = connection.db
    .prepare("SELECT COUNT(*) AS n FROM provenance_edges")
    .get() as { n: number };
  return row.n;
}

function writeRenderedArtifact(name: string, bytes: Buffer): RenderedArtifact {
  const path = join(workDir, name);
  writeFileSync(path, bytes);
  return { path, contentHash: sha256OfBuffer(bytes), format: "png" };
}

function baseOptions(overrides: Partial<AtomicExportOptions> = {}): AtomicExportOptions {
  const { renderedArtifacts, renderStep: explicitStep, ...rest } = overrides;
  // ACR-FACTORY-FP03-001 §6.1: a successful export needs executed-document
  // evidence equal to the Shot's declared ref (ASSET_HASH here). Tests that
  // supply pre-rendered artifacts get a document-driven step wrapping them.
  const renderStep =
    explicitStep ??
    (renderedArtifacts !== undefined ? renderStepFrom(renderedArtifacts) : undefined);
  return {
    requirement: { assetForm: "procedural-2d" },
    adapters: [canvasSuccess, remotionSuccess],
    exportInvoker: makeInvoker("success").invoker,
    toolchainVersion: TOOLCHAIN,
    outputSpec: { outputPath: join(finalDir, "delivery.mp4"), format: "mp4", quality: "high" },
    finalArtifactDirectory: finalDir,
    recordedAt: RECORDED_AT,
    ...(renderStep !== undefined ? { renderStep } : {}),
    ...rest,
  };
}

/** Wrap pre-rendered artifacts as a document-driven step (declared ref by default). */
function renderStepFrom(
  artifacts: readonly RenderedArtifact[],
  executedRef: string = ASSET_HASH,
): RenderStep {
  return async (): Promise<RenderStepResult> => ({
    artifacts,
    executedDocument: { ref: executedRef, kind: "scene", version: "1", admissionId: -1 },
  });
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n05-05-"));
  workDir = mkdtempSync(join(tmpdir(), "motion-n05-05-work-"));
  finalDir = mkdtempSync(join(tmpdir(), "motion-n05-05-final-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
  rmSync(finalDir, { recursive: true, force: true });
});

describe("N05-05 §10/§11 — atomic export + provenance receipt", () => {
  it("§11.1/§10.1: a kinocut failure leaves the final-artifact reference unchanged (atomicity)", async () => {
    const connection = openSeededStore("atomic-fail", true);
    try {
      const beforeEdges = edgeCount(connection);
      const beforeRevision = getLatestRevision(connection, PROJECT_ID);

      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const fake = makeInvoker("throw");
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ exportInvoker: fake.invoker, renderedArtifacts: [artifact] }),
      );

      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected failure");
      expect(outcome.stage).toBe("export");

      expect(edgeCount(connection)).toBe(beforeEdges);
      expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(beforeRevision?.revisionId);
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("FP16-AUDIT-001: a preview-classed artifact handed to the delivery path is refused with PREVIEW_NOT_DELIVERABLE and nothing is published", async () => {
    const connection = openSeededStore("preview-refused", true);
    try {
      const beforeEdges = edgeCount(connection);
      const beforeRevision = getLatestRevision(connection, PROJECT_ID);

      const artifact = writeRenderedArtifact("preview-0.png", Buffer.from("preview-frame"));
      // The preview session stamps its artifacts preview: true (asPreviewOutput /
      // PREVIEW_ARTIFACT_CLASS). Handing such an artifact to the delivery pipeline
      // proves the gate refuses it before any file move or receipt.
      const previewArtifact: RenderedArtifact = { ...artifact, preview: true };
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderedArtifacts: [previewArtifact] }),
      );

      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.stage).toBe("publish");
      expect(outcome.reason).toBe("PREVIEW_NOT_DELIVERABLE");
      expect(edgeCount(connection)).toBe(beforeEdges);
      expect(getLatestRevision(connection, PROJECT_ID)?.revisionId).toBe(beforeRevision?.revisionId);
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });



  it("§11.2/§10.2: a successful export records the full asset→shot→render→composition→final chain", async () => {
    const connection = openSeededStore("success-chain", true);
    try {
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const fake = makeInvoker("success");
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ exportInvoker: fake.invoker, renderedArtifacts: [artifact] }),
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error("expected success");
      const { receipt } = outcome;

      expect(receipt.chain.map((node) => node.nodeKind)).toEqual([
        "asset",
        "shot",
        "render_job",
        "composition",
        "final_artifact",
      ]);
      expect(receipt.sourceAssets).toEqual([ASSET_HASH]);

      const trace = readExportReceipt(connection, receipt.finalArtifact.contentHash);
      expect(trace.chain.map((node) => node.nodeKind)).toEqual([
        "asset",
        "shot",
        "render_job",
        "composition",
        "final_artifact",
      ]);
      expect(trace.renderer?.selectedRendererId).toBe("remotion");

      expect(getEdgesTo(connection, "composition", receipt.compositionId)).toHaveLength(1);
      expect(getEdgesTo(connection, "final_artifact", receipt.finalArtifact.contentHash)).toHaveLength(1);
    } finally {
      connection.close();
    }
  });

  it("§11.3/§10.2: the receipt records the single selected host renderer (no fallback exists)", async () => {
    const connection = openSeededStore("no-fallback", true);
    try {
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const fake = makeInvoker("success");
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({
          adapters: [remotionSuccess],
          exportInvoker: fake.invoker,
          renderedArtifacts: [artifact],
        }),
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error("expected success");
      const { receipt } = outcome;

      expect(receipt.renderer.preferredRendererId).toBe("remotion");
      expect(receipt.renderer.selectedRendererId).toBe("remotion");
      expect(receipt.renderer.fallbackOccurred).toBe(false);

      const trace = readExportReceipt(connection, receipt.finalArtifact.contentHash);
      expect(trace.renderer?.selectedRendererId).toBe("remotion");

      const environmentEdges = trace.edges.filter((edge) => edge.edgeKind === "environment");
      expect(environmentEdges).toHaveLength(1);
      expect(environmentEdges[0]?.fromNodeId).toBe("remotion");
    } finally {
      connection.close();
    }
  });

  it("§11.4/§10.3: the published artifact is content-addressed on disk and matches the receipt", async () => {
    const connection = openSeededStore("publish", true);
    try {
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderedArtifacts: [artifact] }),
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error("expected success");
      const { receipt } = outcome;

      expect(receipt.finalArtifact.contentHash).toMatch(CONTENT_HASH_PATTERN);
      expect(receipt.finalArtifact.path.startsWith(finalDir)).toBe(true);
      expect(receipt.finalArtifact.sizeBytes).toBeGreaterThan(0);
      expect(sha256OfFile(receipt.finalArtifact.path)).toBe(receipt.finalArtifact.contentHash);

      // A rollback revision anchor must be reachable and hold the receipt edges.
      const latest = getLatestRevision(connection, PROJECT_ID);
      expect(latest).not.toBeNull();
      expect(receipt.revisionId).toBe(latest?.revisionId);
      // Declared (`asset -> shot`) + executed (`asset -> render_job`) + shot ->
      // render_job + render_job -> composition + composition -> final + the
      // environment edge = 6.
      expect(traceLineage(connection, "final_artifact", receipt.finalArtifact.contentHash, "upstream"))
        .toHaveLength(6);
    } finally {
      connection.close();
    }
  });

  it("§10: a rendered artifact with a mismatched content hash fails before export and writes nothing", async () => {
    const connection = openSeededStore("integrity", true);
    try {
      const beforeEdges = edgeCount(connection);
      const bad: RenderedArtifact = {
        path: writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0")).path,
        contentHash: HASH_A,
        format: "png",
      };
      const fake = makeInvoker("success");
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ exportInvoker: fake.invoker, renderedArtifacts: [bad] }),
      );

      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected failure");
      expect(outcome.stage).toBe("render");
      expect(fake.calls).toHaveLength(0);
      expect(edgeCount(connection)).toBe(beforeEdges);
    } finally {
      connection.close();
    }
  });

  it("§10: a requirement with no rule match fails at selection without touching Project state", async () => {
    const connection = openSeededStore("no-match", true);
    try {
      const beforeEdges = edgeCount(connection);
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({
          requirement: { assetForm: "3d" },
          renderedArtifacts: [artifact],
        }),
      );

      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected failure");
      expect(outcome.stage).toBe("selection");
      expect(edgeCount(connection)).toBe(beforeEdges);
    } finally {
      connection.close();
    }
  });

  it("§10: the render step drives the N05-01 adapter and its frames become the exported artifacts", async () => {
    const connection = openSeededStore("render-step", true);
    try {
      const artifacts = [0, 1, 2].map((frame) => {
        const path = join(workDir, `ranged-${frame}.png`);
        writeFileSync(path, frameBytes(frame));
        return { path, contentHash: sha256OfBuffer(frameBytes(frame)), format: "png" };
      });

      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: renderStepFrom(artifacts) }),
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error("expected success");
      expect(outcome.receipt.renderedArtifacts).toHaveLength(3);
      // ACR-FACTORY-FP03-001 §6.1: the receipt carries the declared AND the
      // executed identity, equal here because the step executed the declared ref.
      expect(outcome.receipt.declaredDocumentRef).toBe(ASSET_HASH);
      expect(outcome.receipt.executedDocumentRef).toBe(ASSET_HASH);
    } finally {
      connection.close();
    }
  });

  it("§10.4/§11.5: the orchestration contains no FFmpeg call site and reaches post-processing only via N05-04", async () => {
    const sourceDir = fileURLToPath(new URL(".", import.meta.url));
    const sources = readdirSync(sourceDir).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    );
    const forbidden = [
      /node:child_process/,
      /\bexecFileSync\s*\(/,
      /\bspawnSync\s*\(/,
      /\bexecSync\s*\(/,
      /filter_complex/,
      /-vf\b/,
      /(?:from|require\()\s*["']@motion\/export-ffmpeg/,
    ];
    for (const name of sources) {
      const text = readFileSync(join(sourceDir, name), "utf8");
      for (const pattern of forbidden) {
        expect(pattern.test(text), `${name} must not match ${pattern}`).toBe(false);
      }
    }

    const connection = openSeededStore("no-bypass", true);
    try {
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const fake = makeInvoker("success");
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ exportInvoker: fake.invoker, renderedArtifacts: [artifact] }),
      );
      expect(outcome.ok).toBe(true);
      // Exactly one post-processing call, and it went through the injected seam.
      expect(fake.calls).toHaveLength(1);
    } finally {
      connection.close();
    }
  });

  it("FP03 §6.2: the orchestrator derives sourceAssets from the Shot's declared ref (no caller list)", async () => {
    const connection = openSeededStore("declared-source", true);
    try {
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderedArtifacts: [artifact] }),
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error("expected success");
      // The only source asset is the Shot's own declared document ref; the
      // FOREIGN_ASSET_HASH (registered in cas_assets but not the Shot's ref) can
      // no longer be injected as lineage at all — the option is gone.
      expect(outcome.receipt.sourceAssets).toEqual([ASSET_HASH]);
      expect(outcome.receipt.sourceAssets).not.toContain(FOREIGN_ASSET_HASH);
    } finally {
      connection.close();
    }
  });

  it("FP03 §6.1: the Shot's declared ref is refused at validate when it is not a known asset reference (legacy)", async () => {
    const connection = openSeededStoreWithUnregisteredRef("unregistered-ref");
    try {
      const beforeEdges = edgeCount(connection);
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const fake = makeInvoker("success");
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({
          exportInvoker: fake.invoker,
          // HASH_B is the shot's renderer document ref but is neither a cas_asset
          // nor an admitted renderer document: a legacy declaration, refused
          // before any render.
          renderedArtifacts: [artifact],
        }),
      );

      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected failure");
      expect(outcome.stage).toBe("validate");
      expect(outcome.reason).toBe("EXPORT_DECLARED_DOCUMENT_UNREGISTERED");
      expect(fake.calls).toHaveLength(0);
      expect(edgeCount(connection)).toBe(beforeEdges);
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("N05-05-FIX-01 F2: a commit failure after a dedup publish must NOT delete the pre-existing artifact", async () => {
    const connection = openSeededStoreWithStaleHead("dedup-commit-fail");
    try {
      // A prior legitimate publication of the exact same bytes already sits at
      // the content-addressed final path, so this round's publish is a dedup hit
      // (`createdNew === false`) and must not be compensated away.
      const publishedBytes = Buffer.from("kinocut-dedup-output");
      const publishedHash = sha256OfBuffer(publishedBytes);
      const finalName = `${publishedHash.slice("sha256:".length)}.mp4`;
      const preexistingPath = join(finalDir, finalName);
      writeFileSync(preexistingPath, publishedBytes);

      const commands = createProjectCommandApi(connection);
      const racedHead = getProjectHead(connection, PROJECT_ID)?.revisionId;
      if (racedHead === undefined) throw new Error("expected a seeded head");

      let didRace = false;
      const racingDedupInvoker: ExportInvoker = async (request): Promise<ExportInvokerResult> => {
        if (!didRace) {
          didRace = true;
          // A concurrent writer advances the head while this export renders, so
          // the publication commit loses the CAS race *after* the dedup publish.
          await commands.commitRevisionIfHead({
            projectId: PROJECT_ID,
            expectedHeadRevisionId: racedHead,
          });
        }
        writeFileSync(request.outputSpec.outputPath, publishedBytes);
        return {
          inputTimelineHash: HASH_B,
          invocation: {
            operation: "edit",
            command: "kino",
            argv: ["--format", "json", "edit", "<timeline>", "-o", request.outputSpec.outputPath],
            kinocutVersion: "1.16.0",
            timelineHash: HASH_B,
          },
          output: {
            path: request.outputSpec.outputPath,
            contentHash: publishedHash,
            sizeBytes: publishedBytes.byteLength,
            mimeType: "video/mp4",
            durationSeconds: 1,
            resolution: "64x64",
          },
          resourceUsage: { wallClockMs: 5, stdoutBytes: 10, stderrBytes: 0, timelineBytes: 20 },
          frameEvidence: null,
          diagnostics: [],
        };
      };

      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ exportInvoker: racingDedupInvoker, renderedArtifacts: [artifact] }),
      );

      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected failure");
      expect(outcome.stage).toBe("commit");
      // Compensation must not remove a pre-existing legitimate artifact: the
      // dedup publish created nothing new, so there is nothing of this round to
      // delete.
      expect(readdirSync(finalDir)).toEqual([finalName]);
      expect(sha256OfFile(preexistingPath)).toBe(publishedHash);
    } finally {
      connection.close();
    }
  });

  it("N05-05-FIX-01 F3: a foreign file at the content-addressed path is neither deleted nor overwritten (fail-closed)", async () => {
    const connection = openSeededStore("cas-collision", true);
    try {
      const producedBytes = Buffer.from("kinocut-output-1");
      const producedHash = sha256OfBuffer(producedBytes);
      const finalName = `${producedHash.slice("sha256:".length)}.mp4`;
      const occupiedPath = join(finalDir, finalName);
      const foreignBytes = Buffer.from("bytes-from-a-different-writer");
      writeFileSync(occupiedPath, foreignBytes);

      const beforeEdges = edgeCount(connection);
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderedArtifacts: [artifact] }),
      );

      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected failure");
      expect(outcome.stage).toBe("publish");
      expect(edgeCount(connection)).toBe(beforeEdges);
      // Fail-closed: the foreign occupant is preserved byte-for-byte and the
      // produced temp file is cleaned up, leaving exactly the occupant behind.
      expect(readdirSync(finalDir)).toEqual([finalName]);
      expect(readFileSync(occupiedPath)).toEqual(foreignBytes);
    } finally {
      connection.close();
    }
  });

  it("N05-05-FIX-02: a successful export commits fresh Project state as a new revision and advances the head", async () => {
    const connection = openSeededStoreWithStaleHead("advance-revision");
    try {
      const before = getLatestRevision(connection, PROJECT_ID);
      const beforeCount = listRevisionHistory(connection, PROJECT_ID).length;
      expect(before).not.toBeNull();

      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderedArtifacts: [artifact] }),
      );

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error("expected success");

      const after = getLatestRevision(connection, PROJECT_ID);
      expect(after).not.toBeNull();
      expect(after?.revisionId).not.toBe(before?.revisionId);
      // The receipt is anchored at the freshly committed revision.
      expect(outcome.receipt.revisionId).toBe(after?.revisionId);
      // Exactly one new revision row: append-only, no proliferation.
      expect(listRevisionHistory(connection, PROJECT_ID).length).toBe(beforeCount + 1);

      // The publication edges live under the new revision.
      const anchored = connection.db
        .prepare("SELECT COUNT(*) AS n FROM provenance_edges WHERE revision_id = ?")
        .get(outcome.receipt.revisionId) as { n: number };
      expect(anchored.n).toBeGreaterThan(0);
    } finally {
      connection.close();
    }
  });

  it("N05-05-FIX-02: repeating the same export reuses the same revision (idempotent, no proliferation)", async () => {
    const connection = openSeededStoreWithStaleHead("idempotent-revision");
    try {
      const stable = makeStableInvoker();
      const first = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({
          exportInvoker: stable.invoker,
          renderedArtifacts: [writeRenderedArtifact("frame-a.png", Buffer.from("rendered-a"))],
        }),
      );
      expect(first.ok).toBe(true);
      if (!first.ok) throw new Error("expected success");
      const revisionAfterFirst = first.receipt.revisionId;
      const countAfterFirst = listRevisionHistory(connection, PROJECT_ID).length;

      const second = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({
          exportInvoker: stable.invoker,
          renderedArtifacts: [writeRenderedArtifact("frame-b.png", Buffer.from("rendered-b"))],
        }),
      );
      expect(second.ok).toBe(true);
      if (!second.ok) throw new Error("expected success");

      // Same Project state → same content-addressed revision; nothing grew.
      expect(second.receipt.revisionId).toBe(revisionAfterFirst);
      expect(listRevisionHistory(connection, PROJECT_ID).length).toBe(countAfterFirst);
    } finally {
      connection.close();
    }
  });

  it("N05-05-FIX-02: a concurrent head advance during export fails the commit closed (CAS, stale-revision)", async () => {
    const connection = openSeededStoreWithStaleHead("cas-race");
    try {
      const commands = createProjectCommandApi(connection);
      const racedHead = getProjectHead(connection, PROJECT_ID)?.revisionId;
      if (racedHead === undefined) throw new Error("expected a seeded head");

      let didRace = false;
      const racingInvoker: ExportInvoker = async (request): Promise<ExportInvokerResult> => {
        if (!didRace) {
          didRace = true;
          // A concurrent writer commits the same state while the export renders,
          // moving the head the export is basing its publication on.
          await commands.commitRevisionIfHead({
            projectId: PROJECT_ID,
            expectedHeadRevisionId: racedHead,
          });
        }
        const bytes = Buffer.from("kinocut-race-output");
        writeFileSync(request.outputSpec.outputPath, bytes);
        const contentHash = sha256OfBuffer(bytes);
        return {
          inputTimelineHash: HASH_B,
          invocation: {
            operation: "edit",
            command: "kino",
            argv: ["--format", "json", "edit", "<timeline>", "-o", request.outputSpec.outputPath],
            kinocutVersion: "1.16.0",
            timelineHash: HASH_B,
          },
          output: {
            path: request.outputSpec.outputPath,
            contentHash,
            sizeBytes: bytes.byteLength,
            mimeType: "video/mp4",
            durationSeconds: 1,
            resolution: "64x64",
          },
          resourceUsage: { wallClockMs: 5, stdoutBytes: 10, stderrBytes: 0, timelineBytes: 20 },
          frameEvidence: null,
          diagnostics: [],
        };
      };

      const beforeEdges = edgeCount(connection);
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ exportInvoker: racingInvoker, renderedArtifacts: [artifact] }),
      );

      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected failure");
      expect(outcome.stage).toBe("commit");
      // No provenance edges and no orphan artifact from the lost race.
      expect(edgeCount(connection)).toBe(beforeEdges);
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });
});

// ---------------------------------------------------------------------------
// FP29-derivatives-license-binding: the license gate in the REAL delivery path
// (ACR-FACTORY-FP29-001 §6 item 4). Not a unit call of the pure evaluator — the
// gate is exercised through `performAtomicExport`, the actual delivery
// orchestration, and its fail-closed branch writes NO Project state.
// ---------------------------------------------------------------------------
const BOUND_MEDIA_HASH = `sha256:${"c".repeat(64)}`;

function seedBoundMedia(connection: ProjectStoreConnection, license: string | null): string {
  connection.db
    .prepare(
      "INSERT INTO assets " +
        "(id, project_id, kind, uri, meta_json, source_type, source_ref, license, attribution, " +
        "schema_hash, media_type, size_bytes, created_at) " +
        "VALUES (?, ?, ?, NULL, NULL, ?, ?, ?, ?, NULL, ?, ?, ?)",
    )
    .run(
      BOUND_MEDIA_HASH,
      PROJECT_ID,
      "image",
      "local-file",
      "bound.png",
      license,
      license === null ? null : "Example, 2026",
      "image/png",
      128,
      RECORDED_AT,
    );
  // The provenance edge recorded by `bindShotMedia` requires the asset endpoint in
  // `cas_assets` (ACR-FACTORY-FP03-001 §6.3).
  connection.db
    .prepare(
      "INSERT OR IGNORE INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) " +
        "VALUES (?, ?, ?, ?)",
    )
    .run(BOUND_MEDIA_HASH, "image", "assets/cc/bound.png", RECORDED_AT);
  const revisionId = getProjectHead(connection, PROJECT_ID)?.revisionId;
  if (revisionId === undefined) throw new Error("seed head revision missing");
  bindShotMedia(connection, {
    projectId: PROJECT_ID,
    shotId: SHOT_ID,
    revisionId,
    assetRef: BOUND_MEDIA_HASH,
    createdAt: RECORDED_AT,
  });
  return revisionId;
}

describe("FP29 license gate wired into the delivery orchestration", () => {
  it("refuses delivery when a bound asset has no license (fail-closed, no state written)", async () => {
    const connection = openSeededStore("fp29-license-missing", true);
    try {
      seedBoundMedia(connection, null);
      const beforeEdges = edgeCount(connection);
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderedArtifacts: [artifact] }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected failure");
      expect(outcome.stage).toBe("validate");
      expect(outcome.reason).toBe("EXPORT_LICENSE_GATE_FAILED");
      // Fail-closed before any Project-state write.
      expect(edgeCount(connection)).toBe(beforeEdges);
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("delivers when every bound asset declares a license, and lists bindings + license on the receipt", async () => {
    const connection = openSeededStore("fp29-license-ok", true);
    try {
      seedBoundMedia(connection, "cc-by-4.0");
      const artifact = writeRenderedArtifact("frame-0.png", Buffer.from("rendered-frame-0"));
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderedArtifacts: [artifact] }),
      );
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error(`expected success: ${outcome.reason}`);
      expect(outcome.receipt.license?.verdict).toBe("pass");
      expect(outcome.receipt.license?.results.map((r) => r.checkId)).toEqual([
        "delivery.license",
        "delivery.license.use",
      ]);
      expect(outcome.receipt.mediaBindings).toHaveLength(1);
      expect(outcome.receipt.mediaBindings?.[0]?.assetRef).toBe(BOUND_MEDIA_HASH);
      expect(outcome.receipt.mediaBindings?.[0]?.license).toBe("cc-by-4.0");
      expect(outcome.receipt.mediaBindings?.[0]?.attribution).toBe("Example, 2026");
    } finally {
      connection.close();
    }
  });
});
