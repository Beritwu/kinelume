// N04-05 Canvas Adapter — still (single-frame) render.
//
// Sources of truth:
//   - Node doc docs/construction/N04-browser-runtime/N04-05-canvas-adapter-still-render.md
//     §6/§7/§8/§10/§11/§13.
//   - docs/research/motion-mcp-arch-review/08-renderer-scope-classification.md §1.3
//     (Canvas/Skia = CORE; A-grade determinism = pure function + seed + fixed
//     backend + headless per-frame capture).
//   - docs/construction/ARCHITECTURE.md §2.4 AI-18 (frame bytes never cross a
//     Protobuf/JSON message boundary; results are referenced by file/hash) and
//     §3 I-4 (resource quota: byte cap + wall-clock timeout + full process-tree
//     cleanup).
//
// This node implements the SINGLE-FRAME path only. Frame-sequence (range)
// rendering is a separate technical fact owned by N04-06 and is deliberately
// absent here. The `@napi-rs/canvas` browserless CPU path, Remotion, SVG,
// Three.js, Blender and Manim paths are all forbidden here (node §8).
//
// The adapter is a CONSUMER of the N04-01..04 contracts: it imports frame
// addressing, seeded randomness, asset references and diagnostic envelopes from
// `@motion/browser-runtime/*` and never redefines them.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import puppeteer, { type Browser } from "puppeteer";

import {
  isFrameInRange,
  validateFrameClockConfig,
  FrameClockError,
  isPositiveInteger,
  type FrameClock,
  type FrameClockConfig,
} from "@motion/browser-runtime/frame-clock";
import { type SeededRandom } from "@motion/browser-runtime/seeded-random";
import {
  isValidAssetReference,
  type AssetReference,
  type AssetResolution,
  type AssetResolver,
} from "@motion/browser-runtime/asset-reference";
import {
  createDiagnostic,
  type DiagnosticEnvelope,
  type DiagnosticPhase,
} from "@motion/browser-runtime/diagnostic";

import { assertChromeVersionLocked, ChromeVersionLockError } from "./chrome-version-lock/index.js";
import { buildStillHostHtml } from "./host/host-page.js";
import {
  requireRegisteredSceneSource,
  type RegisteredCanvasScene,
} from "./scene-source-gate.js";

/** Default wall-clock budget for one still render (I-4), in milliseconds. */
export const DEFAULT_STILL_RENDER_TIMEOUT_MS = 15_000;

/**
 * Default byte ceiling for one still frame's captured PNG (I-4).
 *
 * The N04-05 capture is an in-process buffer (no subprocess stdout), so this is
 * the "output byte ceiling" leg of the triple defense applied to the render path
 * itself: an absurd scene cannot exhaust memory with an unbounded screenshot.
 */
export const DEFAULT_STILL_RENDER_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/** Stable diagnostic codes emitted by the still-render path. */
export const STILL_RENDER_DIAGNOSTIC_CODES = {
  ASSET_RESOLUTION_FAILED: "STILL_RENDER_ASSET_RESOLUTION_FAILED",
  LAUNCH_FAILED: "STILL_RENDER_LAUNCH_FAILED",
  CHROME_VERSION_LOCK_MISMATCH: "STILL_RENDER_CHROME_VERSION_LOCK_MISMATCH",
  CAPTURE_FAILED: "STILL_RENDER_CAPTURE_FAILED",
  TIMEOUT: "STILL_RENDER_TIMEOUT",
  OUTPUT_LIMIT: "STILL_RENDER_OUTPUT_LIMIT",
} as const;

/**
 * The subset of the browser Canvas2D drawing surface a {@link CanvasScene} may
 * use.
 *
 * The adapter itself never draws; it forwards the real
 * `CanvasRenderingContext2D` from the headless page. This structural type is
 * declared locally so `packages/renderer-canvas` does not require the DOM lib
 * (TS `lib: ["ES2022"]`) while still giving scene authors a typed drawing
 * surface. It is intentionally open for extension in later Canvas nodes.
 */
export interface Canvas2DContext {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  scale(x: number, y: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  rect(x: number, y: number, w: number, h: number): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  fill(): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  drawImage(image: unknown, dx: number, dy: number): void;
}

/**
 * A pure Canvas drawing function addressed by a single integer frame.
 *
 * Contract (node §6.1): given `t`, `random` and `assets`, the function draws
 * deterministically and reads no external mutable state. It is serialized into
 * the headless page via `Function.prototype.toString()`; scenes that close over
 * external bindings are therefore NOT supported by this node and are a recorded
 * limitation (production bundling belongs to later N05 integration).
 */
export type CanvasScene = (
  ctx: Canvas2DContext,
  t: number,
  random: SeededRandom,
  assets: ReadonlyMap<string, AssetResolution>,
) => void | Promise<void>;

/**
 * Result of a still render (node §6.1).
 *
 * `imageBytes` is returned in-process only (node §9 INTERFACE_QUESTION): AI-18
 * forbids frame bytes on a cross-process message boundary, not as a same-process
 * function return value. `contentHash` uses the N04-03 `sha256:<hex>` form so it
 * can be compared against `AssetReference.contentHash` and CAS keys.
 */
export interface StillRenderResult {
  readonly frame: number;
  readonly imageBytes: Buffer;
  readonly format: "png";
  readonly contentHash: string;
  readonly diagnostics: DiagnosticEnvelope[];
}

/** Optional inputs beyond the fixed `(scene, frame, config)` triple (node §6). */
export interface StillRenderOptions {
  /** Explicit PRNG seed for this frame (N04-02). Required by node §6.2b. */
  readonly seed: string | number;
  /** Content-addressed assets the scene depends on, keyed by scene-local id. */
  readonly assets?: ReadonlyMap<string, AssetReference>;
  /** Resolver mapping each {@link AssetReference} to a browser-loadable form. */
  readonly assetResolver?: AssetResolver;
  /** Overrides {@link DEFAULT_STILL_RENDER_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** Overrides {@link DEFAULT_STILL_RENDER_MAX_OUTPUT_BYTES} (I-4 output ceiling). */
  readonly maxOutputBytes?: number;
  /** Test seam; defaults to a headless Chrome launch via Puppeteer. */
  readonly launchBrowser?: () => Promise<Browser>;
}

/**
 * Build a minimal {@link FrameClock} for still rendering from N04-01's contract.
 *
 * `frameToTime` is the frozen `t = frame / fps` law; `seekFrame` rejects
 * out-of-range frames with a `FrameClockError`. Exposed so the adapter's frame
 * addressing is exercised by tests directly.
 */
export function createStillFrameClock(config: FrameClockConfig): FrameClock {
  const validated = validateFrameClockConfig(config);
  return {
    config: validated,
    frameToTime(frame: number): number {
      return frame / validated.fps;
    },
    seekFrame(frame: number): void {
      if (!isFrameInRange(validated, frame)) {
        throw new FrameClockError(
          "FRAME_CLOCK_OUT_OF_RANGE",
          `frame ${frame} is not addressable for durationInFrames ${validated.durationInFrames}`,
          frame,
        );
      }
    },
  };
}

/** Canonical N04-03 content hash (`sha256:<hex>`) of raw bytes. */
export function contentHashOf(bytes: Buffer): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/**
 * Render exactly one frame of a {@link CanvasScene} and return its PNG bytes.
 *
 * Fast-fails (throws) on unrecoverable configuration errors: invalid frame
 * config (via N04-01), a non-addressable `frame`, a non-function scene, a
 * missing `seed`, or a non-positive `timeoutMs`/`maxOutputBytes`. Every
 * recoverable failure (asset resolution, headless launch, Chrome version-lock
 * mismatch, scene execution, wall-clock timeout, output byte-ceiling breach) is
 * mapped to a structured {@link DiagnosticEnvelope} and returned inside the
 * result instead of being thrown (node §6.2f).
 */
export async function renderStill(
  scene: RegisteredCanvasScene,
  frame: number,
  config: FrameClockConfig,
  options: StillRenderOptions,
): Promise<StillRenderResult> {
  validateFrameClockConfig(config);
  if (!isFrameInRange(config, frame)) {
    throw new FrameClockError(
      "FRAME_CLOCK_OUT_OF_RANGE",
      `frame ${frame} is not addressable for durationInFrames ${config.durationInFrames}`,
      frame,
    );
  }
  if (typeof scene !== "object" || scene === null || typeof scene.scene !== "function") {
    throw new TypeError(
      "renderStill: scene must be a RegisteredCanvasScene (use registerCanvasScene); " +
        "the ungated path no longer exists (ACR-VL-07).",
    );
  }
  if (options === undefined || options === null) {
    throw new TypeError("renderStill: options is required");
  }
  if (options.seed === undefined) {
    throw new TypeError("renderStill: options.seed is required");
  }
  // FP10 scene-source gate (ACR-VL-07): only a reviewed, hash-locked registry
  // entry may reach the page's `new Function`. This fails closed before any
  // browser is launched.
  const sceneSource = scene.scene.toString();
  requireRegisteredSceneSource(scene.registry, scene.hash, sceneSource);
  const timeoutMs = options.timeoutMs ?? DEFAULT_STILL_RENDER_TIMEOUT_MS;
  if (!isPositiveInteger(timeoutMs)) {
    throw new RangeError(
      `renderStill: options.timeoutMs must be a positive integer, received ${String(timeoutMs)}`,
    );
  }
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_STILL_RENDER_MAX_OUTPUT_BYTES;
  if (!isPositiveInteger(maxOutputBytes)) {
    throw new RangeError(
      `renderStill: options.maxOutputBytes must be a positive integer, received ${String(maxOutputBytes)}`,
    );
  }

  const diagnostics: DiagnosticEnvelope[] = [];

  const clock = createStillFrameClock(config);
  const t = clock.frameToTime(frame);
  const sceneSources = scene.registry.entries();
  const launch = options.launchBrowser ?? launchStillRendererBrowser;

  let browser: Browser | undefined;
  let browserPid: number | undefined;
  // Set when the deadline wins the launch race (FIX-03). `launch()` is still in
  // flight at that moment and the eventual Browser is not owned by any other
  // cleanup path, so it must be closed by a late continuation instead of being
  // orphaned (I-4).
  let abandonedLaunch: Promise<Browser> | undefined;

  // ONE call-level deadline (I-4; node §6.3/§11.4) covers every phase of the
  // call — asset resolution, browser launch, the N04-07 Chrome version lock and
  // the in-page render — with a single shared budget. Asset resolution previously
  // ran before any deadline existed, so a resolver that never settled hung the
  // whole call and the N04-06 range budget could not bound it either. Racing it
  // against this same deadline (rather than a separate resolver budget) keeps one
  // consistent wall-clock cap for the call.
  const deadline = createDeadline(timeoutMs, () => {
    killBrowserTreeByPid(browserPid);
    void closeBrowserQuietly(browser);
  });

  try {
    let assets: Map<string, AssetResolution>;
    try {
      assets = await Promise.race([
        resolveAssetsForFrame(options.assets, options.assetResolver),
        deadline.promise,
      ]);
    } catch (error) {
      // A deadline expiry is a wall-clock timeout, not an asset failure; let it
      // fall through to the shared `capture`/`STILL_RENDER_TIMEOUT` mapping.
      if (isDeadlineError(error)) {
        throw error;
      }
      diagnostics.push(
        diagnosticFromError(
          "asset",
          STILL_RENDER_DIAGNOSTIC_CODES.ASSET_RESOLUTION_FAILED,
          frame,
          error,
        ),
      );
      return failureResult(frame, diagnostics);
    }

    const launchPromise = launch();
    try {
      browser = await Promise.race([launchPromise, deadline.promise]);
    } catch (error) {
      // The deadline won the launch race: `launchPromise` is still in flight and
      // its eventual Browser is not assigned to `browser`, so the `finally` below
      // cannot close it. Remember it so the outer catch can attach a late
      // cleanup (FIX-03) rather than leak the orphaned process tree.
      if (isDeadlineError(error)) {
        abandonedLaunch = launchPromise;
      }
      throw error;
    }
    browserPid = browser.process()?.pid;

    // N04-07 Chrome version lock — the first post-launch check (policy §9),
    // performed before any page is opened or frame captured. A browser that is
    // not the pinned build makes every frame's determinism untrustworthy, so
    // this is fail-closed: no frame is rendered from a drifting engine, the
    // mismatch is reported as a structured diagnostic, and the browser is still
    // closed by the `finally` below (I-4). The version read is bounded by the
    // existing per-render deadline so it cannot outlive the wall-clock budget.
    const reportedChromeVersion = await Promise.race([browser.version(), deadline.promise]);
    try {
      assertChromeVersionLocked(reportedChromeVersion);
    } catch (error) {
      diagnostics.push(
        diagnosticFromError(
          "load",
          STILL_RENDER_DIAGNOSTIC_CODES.CHROME_VERSION_LOCK_MISMATCH,
          frame,
          error,
          {
            ...(error instanceof ChromeVersionLockError
              ? { expected: error.expected, actual: error.actual }
              : {}),
            ...(browserPid !== undefined ? { browserPid } : {}),
          },
        ),
      );
      return failureResult(frame, diagnostics);
    }

    const imageBytes = await Promise.race([
      renderSceneInBrowser(browser, {
        sceneSourceHash: scene.hash,
        sceneSources,
        t,
        seed: options.seed,
        assets,
        config,
      }),
      deadline.promise,
    ]);

    // I-4 output byte ceiling: a capture that exceeds the budget is rejected
    // before its bytes enter the pipeline (the browser is still closed by the
    // `finally` below, so no tree is left behind).
    if (imageBytes.byteLength > maxOutputBytes) {
      diagnostics.push(
        diagnosticFromError(
          "capture",
          STILL_RENDER_DIAGNOSTIC_CODES.OUTPUT_LIMIT,
          frame,
          new Error(
            `captured frame is ${imageBytes.byteLength} bytes, exceeding the ${maxOutputBytes} byte output ceiling`,
          ),
          { outputBytes: imageBytes.byteLength, maxOutputBytes },
        ),
      );
      return failureResult(frame, diagnostics);
    }

    return {
      frame,
      imageBytes,
      format: "png",
      contentHash: contentHashOf(imageBytes),
      diagnostics,
    };
  } catch (error) {
    const timedOut = isDeadlineError(error);
    const code = timedOut
      ? STILL_RENDER_DIAGNOSTIC_CODES.TIMEOUT
      : STILL_RENDER_DIAGNOSTIC_CODES.CAPTURE_FAILED;
    const message = timedOut
      ? `still render exceeded the ${timeoutMs}ms wall-clock deadline`
      : "headless still render failed";
    const diagnostic = diagnosticFromError(
      "capture",
      code,
      frame,
      errorWithMessage(error, message),
      {
        ...(browserPid !== undefined ? { browserPid } : {}),
      },
    );
    diagnostics.push(diagnostic);
    // FIX-03: a launch that resolves only after the deadline has already won is
    // still closed (and its pid recorded on the timeout diagnostic, best effort).
    if (timedOut && abandonedLaunch !== undefined) {
      closeAbandonedLaunch(abandonedLaunch, diagnostic);
    }
    return failureResult(frame, diagnostics);
  } finally {
    deadline.clear();
    await closeBrowserQuietly(browser);
  }
}

interface SceneRenderInput {
  readonly sceneSourceHash: string;
  readonly sceneSources: readonly import("@motion/core/scene-source").SceneSourceEntry[];
  readonly t: number;
  readonly seed: string | number;
  readonly assets: ReadonlyMap<string, AssetResolution>;
  readonly config: FrameClockConfig;
}

async function renderSceneInBrowser(browser: Browser, input: SceneRenderInput): Promise<Buffer> {
  const page = await browser.newPage();
  try {
    await page.setViewport({
      width: input.config.width,
      height: input.config.height,
      deviceScaleFactor: 1,
    });
    await page.setContent(buildStillHostHtml(input.config, input.sceneSources), {
      waitUntil: "load",
    });

    const payload = {
      sceneSourceHash: input.sceneSourceHash,
      t: input.t,
      seed: input.seed,
      assets: Array.from(input.assets.entries()),
    };
    // String form avoids needing the DOM lib in this package while still
    // invoking the host's `window.__motionRun`.
    await page.evaluate(`window.__motionRun(${JSON.stringify(payload)})`);

    // `page.screenshot` is the CDP `Page.captureScreenshot` call; with the
    // page's drawing task already completed this is an atomic capture of a
    // fully-drawn canvas (node §6.2d), avoiding a half-drawn frame.
    const shot = await page.screenshot({
      type: "png",
      captureBeyondViewport: false,
      clip: {
        x: 0,
        y: 0,
        width: input.config.width,
        height: input.config.height,
      },
    });
    return Buffer.from(shot);
  } finally {
    await page.close().catch(() => undefined);
  }
}

async function launchStillRendererBrowser(): Promise<Browser> {
  return puppeteer.launch({
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--force-color-profile=srgb",
      "--font-render-hinting=none",
      "--hide-scrollbars",
      "--disable-lcd-text",
    ],
  });
}

async function resolveAssetsForFrame(
  refs: ReadonlyMap<string, AssetReference> | undefined,
  resolver: AssetResolver | undefined,
): Promise<Map<string, AssetResolution>> {
  const resolved = new Map<string, AssetResolution>();
  if (refs === undefined || refs.size === 0) {
    return resolved;
  }
  if (resolver === undefined) {
    throw new Error("renderStill: options.assets were provided without an options.assetResolver");
  }
  for (const [key, ref] of refs) {
    if (!isValidAssetReference(ref)) {
      throw new Error(`renderStill: asset "${key}" is not a valid AssetReference`);
    }
    let resolution = await resolver.resolve(ref);
    if (resolution.kind === "file-path") {
      resolution = await filePathResolutionToDataUrl(resolution.path, ref.mimeType);
    }
    resolved.set(key, resolution);
  }
  return resolved;
}

async function filePathResolutionToDataUrl(
  path: string,
  mimeType: string,
): Promise<AssetResolution> {
  const bytes = await readFile(path);
  return {
    kind: "data-url",
    url: `data:${mimeType};base64,${bytes.toString("base64")}`,
  };
}

interface Deadline {
  readonly promise: Promise<never>;
  clear(): void;
}

function createDeadline(timeoutMs: number, onTimeout: () => void): Deadline {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      try {
        onTimeout();
      } finally {
        reject(deadlineError(timeoutMs));
      }
    }, timeoutMs);
  });
  return {
    promise,
    clear(): void {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  };
}

interface DeadlineError extends Error {
  readonly code: "STILL_RENDER_TIMEOUT";
  readonly isDeadline: true;
}

function deadlineError(timeoutMs: number): DeadlineError {
  const error = new Error(
    `still render exceeded the ${timeoutMs}ms wall-clock deadline`,
  ) as Error & { code?: string; isDeadline?: boolean };
  error.code = "STILL_RENDER_TIMEOUT";
  error.isDeadline = true;
  return error as DeadlineError;
}

function isDeadlineError(error: unknown): error is DeadlineError {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { isDeadline?: unknown }).isDeadline === true
  );
}

function killBrowserTreeByPid(pid: number | undefined): void {
  if (pid === undefined) {
    return;
  }
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
      });
    } catch {
      // Best-effort: the process may have already exited.
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Best-effort.
    }
  }
}

async function closeBrowserQuietly(browser: Browser | undefined): Promise<void> {
  if (browser === undefined) {
    return;
  }
  try {
    await browser.close();
  } catch {
    // The process tree may already have been killed by the deadline handler.
  }
}

/**
 * Close a Browser whose `launch()` outlived the call-level deadline (FIX-03).
 *
 * When the deadline wins the launch race, `renderStill` has already returned a
 * timeout result and `browser` was never assigned, so nothing else owns the
 * in-flight launch. This attaches a continuation that, when the launch finally
 * settles, kills its process tree and closes it — leaving no orphaned headless
 * process (I-4). The late pid is recorded on the timeout diagnostic on a
 * best-effort basis (it is unknowable at deadline time).
 */
function closeAbandonedLaunch(launch: Promise<Browser>, diagnostic: DiagnosticEnvelope): void {
  void launch.then(
    (lateBrowser) => {
      const latePid = lateBrowser.process()?.pid;
      if (latePid !== undefined) {
        const envelope = diagnostic as {
          rendererSpecific?: Record<string, unknown>;
        };
        envelope.rendererSpecific = {
          ...(envelope.rendererSpecific ?? {}),
          lateBrowserPid: latePid,
        };
      }
      killBrowserTreeByPid(latePid);
      void closeBrowserQuietly(lateBrowser);
    },
    () => {
      // A launch that rejects after the deadline needs no browser cleanup.
    },
  );
}

function failureResult(frame: number, diagnostics: DiagnosticEnvelope[]): StillRenderResult {
  const imageBytes = Buffer.alloc(0);
  return {
    frame,
    imageBytes,
    format: "png",
    contentHash: contentHashOf(imageBytes),
    diagnostics,
  };
}

function diagnosticFromError(
  phase: DiagnosticPhase,
  code: string,
  frame: number,
  error: unknown,
  rendererSpecific?: Record<string, unknown>,
): DiagnosticEnvelope {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error && error.stack !== undefined ? error.stack : undefined;
  return createDiagnostic({
    phase,
    severity: "error",
    code,
    message,
    frame,
    ...(stack !== undefined ? { stack } : {}),
    ...(rendererSpecific !== undefined ? { rendererSpecific: { ...rendererSpecific } } : {}),
  });
}

function errorWithMessage(error: unknown, message: string): Error {
  if (error instanceof Error) {
    return error;
  }
  return new Error(`${message}: ${String(error)}`);
}
