// FP03-executed-document-receipt-fail-closed — executed-document receipt and
// fail-closed export (ACR-FACTORY-FP03-001 §6.1/§6.2/§6.3).
//
// Proves, on a real SQLite store and real files:
//   * the receipt carries the DECLARED and the EXECUTED document refs, and
//     success requires them to be equal;
//   * a declared ref that is not a known asset reference (legacy/synthetic) is
//     refused at validate, before any render output;
//   * a step that returns bare artifacts (no executed evidence) is refused;
//   * a step whose executed identity differs from the declaration is refused;
//   * an FP02 resolver code (legacy-document) passes through unchanged;
//   * the declared lineage is `asset -> shot` and the executed lineage is
//     `asset -> render_job`; `readExportReceipt` filters by target kind.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getEdgesTo,
  insertRevision,
  openProjectStore,
  recordEdge,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readProjectEntity } from "../commands/read-model.js";
import type { FramesAdapterOutput, RendererAdapter, StillAdapterOutput } from "../renderer-adapter/index.js";
import { resolveRendererAdapter } from "../renderer-adapter/index.js";
import {
  performAtomicExport,
  readExportReceipt,
  sha256OfBuffer,
  type AtomicExportOptions,
  type ExportInvoker,
  type ExportInvokerResult,
  type RenderedArtifact,
  type RenderStep,
  type RenderStepResult,
} from "./index.js";

const PROJECT_ID = "proj-fp03-executed";
const SHOT_ID = "shot-1";
const ASSET_HASH = `sha256:${"a".repeat(64)}`;
const OTHER_HASH = `sha256:${"b".repeat(64)}`;
const TOOLCHAIN = "node-22/chrome/ffmpeg-7";
const RECORDED_AT = "2026-10-09T00:00:00.000Z";
const COMPOSITION = { width: 64, height: 64, fps: 30, durationInFrames: 30 };

function makeAdapter(): RendererAdapter {
  return resolveRendererAdapter({
    rendererId: "remotion",
    rendererVersion: "chrome-1",
    capabilities: { still: true, range: true, video: false },
    async renderStill(): Promise<StillAdapterOutput> {
      return {
        kind: "still",
        rendererId: "remotion",
        rendererVersion: "chrome-1",
        preview_mode: "same_pipeline_lowq",
        reference_eligible: true,
        diagnostics: [],
        frame: 0,
        contentHash: `sha256:${"0".repeat(64)}`,
        format: "png",
      };
    },
    async renderRange(): Promise<FramesAdapterOutput> {
      return {
        kind: "frames",
        rendererId: "remotion",
        rendererVersion: "chrome-1",
        preview_mode: "same_pipeline_lowq",
        reference_eligible: true,
        diagnostics: [],
        startFrame: 0,
        endFrame: 1,
        frames: [],
      };
    },
  });
}

let tempDir: string;
let workDir: string;
let finalDir: string;

function openSeededStore(name: string, shotRef: string = ASSET_HASH, known: boolean = true): ProjectStoreConnection {
  const connection = openProjectStore(join(tempDir, `${name}.sqlite`));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT_ID, "0.1", JSON.stringify(COMPOSITION), 1);
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 30);
  connection.db
    .prepare(
      "INSERT INTO renderer_bindings (shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
        "VALUES (?, ?, ?, ?, NULL)",
    )
    .run(SHOT_ID, "remotion", "remotion-composition", shotRef);
  if (known) {
    connection.db
      .prepare(
        "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
      )
      .run(shotRef, "document", "documents/aa/doc.ts", RECORDED_AT);
  }
  const project = readProjectEntity(connection, PROJECT_ID);
  if (project === null) throw new Error("seed project missing");
  const revision = insertRevision(connection, {
    projectId: PROJECT_ID,
    snapshot: project as unknown as Record<string, unknown>,
    parentRevisionId: null,
    createdAt: RECORDED_AT,
  });
  if (known) {
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "asset",
      fromNodeId: shotRef,
      toNodeKind: "shot",
      toNodeId: SHOT_ID,
      revisionId: revision.revisionId,
      recordedAt: RECORDED_AT,
    });
  }
  return connection;
}

/**
 * A store whose Shot is bound to a REAL admitted renderer document (FP02 store +
 * CAS bytes on disk), so a `not-found`/deleted-bytes refusal is exercised
 * against the real resolver rather than a stub. The declared `asset -> shot`
 * edge is recorded exactly as the real create/rebind flow records it.
 */
function openStoreWithAdmittedDocument(name: string): {
  readonly connection: ProjectStoreConnection;
  readonly store: ReturnType<typeof createRendererDocumentStore>;
  readonly ref: string;
  readonly casRoot: string;
} {
  const connection = openProjectStore(join(tempDir, `${name}.sqlite`));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT_ID, "0.1", JSON.stringify(COMPOSITION), 1);

  const registry = createRendererDocumentRegistry();
  registry.register({
    rendererId: "remotion",
    kind: "remotion-composition",
    versions: ["1"],
    validate: () => undefined,
  });
  const casRoot = join(tempDir, `${name}-cas`);
  mkdirSync(casRoot, { recursive: true });
  const store = createRendererDocumentStore(connection, casRoot, registry);
  const ref = store.putRendererDocument({
    projectId: PROJECT_ID,
    rendererId: "remotion",
    kind: "remotion-composition",
    version: "1",
    bytes: Buffer.from(`${name}-document`),
    trustedSource: "fp03-executed-test",
  }).ref;

  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 30);
  connection.db
    .prepare(
      "INSERT INTO renderer_bindings (shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
        "VALUES (?, ?, ?, ?, NULL)",
    )
    .run(SHOT_ID, "remotion", "remotion-composition", ref);

  const project = readProjectEntity(connection, PROJECT_ID);
  if (project === null) throw new Error("seed project missing");
  const revision = insertRevision(connection, {
    projectId: PROJECT_ID,
    snapshot: project as unknown as Record<string, unknown>,
    parentRevisionId: null,
    createdAt: RECORDED_AT,
  });
  recordEdge(connection, {
    edgeKind: "data",
    fromNodeKind: "asset",
    fromNodeId: ref,
    toNodeKind: "shot",
    toNodeId: SHOT_ID,
    revisionId: revision.revisionId,
    recordedAt: RECORDED_AT,
  });
  return { connection, store, ref, casRoot };
}

function makeInvoker(): ExportInvoker {
  return async (request): Promise<ExportInvokerResult> => {
    const bytes = Buffer.from("kinocut-output");
    writeFileSync(request.outputSpec.outputPath, bytes);
    const contentHash = sha256OfBuffer(bytes);
    return {
      inputTimelineHash: OTHER_HASH,
      invocation: {
        operation: "edit",
        command: "kino",
        argv: ["edit", request.outputSpec.outputPath],
        kinocutVersion: "1.16.0",
        timelineHash: OTHER_HASH,
      },
      output: {
        path: request.outputSpec.outputPath,
        contentHash,
        sizeBytes: bytes.byteLength,
        mimeType: "video/mp4",
        durationSeconds: 1,
        resolution: "64x64",
      },
      resourceUsage: { wallClockMs: 1, stdoutBytes: 0, stderrBytes: 0, timelineBytes: 0 },
      frameEvidence: null,
      diagnostics: [],
    };
  };
}

function edgeCount(connection: ProjectStoreConnection): number {
  const row = connection.db.prepare("SELECT COUNT(*) AS n FROM provenance_edges").get() as {
    n: number;
  };
  return row.n;
}

function executedEdgeCount(connection: ProjectStoreConnection): number {
  const row = connection.db
    .prepare(
      "SELECT COUNT(*) AS n FROM provenance_edges WHERE from_node_kind = 'asset' AND to_node_kind = 'render_job'",
    )
    .get() as { n: number };
  return row.n;
}

function artifact(): RenderedArtifact {
  const path = join(workDir, "frame-0.png");
  writeFileSync(path, Buffer.from("rendered-frame-0"));
  return { path, contentHash: sha256OfBuffer(Buffer.from("rendered-frame-0")), format: "png" };
}

function stepWith(executedRef: string): RenderStep {
  return async (): Promise<RenderStepResult> => ({
    artifacts: [artifact()],
    executedDocument: { ref: executedRef, kind: "remotion-composition", version: "1", admissionId: -1 },
  });
}

function baseOptions(overrides: Partial<AtomicExportOptions> = {}): AtomicExportOptions {
  return {
    requirement: { assetForm: "procedural-2d" },
    adapters: [makeAdapter()],
    exportInvoker: makeInvoker(),
    toolchainVersion: TOOLCHAIN,
    outputSpec: { outputPath: join(finalDir, "delivery.mp4"), format: "mp4" },
    finalArtifactDirectory: finalDir,
    recordedAt: RECORDED_AT,
    ...overrides,
  };
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp03-executed-"));
  workDir = mkdtempSync(join(tmpdir(), "motion-fp03-executed-work-"));
  finalDir = mkdtempSync(join(tmpdir(), "motion-fp03-executed-final-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
  rmSync(workDir, { recursive: true, force: true });
  rmSync(finalDir, { recursive: true, force: true });
});

describe("FP03 §6.1/§6.2 executed-document receipt and fail-closed export", () => {
  it("succeeds when the executed identity equals the declaration, and records both", async () => {
    const connection = openSeededStore("success");
    try {
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: stepWith(ASSET_HASH) }),
      );
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error(`expected success: ${outcome.reason}`);
      const { receipt } = outcome;
      expect(receipt.declaredDocumentRef).toBe(ASSET_HASH);
      expect(receipt.executedDocumentRef).toBe(ASSET_HASH);
      expect(receipt.sourceAssets).toEqual([ASSET_HASH]);

      // The declared lineage is asset -> shot; the executed lineage is
      // asset -> render_job (ACR §6.3).
      const declared = getEdgesTo(connection, "shot", SHOT_ID).filter(
        (e) => e.fromNodeKind === "asset",
      );
      expect(declared.map((e) => e.fromNodeId)).toEqual([ASSET_HASH]);
      const executed = getEdgesTo(connection, "render_job", receipt.renderJobId).filter(
        (e) => e.fromNodeKind === "asset",
      );
      expect(executed.map((e) => e.fromNodeId)).toEqual([ASSET_HASH]);

      const trace = readExportReceipt(connection, receipt.finalArtifact.contentHash);
      expect(trace.sourceAssets).toEqual([ASSET_HASH]);
      expect(trace.executedDocumentRef).toBe(ASSET_HASH);
      expect(trace.chain.map((n) => n.nodeKind)).toEqual([
        "asset",
        "shot",
        "render_job",
        "composition",
        "final_artifact",
      ]);
    } finally {
      connection.close();
    }
  });

  it("refuses when the executed identity differs from the declaration (no export, no edge, no file)", async () => {
    const connection = openSeededStore("mismatch");
    try {
      const before = edgeCount(connection);
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: stepWith(OTHER_HASH) }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.stage).toBe("render");
      expect(outcome.reason).toBe("EXPORT_EXECUTED_DOCUMENT_MISMATCH");
      expect(edgeCount(connection)).toBe(before);
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("refuses a step that returns bare artifacts with no executed evidence", async () => {
    const connection = openSeededStore("no-evidence");
    try {
      const arrayStep: RenderStep = async () => [artifact()];
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: arrayStep }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.stage).toBe("render");
      expect(outcome.reason).toBe("EXPORT_EXECUTED_DOCUMENT_MISSING");
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("refuses a legacy/synthetic declaration at validate (no render output)", async () => {
    const connection = openSeededStore("legacy", OTHER_HASH, false);
    try {
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: stepWith(OTHER_HASH) }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.stage).toBe("validate");
      expect(outcome.reason).toBe("EXPORT_DECLARED_DOCUMENT_UNREGISTERED");
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("passes an FP02 resolver refusal code through unchanged (legacy-document)", async () => {
    const connection = openSeededStore("resolver-refusal");
    try {
      const refusingStep: RenderStep = async () => {
        const error = new Error("[legacy-document] declaration without admitted bytes");
        (error as { code?: string }).code = "legacy-document";
        throw error;
      };
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: refusingStep }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.stage).toBe("render");
      expect(outcome.reason).toBe("legacy-document");
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("refuses the legacy renderedArtifacts path (no RenderStep means no evidence)", async () => {
    const connection = openSeededStore("legacy-artifacts");
    try {
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderedArtifacts: [artifact()] }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.stage).toBe("render");
      expect(outcome.reason).toBe("EXPORT_EXECUTED_DOCUMENT_MISSING");
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("receipt key-set: carries declaredDocumentRef and executedDocumentRef, execution evidence not acceptance", async () => {
    const connection = openSeededStore("key-set");
    try {
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: stepWith(ASSET_HASH) }),
      );
      expect(outcome.ok).toBe(true);
      if (!outcome.ok) throw new Error(`expected success: ${outcome.reason}`);
      const keys = Object.keys(outcome.receipt);
      expect(keys).toContain("declaredDocumentRef");
      expect(keys).toContain("executedDocumentRef");
      expect(outcome.receipt.declaredDocumentRef).toBe(ASSET_HASH);
      expect(outcome.receipt.executedDocumentRef).toMatch(/^sha256:[0-9a-f]{64}$/);
      // The executed identity is read from the step's evidence, never back-filled
      // from the declaration: a different executed ref is not silently adopted.
      expect(outcome.receipt.executedDocumentRef).not.toBe(OTHER_HASH);
    } finally {
      connection.close();
    }
  });

  it("declared A / executed B, both admitted: refuses and never records B as this export's executed lineage", async () => {
    const { connection, store } = openStoreWithAdmittedDocument("declared-a-executed-b");
    try {
      const refB = store.putRendererDocument({
        projectId: PROJECT_ID,
        rendererId: "remotion",
        kind: "remotion-composition",
        version: "1",
        bytes: Buffer.from("fp03-declared-a-executed-b-document-B"),
        trustedSource: "fp03-executed-test",
      }).ref;
      const beforeEdges = edgeCount(connection);
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: stepWith(refB) }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.stage).toBe("render");
      expect(outcome.reason).toBe("EXPORT_EXECUTED_DOCUMENT_MISMATCH");
      expect(edgeCount(connection)).toBe(beforeEdges);
      // B is a real admitted document, yet it must never become this export's
      // executed lineage edge.
      expect(executedEdgeCount(connection)).toBe(0);
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });

  it("negative: rendering a Shot whose admitted document CAS bytes are deleted fails closed (FP02 not-found passes through)", async () => {
    const { connection, store, ref, casRoot } = openStoreWithAdmittedDocument("deleted-cas");
    try {
      const row = connection.db
        .prepare("SELECT fs_relative_path FROM cas_objects WHERE content_hash = ?")
        .get(ref) as { fs_relative_path: string } | undefined;
      expect(row?.fs_relative_path).toBeTruthy();
      rmSync(join(casRoot, row?.fs_relative_path ?? ""));

      const beforeEdges = edgeCount(connection);
      const resolvingStep: RenderStep = async (_selection, context) => {
        const resolved = store.resolveRendererDocument({
          projectId: PROJECT_ID,
          ref: context.declaredDocument.ref,
          expected: { rendererId: "remotion", kind: "remotion-composition" },
        });
        return {
          artifacts: [artifact()],
          executedDocument: {
            ref: resolved.ref,
            kind: resolved.kind,
            version: resolved.version,
            admissionId: resolved.admissionId,
          },
        };
      };
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({ renderStep: resolvingStep }),
      );
      expect(outcome.ok).toBe(false);
      if (outcome.ok) throw new Error("expected refusal");
      expect(outcome.stage).toBe("render");
      // FP02's structured code passes through unchanged.
      expect(outcome.reason).toBe("not-found");
      expect(edgeCount(connection)).toBe(beforeEdges);
      expect(executedEdgeCount(connection)).toBe(0);
      expect(readdirSync(finalDir)).toHaveLength(0);
    } finally {
      connection.close();
    }
  });
});
