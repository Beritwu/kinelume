// FP04-FIX-01 鈥?Core export orchestration: frame-rate policy and operation.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP04-FIX-01-R2.md
// 搂6 item 4 and node 搂10 items 5-6. Boundary rule B: this package never imports
// `@motion/export-ffmpeg`; the invoker is injected and writes real bytes.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openProjectStore, runMigrations, type ProjectStoreConnection } from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  performAtomicExport,
  sha256OfBuffer,
  type AtomicExportOptions,
  type ExportInvocationRequest,
  type ExportInvoker,
  type ExportInvokerResult,
  type RenderStepResult,
} from "../../src/export-orchestration/index.js";
import type { RendererAdapter } from "../../src/renderer-adapter/index.js";
import { resolveRendererAdapter } from "../../src/renderer-adapter/index.js";

const PROJECT_ID = "proj-fp04-fix-01";
const SHOT_ID = "shot-1";
const DOC_REF = `sha256:${"a".repeat(64)}`;
const RECORDED_AT = "2026-10-19T00:00:00.000Z";

let tempDir: string;
let workDir: string;
let finalDir: string;
let connection: ProjectStoreConnection;

function seedStore(fps: number): void {
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(
      PROJECT_ID,
      "0.1",
      JSON.stringify({ width: 64, height: 64, fps, durationInFrames: 6, background: "#000" }),
      7,
    );
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 6);
  connection.db
    .prepare(
      "INSERT INTO renderer_bindings " +
        "(shot_id, renderer_id, document_kind, document_ref, deterministic_json) " +
        "VALUES (?, ?, ?, ?, NULL)",
    )
    .run(SHOT_ID, "canvas", "scene", DOC_REF);
  connection.db
    .prepare(
      "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) " +
        "VALUES (?, ?, ?, ?)",
    )
    .run(DOC_REF, "image", "assets/aa/asset.png", RECORDED_AT);
}

function adapter(): RendererAdapter {
  return resolveRendererAdapter({
    rendererId: "remotion",
    rendererVersion: "4.0.533",
    capabilities: { still: true, range: true, video: false },
    async renderStill() {
      return {
        kind: "still" as const,
        rendererId: "remotion",
        rendererVersion: "4.0.533",
        preview_mode: "same_pipeline_lowq" as const,
        reference_eligible: true,
        diagnostics: [],
        frame: 0,
        contentHash: `sha256:${"0".repeat(64)}`,
        format: "png" as const,
      };
    },
    async renderRange() {
      return {
        kind: "frames" as const,
        rendererId: "remotion",
        rendererVersion: "4.0.533",
        preview_mode: "same_pipeline_lowq" as const,
        reference_eligible: true,
        diagnostics: [],
        startFrame: 0,
        endFrame: 5,
        frames: [0, 1, 2, 3, 4, 5].map((frame) => ({
          frame,
          contentHash: `sha256:${"0".repeat(64)}`,
          format: "png" as const,
          diagnostics: [],
        })),
      };
    },
  });
}

function renderStep(): () => Promise<RenderStepResult> {
  return async () => {
    const bytes = [0, 1, 2, 3, 4, 5].map((frame) => {
      const path = join(workDir, `frame-${frame}.png`);
      writeFileSync(path, Buffer.from(`frame-${frame}`));
      return { path, contentHash: sha256OfBuffer(Buffer.from(`frame-${frame}`)), format: "png" };
    });
    return {
      artifacts: bytes,
      executedDocument: { ref: DOC_REF, kind: "scene", version: "1", admissionId: -1 },
    };
  };
}

function baseOptions(overrides: Partial<AtomicExportOptions> = {}): AtomicExportOptions {
  return {
    requirement: { assetForm: "procedural-2d" },
    adapters: [adapter()],
    exportInvoker: async () => {
      throw new Error("not configured");
    },
    toolchainVersion: "node-test",
    outputSpec: { outputPath: join(finalDir, "delivery.mp4"), format: "mp4" },
    finalArtifactDirectory: finalDir,
    recordedAt: RECORDED_AT,
    ...overrides,
  };
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "fp04fix01-core-"));
  workDir = join(tempDir, "work");
  finalDir = join(tempDir, "out");
  rmSync(workDir, { recursive: true, force: true });
  rmSync(finalDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  mkdirSync(finalDir, { recursive: true });
});

afterEach(() => {
  connection?.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP04-FIX-01 export frame-rate policy", () => {
  it.each([0, -1, 61, 29.97, Number.NaN])(
    "refuses fps %s at validate with no render and no kinocut call",
    async (fps) => {
      seedStore(fps);
      let rendered = 0;
      let invoked = 0;
      const step = renderStep();
      const outcome = await performAtomicExport(
        connection,
        PROJECT_ID,
        SHOT_ID,
        baseOptions({
          renderStep: async () => {
            rendered += 1;
            return step();
          },
          exportInvoker: async () => {
            invoked += 1;
            throw new Error("must not run");
          },
        }),
      );

      expect(outcome.ok).toBe(false);
      if (outcome.ok) return;
      expect(outcome.stage).toBe("validate");
      expect(outcome.reason).toBe("EXPORT_UNSUPPORTED_FRAME_RATE");
      expect(rendered).toBe(0);
      expect(invoked).toBe(0);
    },
  );

  it("passes the composition fps and the ordered frame list to the image-sequence operation", async () => {
    seedStore(30);
    let captured: ExportInvocationRequest | undefined;
    const invoker: ExportInvoker = async (request): Promise<ExportInvokerResult> => {
      captured = request;
      // Stop after capture: the assertion is the request shape, not a publish.
      throw new Error("stop-after-capture");
    };

    const outcome = await performAtomicExport(
      connection,
      PROJECT_ID,
      SHOT_ID,
      baseOptions({ renderStep: renderStep(), exportInvoker: invoker }),
    );

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.reason).toBe("EXPORT_KINOCUT_FAILED");
    expect(captured).toBeDefined();
    expect(captured?.timeline).toBeUndefined();
    expect(captured?.imageSequence?.fps).toBe(30);
    expect(captured?.imageSequence?.frames).toHaveLength(6);
    expect(captured?.imageSequence?.frames.map((frame) => frame.path)).toEqual(
      [0, 1, 2, 3, 4, 5].map((frame) => join(workDir, `frame-${frame}.png`)),
    );
    expect(
      captured?.imageSequence?.frames.every((frame) => /^sha256:[0-9a-f]{64}$/.test(frame.contentHash)),
    ).toBe(true);
  });
});



