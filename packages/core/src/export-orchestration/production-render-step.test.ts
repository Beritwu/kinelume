// FP04-production-assembly-renderstep â€?production RenderStep unit tests
// (ACR-FACTORY-FP04-001 Â§6 item 6).
//
// These tests drive the materialization order (resolve â†?write once â†?hand only
// the handle â†?render â†?remove the directory in `finally`) with an injected
// resolver and adapter. They are NON-PROOF seams: the production proof exercises
// the real FP02 store and the real Remotion adapter (see the mcp-server
// integration suite). They cover the fail-closed branches the proof relies on:
// an unresolvable document, materialization over quota, an adapter crash, and
// process-wide concurrency 1.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import type { FramesAdapterOutput, RendererAdapter } from "../renderer-adapter/index.js";
import type { RendererSelection } from "../renderer-selection/index.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { RenderedArtifact, RenderStepContext, RenderStepResult } from "./contract.js";
import {
  RenderStepError,
  createMaterializingRenderStep,
  type RendererDocumentResolvePort,
} from "./index.js";

const CONFIG: FrameClockConfig = { fps: 30, durationInFrames: 4, width: 64, height: 64 };
const SEED = 7;
const DOC_REF = `sha256:${"c".repeat(64)}`;

let root: string;
let framesDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fp04-rstep-"));
  framesDir = join(root, "frames");
  mkdirSync(framesDir, { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function context(overrides: Partial<RenderStepContext> = {}): RenderStepContext {
  return {
    projectId: "p1",
    shotId: "p1:shot-1",
    revisionId: "rev-1",
    declaredDocument: { ref: DOC_REF, kind: "remotion-composition" },
    time: { startFrame: 0, durationInFrames: CONFIG.durationInFrames },
    config: CONFIG,
    seed: SEED,
    ...overrides,
  };
}

function resolvedBytes(overrides: Partial<{ ref: string; kind: string; version: string; admissionId: number; bytes: Uint8Array }> = {}) {
  return {
    ref: DOC_REF,
    kind: "remotion-composition",
    version: "1",
    admissionId: 42,
    bytes: new TextEncoder().encode("registerRoot(() => null);"),
    ...overrides,
  };
}

/** A fake adapter that writes real frame files and can be made to crash / stall. */
function makeAdapter(options: {
  readonly seenEntryPoints?: string[];
  readonly fail?: boolean;
}): RendererAdapter {
  return {
    rendererId: "remotion",
    rendererVersion: "test",
    capabilities: { still: true, range: true, video: false },
    async renderStill() {
      throw new Error("not used");
    },
    async renderRange(startFrame, endFrame, params): Promise<FramesAdapterOutput> {
      if (options.fail === true) {
        throw new Error("adapter boom");
      }
      if (params.document !== undefined && options.seenEntryPoints !== undefined) {
        options.seenEntryPoints.push(params.document.entryPoint);
      }
      const frames = [];
      for (let frame = startFrame; frame < endFrame; frame += 1) {
        const path = join(framesDir, `${frame}.png`);
        writeFileSync(path, `frame-${frame}`);
        frames.push({ frame, contentHash: `sha256:${"0".repeat(64)}` as const, format: "png", diagnostics: [] });
      }
      return {
        kind: "frames",
        rendererId: "remotion",
        rendererVersion: "test",
        preview_mode: "same_pipeline_lowq",
        reference_eligible: true,
        diagnostics: [],
        startFrame,
        endFrame,
        frames,
      };
    },
  };
}

function selectionFor(adapter: RendererAdapter): RendererSelection {
  return { adapter } as unknown as RendererSelection;
}

/** The document-driven production step returns the structured result, not the legacy array. */
function expectStepResult(
  result: RenderStepResult | readonly RenderedArtifact[],
): RenderStepResult {
  if (Array.isArray(result)) {
    throw new Error("expected a document-driven RenderStepResult, got a legacy artifact array");
  }
  return result as RenderStepResult;
}

const locate = ({ output }: { output: FramesAdapterOutput }) =>
  output.frames.map((frame) => ({
    path: join(framesDir, `${frame.frame}.png`),
    contentHash: frame.contentHash,
    format: frame.format,
  }));

/** No `render-*` per-render directory survives (absence or empty root both pass). */
function expectNoSurvivingRenderDirs(rootDir: string): void {
  if (!existsSync(rootDir)) {
    return;
  }
  expect(readdirSync(rootDir).filter((name) => name.startsWith("render-"))).toEqual([]);
}

describe("createMaterializingRenderStep", () => {
  it("resolves, materializes once, hands only the handle, renders and cleans up", async () => {
    const seenEntryPoints: string[] = [];
    const adapter = makeAdapter({ seenEntryPoints });
    const step = createMaterializingRenderStep({
      resolveDocument: (() => resolvedBytes()) as RendererDocumentResolvePort,
      materializationRoot: join(root, "materialize"),
      locateArtifacts: locate,
    });

    const result = expectStepResult(await step(selectionFor(adapter), context()));

    expect(result.executedDocument).toEqual({
      ref: DOC_REF,
      kind: "remotion-composition",
      version: "1",
      admissionId: 42,
    });
    expect(result.artifacts).toHaveLength(CONFIG.durationInFrames);
    expect(seenEntryPoints).toHaveLength(1);
    expect(existsSync(seenEntryPoints[0] ?? "")).toBe(false);
    // The per-render directory was removed in `finally`.
    const materializeRoot = join(root, "materialize");
    expectNoSurvivingRenderDirs(materializeRoot);
  });

  it("fills executedDocument from the resolver result, never the declaration", async () => {
    const declaredRef = `sha256:${"a".repeat(64)}`;
    const resolvedRef = `sha256:${"d".repeat(64)}`;
    const step = createMaterializingRenderStep({
      resolveDocument: (() =>
        resolvedBytes({
          ref: resolvedRef,
          kind: "resolved-kind",
          version: "9",
          admissionId: 7,
        })) as RendererDocumentResolvePort,
      materializationRoot: join(root, "materialize"),
      locateArtifacts: locate,
    });

    const result = expectStepResult(
      await step(
        selectionFor(makeAdapter({})),
        context({ declaredDocument: { ref: declaredRef, kind: "declared-kind" } }),
      ),
    );

    expect(result.executedDocument).toEqual({
      ref: resolvedRef,
      kind: "resolved-kind",
      version: "9",
      admissionId: 7,
    });
    expect(result.executedDocument.ref).not.toBe(declaredRef);
    expect(result.artifacts).toHaveLength(CONFIG.durationInFrames);
  });

  it("fails closed with the FP02 code when the document cannot be resolved", async () => {
    const step = createMaterializingRenderStep({
      resolveDocument: (() => {
        throw Object.assign(new Error("legacy synthetic ref"), { code: "legacy-document" });
      }) as RendererDocumentResolvePort,
      materializationRoot: join(root, "materialize"),
      locateArtifacts: locate,
    });

    await expect(step(selectionFor(makeAdapter({})), context())).rejects.toMatchObject({
      code: "legacy-document",
    });
    expectNoSurvivingRenderDirs(join(root, "materialize"));
  });

  it("fails closed materialization-over-quota and cleans up", async () => {
    const step = createMaterializingRenderStep({
      resolveDocument: (() =>
        resolvedBytes({ bytes: new Uint8Array(64) })) as RendererDocumentResolvePort,
      materializationRoot: join(root, "materialize"),
      locateArtifacts: locate,
      maxDocumentBytes: 8,
    });

    await expect(step(selectionFor(makeAdapter({})), context())).rejects.toMatchObject({
      code: "materialization-over-quota",
    });
    expectNoSurvivingRenderDirs(join(root, "materialize"));
  });

  it("fails closed adapter-failed on an adapter crash and cleans up", async () => {
    const step = createMaterializingRenderStep({
      resolveDocument: (() => resolvedBytes()) as RendererDocumentResolvePort,
      materializationRoot: join(root, "materialize"),
      locateArtifacts: locate,
    });

    const error = await step(selectionFor(makeAdapter({ fail: true })), context()).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(RenderStepError);
    expect((error as RenderStepError).code).toBe("adapter-failed");
    expectNoSurvivingRenderDirs(join(root, "materialize"));
  });

  it("serializes renders at the default aggregate concurrency of 1 (I-4/I-14)", async () => {
    let active = 0;
    let maxActive = 0;
    const adapter = makeAdapter({});
    const slow: RendererAdapter = {
      ...adapter,
      async renderRange(startFrame, endFrame, params) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        const output = await adapter.renderRange(startFrame, endFrame, params);
        active -= 1;
        return output;
      },
    };
    const step = createMaterializingRenderStep({
      resolveDocument: (() => resolvedBytes()) as RendererDocumentResolvePort,
      materializationRoot: join(root, "materialize"),
      locateArtifacts: locate,
    });

    await Promise.all([step(selectionFor(slow), context()), step(selectionFor(slow), context())]);
    expect(maxActive).toBe(1);
  });
});
