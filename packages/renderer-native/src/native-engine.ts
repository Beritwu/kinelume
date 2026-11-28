// M1-01 Native Chrome CDP Renderer — production render engine.
//
// This is the only module that launches Chrome and speaks CDP. It bundles the
// scene once per document, opens up to `concurrency` worker tabs, chunks the
// requested frames across them, captures each frame as PNG, verifies the PNG
// signature/IHDR dimensions, hashes the exact bytes and (optionally) writes
// them into a locked output directory.
//
// Lifecycle invariant (A06): the Chrome profile temp dir is removed in a
// `finally` block on success, failure and timeout. The engine keeps only the
// in-memory bundle cache; it never creates a bundle temp directory because
// esbuild runs with `write: false`.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { validateFrameClockConfig } from "@motion/browser-runtime/frame-clock";

import {
  DEFAULT_NATIVE_CONCURRENCY,
  DEFAULT_NATIVE_MAX_FRAMES,
  DEFAULT_NATIVE_TIMEOUT_MS,
  type NativeCompositionDocument,
  type NativeFrameCapture,
  type NativeFramesRequest,
  type NativeFramesResult,
  type NativeRenderEngine,
  type NativeRenderOptions,
  type NativeStillRequest,
  type NativeStillResult,
  type NativeTempCleanupReport,
} from "./contracts.js";
import { bundleNativeHostDocument, type NativeHostDocumentBundle } from "./bundler.js";
import {
  DEFAULT_CDP_COMMAND_TIMEOUT_MS,
  launchCdpBrowser,
  type CdpBrowser,
  type CdpPage,
} from "./cdp-client.js";
import { NativeRendererError } from "./errors.js";
import { sha256OfBuffer } from "./hash.js";
import { assertNotSymlinkTarget } from "./output-path-lock.js";
import { readPngDimensions } from "./png.js";
import { checkDiskHeadroom } from "./temp-cleanup.js";

/** Default minimum free space required before a render that writes output. */
export const DEFAULT_MIN_FREE_BYTES = 64 * 1024 * 1024;

/** Options for {@link createNativeCdpRenderEngine}. */
export interface NativeCdpRenderEngineOptions {
  /** Explicit Chrome binary; otherwise `MOTION_CHROME_BIN`/`CHROME_BIN`/defaults. */
  readonly chromeBinary?: string;
  /** Default worker-tab count; defaults to 2. */
  readonly concurrency?: number;
  /** Default per-call wall-clock budget; defaults to 600 s. */
  readonly timeoutMs?: number;
  /** Ceiling on frames per capture call; defaults to 10 000. */
  readonly maxFrames?: number;
  /** Parent directory for the throwaway Chrome profile; defaults to `os.tmpdir()`. */
  readonly tempRoot?: string;
  /**
   * Per-CDP-command budget; defaults to 30 s. A single hung CDP call (for
   * example a stalled screenshot) fails fast with `NATIVE_CDP_TIMEOUT` instead
   * of consuming the whole render budget.
   */
  readonly commandTimeoutMs?: number;
  /**
   * Force Chrome's software compositor with `--disable-gpu`; defaults to
   * `true` (deterministic on CPU-only render servers). Set `false` to use a
   * host GPU.
   */
  readonly disableGpu?: boolean;
  /** Extra Chrome flags appended to the deterministic base set. */
  readonly extraChromeArgs?: readonly string[];
  /** Minimum free bytes before writing output; defaults to 64 MiB. */
  readonly minFreeBytes?: number;
  /** Clock seam for deterministic tests. */
  readonly now?: () => number;
}

/** Stable frame file name inside an output directory. */
export function nativeFrameFileName(frame: number): string {
  return `frame-${String(frame).padStart(6, "0")}.png`;
}

/** True when `candidate` resolves inside `root` (or equals it). */
function isWithin(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Fail closed when an output path escapes its locked directory. */
function assertWithinLockedDir(root: string, candidate: string): void {
  if (!isWithin(root, candidate)) {
    throw new NativeRendererError(
      "NATIVE_OUTPUT_PATH_REJECTED",
      `output path escapes its locked directory: ${candidate} (root: ${root})`,
    );
  }
}

/** Race an operation against a wall-clock deadline. */
async function withDeadline<T>(
  operation: Promise<T>,
  timeoutMs: number,
  message: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new NativeRendererError("NATIVE_CDP_TIMEOUT", message)),
      timeoutMs,
    ) as unknown as ReturnType<typeof setTimeout>;
    (timer as unknown as { unref?: () => void }).unref?.();
  });
  try {
    return await Promise.race([operation, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

interface CapturePlan {
  readonly document: NativeCompositionDocument;
  readonly frames: readonly number[];
  readonly options: NativeRenderOptions;
  /** Explicit destination per frame (used by `captureStill`). */
  readonly outputPaths?: ReadonlyMap<number, string>;
}

/**
 * Build the production Chrome-CDP render engine.
 *
 * All state is either in-memory (the bundle cache) or scoped to a single
 * capture call (browser + profile), so concurrent capture calls cannot leak
 * temp directories into each other.
 */
export function createNativeCdpRenderEngine(
  options: NativeCdpRenderEngineOptions = {},
): NativeRenderEngine {
  const bundleCache = new Map<string, Promise<NativeHostDocumentBundle>>();
  const defaultConcurrency = options.concurrency ?? DEFAULT_NATIVE_CONCURRENCY;
  const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_NATIVE_TIMEOUT_MS;
  const maxFrames = options.maxFrames ?? DEFAULT_NATIVE_MAX_FRAMES;
  const minFreeBytes = options.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
  let lastCleanup: NativeTempCleanupReport = { removed: [], failed: [], complete: true };

  const ensureBundle = (plan: CapturePlan): Promise<NativeHostDocumentBundle> => {
    const key = JSON.stringify([
      plan.document.ref,
      plan.document.entryPoint,
      plan.document.inputProps ?? null,
      plan.options.config,
      plan.options.seed,
    ]);
    const existing = bundleCache.get(key);
    if (existing !== undefined) return existing;
    const promise = bundleNativeHostDocument({
      entryPoint: plan.document.entryPoint,
      config: plan.options.config,
      seed: plan.options.seed,
      ...(plan.document.inputProps === undefined ? {} : { inputProps: plan.document.inputProps }),
    });
    bundleCache.set(key, promise);
    promise.catch(() => {
      if (bundleCache.get(key) === promise) bundleCache.delete(key);
    });
    return promise;
  };

  const validatePlan = (plan: CapturePlan): void => {
    try {
      validateFrameClockConfig(plan.options.config);
    } catch (error) {
      throw new NativeRendererError(
        "NATIVE_INVALID_CONFIG",
        error instanceof Error ? error.message : String(error),
        { cause: error },
      );
    }
    if (plan.frames.length === 0) {
      throw new NativeRendererError("NATIVE_FRAME_OUT_OF_RANGE", "no frames were requested");
    }
    if (plan.frames.length > maxFrames) {
      throw new NativeRendererError(
        "NATIVE_RANGE_TOO_LARGE",
        `requested ${plan.frames.length} frames, exceeding the ${maxFrames} frame ceiling`,
      );
    }
    for (const frame of plan.frames) {
      if (!Number.isInteger(frame) || frame < 0 || frame >= plan.options.config.durationInFrames) {
        throw new NativeRendererError(
          "NATIVE_FRAME_OUT_OF_RANGE",
          `frame ${String(frame)} is outside [0, ${plan.options.config.durationInFrames})`,
          { frame },
        );
      }
    }
    if (
      plan.options.concurrency !== undefined &&
      (!Number.isInteger(plan.options.concurrency) || plan.options.concurrency < 1)
    ) {
      throw new NativeRendererError(
        "NATIVE_INVALID_CONFIG",
        `concurrency must be a positive integer, received ${String(plan.options.concurrency)}`,
      );
    }
  };

  const outputPathFor = (plan: CapturePlan, frame: number): string | undefined => {
    const explicit = plan.outputPaths?.get(frame);
    if (explicit !== undefined) return explicit;
    const dir = plan.options.outputDir;
    if (dir === undefined) return undefined;
    return join(dir, nativeFrameFileName(frame));
  };

  const capturePlan = async (plan: CapturePlan): Promise<NativeFramesResult> => {
    validatePlan(plan);
    const { config } = plan.options;
    const concurrency = Math.max(
      1,
      Math.min(plan.frames.length, plan.options.concurrency ?? defaultConcurrency),
    );
    const timeoutMs = plan.options.timeoutMs ?? defaultTimeoutMs;
    const outputDir = plan.options.outputDir;

    if (outputDir !== undefined) {
      await mkdir(outputDir, { recursive: true });
      if (!(await checkDiskHeadroom(outputDir, minFreeBytes))) {
        throw new NativeRendererError(
          "NATIVE_DISK_HEADROOM",
          `output directory ${outputDir} has less than ${minFreeBytes} bytes free`,
        );
      }
    }

    const bundle = await ensureBundle(plan);
    const browser: CdpBrowser = await launchCdpBrowser({
      ...(options.chromeBinary === undefined ? {} : { chromeBinary: options.chromeBinary }),
      ...(options.tempRoot === undefined ? {} : { baseDir: options.tempRoot }),
      ...(options.extraChromeArgs === undefined ? {} : { extraArgs: options.extraChromeArgs }),
      ...(options.disableGpu === undefined ? {} : { disableGpu: options.disableGpu }),
      // Fail fast on any single hung CDP command. This is intentionally NOT
      // widened to the render budget: a wedged screenshot should surface as
      // NATIVE_CDP_TIMEOUT quickly rather than stalling for the whole call.
      commandTimeoutMs: options.commandTimeoutMs ?? DEFAULT_CDP_COMMAND_TIMEOUT_MS,
    });

    try {
      const results = await withDeadline(
        runCapture(browser, bundle, plan, concurrency, config.width, config.height, outputPathFor),
        timeoutMs,
        `native capture exceeded its ${timeoutMs} ms budget`,
      );
      return {
        frames: results,
        diagnostics: [],
      };
    } finally {
      lastCleanup = await browser.dispose();
    }
  };

  return {
    async captureStill(request: NativeStillRequest): Promise<NativeStillResult> {
      const destination =
        request.outputPath ??
        (request.options.outputDir === undefined
          ? undefined
          : join(request.options.outputDir, `still-frame-${request.frame}.png`));
      const plan: CapturePlan = {
        document: request.document,
        frames: [request.frame],
        options: request.options,
        ...(destination === undefined
          ? {}
          : { outputPaths: new Map([[request.frame, destination]]) }),
      };
      const captured = await capturePlan(plan);
      const first = captured.frames[0];
      if (first === undefined) {
        throw new NativeRendererError("NATIVE_CAPTURE_FAILED", "still capture produced no frame");
      }
      return {
        frame: first.frame,
        contentHash: first.contentHash,
        width: first.width,
        height: first.height,
        png: first.png,
        ...(first.outputPath === undefined ? {} : { outputPath: first.outputPath }),
        diagnostics: first.diagnostics,
      };
    },

    async captureFrames(request: NativeFramesRequest): Promise<NativeFramesResult> {
      return capturePlan({
        document: request.document,
        frames: request.frames,
        options: request.options,
      });
    },

    lastCleanupReport(): NativeTempCleanupReport {
      return lastCleanup;
    },

    async dispose(): Promise<void> {
      bundleCache.clear();
    },
  };
}

/** Capture frames across a pool of worker tabs, preserving request order. */
async function runCapture(
  browser: CdpBrowser,
  bundle: NativeHostDocumentBundle,
  plan: CapturePlan,
  concurrency: number,
  width: number,
  height: number,
  outputPathFor: (plan: CapturePlan, frame: number) => string | undefined,
): Promise<readonly NativeFrameCapture[]> {
  const workerCount = Math.min(concurrency, plan.frames.length);
  const pages: CdpPage[] = [];
  for (let index = 0; index < workerCount; index += 1) {
    pages.push(await browser.createPage());
  }

  // Every tab gets the exact same document; only seek state differs.
  for (const page of pages) {
    await page.setViewport(width, height);
    await page.setContent(bundle.html);
  }

  // Contiguous chunks keep each tab's seeks ascending within its own range
  // while the overall frame set is still spread across all workers. Each entry
  // carries its original position, so duplicate frame numbers would still map
  // back correctly.
  //
  // Chunks are computed BEFORE the warm-up seek so every tab can be warmed
  // through a frame that differs from its OWN first captured frame (see below).
  const chunkSize = Math.ceil(plan.frames.length / workerCount);
  const chunks: { readonly frame: number; readonly position: number }[][] = [];
  for (let index = 0; index < workerCount; index += 1) {
    const chunk: { frame: number; position: number }[] = [];
    for (let position = index * chunkSize; position < (index + 1) * chunkSize; position += 1) {
      const frame = plan.frames[position];
      if (frame !== undefined) chunk.push({ frame, position });
    }
    if (chunk.length > 0) chunks.push(chunk);
  }

  // Warm-up seek: the harness mounts at `initialFrame` (0). Capturing a frame
  // that equals the mount frame lets React bail out of the re-render, so the
  // screenshot may observe the very first raster, which Chrome does not
  // guarantee to be byte-identical to later repaints of the same scene. Every
  // worker tab therefore seeks through a frame that differs from ITS OWN first
  // captured frame, so every requested frame is captured after a real commit;
  // this is what makes random-seek capture order-independent across tabs.
  for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
    const chunk = chunks[chunkIndex];
    const page = pages[chunkIndex];
    if (chunk === undefined || page === undefined) continue;
    const first = chunk[0];
    if (first === undefined) continue;
    const warmupFrame =
      first.frame === 0 ? Math.min(1, plan.options.config.durationInFrames - 1) : 0;
    await page.evaluate(
      `globalThis.__VM_SEEK_FRAME__(${warmupFrame}, ${JSON.stringify(plan.options.seed)})`,
    );
    await page.evaluate("globalThis.__VM_READINESS__()", { awaitPromise: true });
  }

  const results: (NativeFrameCapture | undefined)[] = new Array(plan.frames.length).fill(undefined);

  const outcomes = await Promise.allSettled(
    chunks.map(async (chunk, chunkIndex) => {
      const page = pages[chunkIndex];
      if (page === undefined) return;
      for (const { frame, position } of chunk) {
        results[position] = await captureOneFrame(page, plan, frame, outputPathFor(plan, frame));
      }
    }),
  );

  const failure = outcomes.find(
    (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
  );
  if (failure !== undefined) {
    const reason = failure.reason;
    if (reason instanceof NativeRendererError) throw reason;
    throw new NativeRendererError(
      "NATIVE_CAPTURE_FAILED",
      `native frame capture failed: ${reason instanceof Error ? reason.message : String(reason)}`,
      { cause: reason },
    );
  }

  return results.map((entry, index) => {
    if (entry === undefined) {
      throw new NativeRendererError(
        "NATIVE_CAPTURE_FAILED",
        `frame ${String(plan.frames[index])} produced no capture`,
      );
    }
    return entry;
  });
}

/** Seek one tab to one frame, await readiness, screenshot, verify and hash. */
async function captureOneFrame(
  page: CdpPage,
  plan: CapturePlan,
  frame: number,
  outputPath: string | undefined,
): Promise<NativeFrameCapture> {
  const seek = await page.evaluate<{ ok?: boolean; frame?: number }>(
    `globalThis.__VM_SEEK_FRAME__(${frame}, ${JSON.stringify(plan.options.seed)})`,
  );
  if (seek?.ok !== true || seek.frame !== frame) {
    throw new NativeRendererError(
      "NATIVE_READINESS_FAILED",
      `host harness did not acknowledge seek to frame ${frame}`,
      { frame },
    );
  }

  const readiness = await page.evaluate<{
    ready?: boolean;
    frame?: number;
    errors?: readonly string[];
  }>("globalThis.__VM_READINESS__()", { awaitPromise: true });
  if (readiness?.ready !== true || readiness.frame !== frame) {
    throw new NativeRendererError(
      "NATIVE_READINESS_FAILED",
      `host harness was not ready at frame ${frame}`,
      { frame },
    );
  }
  const pageErrors = readiness.errors ?? [];
  if (pageErrors.length > 0) {
    throw new NativeRendererError(
      "NATIVE_READINESS_FAILED",
      `scene reported errors at frame ${frame}: ${pageErrors.join("; ")}`,
      { frame },
    );
  }

  const png = await page.captureScreenshotPng();
  const dimensions = readPngDimensions(png);
  if (
    dimensions.width !== plan.options.config.width ||
    dimensions.height !== plan.options.config.height
  ) {
    throw new NativeRendererError(
      "NATIVE_DIMENSION_MISMATCH",
      `captured frame ${frame} is ${dimensions.width}x${dimensions.height}, expected ${plan.options.config.width}x${plan.options.config.height}`,
      { frame },
    );
  }

  let writtenPath: string | undefined;
  const outputDir = plan.options.outputDir;
  if (outputPath !== undefined) {
    if (outputDir !== undefined) assertWithinLockedDir(outputDir, outputPath);
    await mkdir(dirname(outputPath), { recursive: true });
    // Fail closed on a pre-existing symlink: `writeFile` would otherwise follow
    // it and write outside the locked output directory (I-7).
    await assertNotSymlinkTarget(outputPath);
    await writeFile(outputPath, png);
    writtenPath = outputPath;
  }

  return {
    frame,
    contentHash: sha256OfBuffer(png),
    width: dimensions.width,
    height: dimensions.height,
    png,
    ...(writtenPath === undefined ? {} : { outputPath: writtenPath }),
    diagnostics: [],
  };
}
