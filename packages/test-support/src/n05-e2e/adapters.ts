// N05-07 Rendering & Export Test Harness — adapter wiring (N05-01/N05-02 reuse).
//
// Source of truth:
//   - docs/construction/N05-rendering-export/N05-07-rendering-export-test-harness.md
//     §6.1/§6.2 (drive the real N05-01 adapter implementations) and §8 (never
//     bypass N05-01..06, never build a second FFmpeg call point).
//   - docs/construction/N05-rendering-export/N05-01-renderer-adapter-interface.md
//     (the unified `RendererAdapter` contract) and N05-02-remotion-adapter.md.
//
// The harness drives the REAL Canvas and native Chrome CDP adapters.
// Environment-independent determinism is achieved through the seams those
// adapters already document for tests:
//   - Canvas: the `launchBrowser` seam (N04-05/N04-06), so no real Chrome build
//     or download is needed; the fake browser reports the locked Chrome version
//     and captures deterministic PNG pixels.
//   - Native: the injected `NativeRenderEngine` seam (M1-01), so no real Chrome
//     launch is needed; the fake engine writes real deterministic PNG frames.
// Nothing here re-implements frame addressing, seeding, capture, quota or path
// locking: those all stay in the production adapters.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import type {
  ContentHash,
  RenderedArtifact,
  RenderStep,
  RenderStepContext,
  RenderStepResult,
  RendererAdapter,
  RendererSelection,
} from "@motion/core";
import {
  LOCKED_CHROME_VERSION,
  createCanvasRendererAdapter,
  registerCanvasScene,
  type CanvasRendererAdapterOptions,
} from "@motion/renderer-canvas";
import {
  NATIVE_COMPOSITION_KIND,
  type NativeFramesRequest,
  type NativeFramesResult,
  type NativeFrameCapture,
  type NativeRenderEngine,
  type NativeStillRequest,
  type NativeStillResult,
} from "@motion/renderer-native/contracts";
import { nativeRangeOutputDir } from "@motion/renderer-native/frame-locator";
import { nativeFrameFileName } from "@motion/renderer-native/native-engine";
import { createNativeRendererAdapter } from "@motion/renderer-native/native-adapter";
import { sha256OfBuffer } from "@motion/renderer-native/hash";

import { deterministicPngBytes } from "./artifacts.js";
import { N05_E2E_RENDER_PARAMS, N05_E2E_RENDER_RANGE } from "./config.js";

/** The renderer ids the v1 CORE selection range covers (N05-03). */
export const HARNESS_CANVAS_ID = "canvas";
export const HARNESS_REMOTION_ID = "remotion";

/**
 * A frame-range the harness asks every adapter to render.
 *
 * Kept as a module constant so Canvas and Remotion render the same half-open
 * range and their artifacts are directly comparable.
 */
export interface HarnessRenderRange {
  readonly startFrame: number;
  readonly endFrame: number;
}

/**
 * A self-contained, deterministic Canvas scene (N04-05 draws from `t`/`random`).
 *
 * Declared at module scope so `Function.prototype.toString()` yields a
 * closure-free source, exactly what N04-05 requires.
 */
const harnessCanvasScene = registerCanvasScene((ctx, t, random) => {
  const jitter = Math.round(random.next() * 16);
  ctx.fillStyle = "#203060";
  ctx.fillRect(2 + jitter, 3 + Math.round(t), 40, 24);
});

// ---------------------------------------------------------------------------
// Canvas adapter (real N05-01 conformance wrapper over N04-05/N04-06)
// ---------------------------------------------------------------------------

/** Internal shape of the fake Puppeteer page used by the harness. */
interface FakePage {
  setViewport(): Promise<void>;
  setContent(): Promise<void>;
  evaluate(script: string): Promise<void>;
  screenshot(): Promise<Buffer>;
  close(): Promise<void>;
}

/** Internal shape of the fake Puppeteer browser used by the harness. */
interface FakeBrowser {
  version(): Promise<string>;
  process(): null;
  newPage(): Promise<FakePage>;
  close(): Promise<void>;
}

/** Records the on-disk path of every captured frame, keyed by frame number. */
export interface HarnessFrameSink {
  readonly dir: string;
  readonly frames: Map<number, string>;
}

/** A real Canvas adapter plus the materialized-frame lookup its sink records. */
export interface HarnessCanvasAdapter {
  readonly adapter: RendererAdapter;
  readonly sink: HarnessFrameSink;
  framePath(frame: number): string | undefined;
}

function makeFakeBrowser(
  sink: HarnessFrameSink,
  config: FrameClockConfig,
  chromeVersion: string,
): FakeBrowser {
  const state: { frame: number | null } = { frame: null };

  const page: FakePage = {
    setViewport: async () => undefined,
    setContent: async () => undefined,
    evaluate: async (script: string) => {
      const match = /"t":(-?[0-9.eE+]+)/.exec(script);
      const t = match === null ? 0 : Number(match[1]);
      state.frame = Number.isFinite(t) ? Math.round(t * config.fps) : 0;
    },
    screenshot: async () => {
      const frame = state.frame ?? 0;
      const bytes = deterministicPngBytes(config.width, config.height, frame);
      const path = join(sink.dir, `canvas-frame-${frame}.png`);
      writeFileSync(path, bytes);
      sink.frames.set(frame, path);
      return bytes;
    },
    close: async () => undefined,
  };

  return {
    version: async () => chromeVersion,
    process: () => null,
    newPage: async () => page,
    close: async () => undefined,
  };
}

/**
 * Build the REAL Canvas adapter with the documented `launchBrowser` test seam.
 *
 * `chromeVersion` defaults to the N04-07 locked build; passing a different
 * version drives the adapter's fail-closed version-lock path, which is the
 * harness's deterministic way to make the preferred renderer fail a probe.
 */
export function createHarnessCanvasAdapter(options: {
  readonly outputDir: string;
  readonly config: FrameClockConfig;
  readonly chromeVersion?: string;
  readonly rendererVersion?: string;
}): HarnessCanvasAdapter {
  mkdirSync(options.outputDir, { recursive: true });
  const sink: HarnessFrameSink = { dir: options.outputDir, frames: new Map() };
  const chromeVersion = options.chromeVersion ?? LOCKED_CHROME_VERSION;
  const launchBrowser = (async () =>
    makeFakeBrowser(sink, options.config, chromeVersion)) as unknown as NonNullable<
    CanvasRendererAdapterOptions["launchBrowser"]
  >;

  const adapter = createCanvasRendererAdapter({
    scene: harnessCanvasScene,
    ...(options.rendererVersion !== undefined ? { rendererVersion: options.rendererVersion } : {}),
    launchBrowser,
  });

  return {
    adapter,
    sink,
    framePath: (frame) => sink.frames.get(frame),
  };
}

// ---------------------------------------------------------------------------
// Native adapter (real M1-01 adapter over an injected deterministic engine)
// ---------------------------------------------------------------------------

/**
 * The deterministic native render-engine double.
 *
 * The M1-01 adapter tests sanction exactly this substitution (a mock engine for
 * environment-independent verification); the adapter's own path locking,
 * content hashing and frame-clock cross-check remain the production code under
 * test.
 */
function createHarnessNativeEngine(options: {
  readonly config: FrameClockConfig;
}): NativeRenderEngine & { readonly written: Map<number, string> } {
  const written = new Map<number, string>();
  const { config } = options;

  const capture = (frame: number, outputPath: string): NativeFrameCapture => {
    const bytes = deterministicPngBytes(config.width, config.height, frame);
    writeFileSync(outputPath, bytes);
    written.set(frame, outputPath);
    return {
      frame,
      contentHash: sha256OfBuffer(bytes) as ContentHash,
      width: config.width,
      height: config.height,
      png: bytes,
      outputPath,
      diagnostics: [],
    };
  };

  return {
    written,

    async captureStill(input: NativeStillRequest): Promise<NativeStillResult> {
      if (input.outputPath === undefined) {
        throw new Error("harness native engine: captureStill requires an outputPath");
      }
      const captured = capture(input.frame, input.outputPath);
      return {
        frame: captured.frame,
        contentHash: captured.contentHash,
        width: captured.width,
        height: captured.height,
        png: captured.png,
        outputPath: captured.outputPath as string,
        diagnostics: captured.diagnostics,
      };
    },

    async captureFrames(input: NativeFramesRequest): Promise<NativeFramesResult> {
      const outputDir = input.options.outputDir;
      if (outputDir === undefined) {
        throw new Error("harness native engine: captureFrames requires an outputDir");
      }
      mkdirSync(outputDir, { recursive: true });
      const frames = input.frames.map((frame) =>
        capture(frame, join(outputDir, nativeFrameFileName(frame))),
      );
      return { frames, diagnostics: [] };
    },

    lastCleanupReport() {
      return { removed: [], failed: [], complete: true };
    },

    async dispose(): Promise<void> {
      // no held resources
    },
  };
}

/** A real native adapter plus the materialized-frame lookup its engine records. */
export interface HarnessRemotionAdapter {
  readonly adapter: RendererAdapter;
  framePath(frame: number): string | undefined;
  /** The canonical output dir a range render writes into (for assertions). */
  rangeOutputDir(startFrame: number, endFrame: number): string;
}

/** Build the REAL native adapter with the injected deterministic engine. */
export function createHarnessRemotionAdapter(options: {
  readonly outputRoot: string;
  readonly config: FrameClockConfig;
  readonly compositionId: string;
  readonly documentRef: ContentHash;
  readonly entryPoint: string;
}): HarnessRemotionAdapter {
  mkdirSync(options.outputRoot, { recursive: true });
  const engine = createHarnessNativeEngine({ config: options.config });
  const adapter = createNativeRendererAdapter({
    outputRoot: options.outputRoot,
    rendererId: HARNESS_REMOTION_ID,
    document: {
      kind: NATIVE_COMPOSITION_KIND,
      ref: options.documentRef,
      entryPoint: options.entryPoint,
    },
    engine,
  });

  return {
    adapter,
    framePath: (frame) => engine.written.get(frame),
    rangeOutputDir: (startFrame, endFrame) =>
      nativeRangeOutputDir(options.outputRoot, startFrame, endFrame),
  };
}

// ---------------------------------------------------------------------------
// Render step (drives the adapter N05-03 selected)
// ---------------------------------------------------------------------------

/**
 * Build the N05-05 `RenderStep` that drives whichever adapter N05-03 selected.
 *
 * It calls the adapter's own `renderRange` (real N04-05/N04-06 or N05-02 path),
 * then maps each returned frame's content hash to the file the adapter actually
 * wrote. The orchestration independently re-hashes every artifact before export,
 * so a decoupled or fabricated path is a hard failure, never a silent export.
 *
 * NON-PROOF SEAM (ACR-FACTORY-FP03-001 §6.1): this harness substitutes the FP02
 * resolver, so its `executedDocument` echoes the declared document rather than
 * returning a resolver-verified hash. The production executed identity comes
 * only from the real `createMaterializingRenderStep` + FP02 resolver; this seam
 * exists to drive the N05-07 end-to-end chain and is not production evidence.
 */
export function createHarnessRenderStep(controllers: {
  readonly canvas: HarnessCanvasAdapter;
  readonly remotion: HarnessRemotionAdapter;
}): RenderStep {
  return async (
    selection: RendererSelection,
    context: RenderStepContext,
  ): Promise<RenderStepResult> => {
    const adapter = selection.adapter;
    if (adapter === null) {
      throw new Error("N05-07 harness: selection produced no adapter to render with");
    }
    const bundle =
      adapter.rendererId === HARNESS_REMOTION_ID
        ? controllers.remotion
        : adapter.rendererId === HARNESS_CANVAS_ID
          ? controllers.canvas
          : null;
    if (bundle === null) {
      throw new Error(
        `N05-07 harness: no frame sink for renderer ${JSON.stringify(adapter.rendererId)}`,
      );
    }

    const output = await adapter.renderRange(
      N05_E2E_RENDER_RANGE.startFrame,
      N05_E2E_RENDER_RANGE.endFrame,
      N05_E2E_RENDER_PARAMS,
    );
    if (output.kind !== "frames") {
      throw new Error(
        `N05-07 harness: expected a frame sequence from ${adapter.rendererId}, got ${output.kind}`,
      );
    }

    const artifacts = output.frames.map((entry): RenderedArtifact => {
      const path = bundle.framePath(entry.frame);
      if (path === undefined) {
        throw new Error(
          `N05-07 harness: ${adapter.rendererId} reported frame ${entry.frame} but materialized no file`,
        );
      }
      return { path, contentHash: entry.contentHash, format: entry.format };
    });

    return {
      artifacts,
      executedDocument: {
        ref: context.declaredDocument.ref,
        kind: context.declaredDocument.kind,
        version: "1",
        admissionId: -1,
      },
    };
  };
}
