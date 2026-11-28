// M4-02 Controlled `kind: "component"` code-pack runner.
//
// Security and determinism pipeline for a user-authored code component:
//
//   1. `auditCodeComponentSource(source)` runs FIRST. Any violation throws a
//      `CodeComponentGateError` before esbuild or Chrome is touched.
//   2. The source is pre-bundled with esbuild (`write: false`) through an
//      import gate that permits only `react` / `react-dom` (dynamic imports are
//      already rejected by the static gate). The resulting self-contained ESM
//      is written into a throwaway workspace together with a React host entry
//      that mounts one `<canvas>` and invokes `render(...)` on every seek.
//   3. `createNativeCdpRenderEngine` renders the frame order `[0, 17, 45]` and
//      then the reordered `[45, 0, 17]` on real headless Chrome. The two runs
//      must produce 100% byte-identical SHA-256 hashes per frame.
//   4. The workspace (and the Chrome profile inside it) is removed in a
//      `finally` block, so the call leaves zero temp directories behind.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import {
  auditCodeComponentSource,
  type CodeComponentAuditResult,
} from "@motion/core/asset-compiler";
import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import { build, type Plugin } from "esbuild";

import { NATIVE_COMPOSITION_KIND, type NativeCompositionDocument } from "./contracts.js";
import { sha256OfBuffer } from "./hash.js";
import { createNativeCdpRenderEngine } from "./native-engine.js";

/** Package directory (`packages/renderer-native`), independent of CWD. */
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Monorepo root, derived from the package location (never from CWD). */
const REPO_ROOT = resolve(PACKAGE_DIR, "..", "..");

/** The default frame probes proving random-seek determinism. */
export const DEFAULT_CODE_COMPONENT_FRAMES: readonly number[] = Object.freeze([0, 17, 45]);

/** Runtime modules a code component may import; everything else is rejected. */
const ALLOWED_MODULES: readonly string[] = Object.freeze(["react", "react-dom"]);

/** Options for {@link verifyCodeComponentInChrome}. */
export interface VerifyCodeComponentOptions {
  /** The complete source of the code component (`export function render`). */
  readonly source: string;
  /** Positive integer frame rate; defaults to `30`. */
  readonly fps?: number;
  /** Output width in pixels; defaults to `320`. */
  readonly width?: number;
  /** Output height in pixels; defaults to `180`. */
  readonly height?: number;
  /** Total addressable frames; defaults to `max(60, maxFrame + 1)`. */
  readonly durationInFrames?: number;
  /** Explicit render seed; defaults to `0`. */
  readonly seed?: string | number;
  /** Deterministic authored parameters passed through to the component. */
  readonly params?: Readonly<Record<string, unknown>>;
  /** Local content-addressed assets passed through to the component. */
  readonly assets?: Readonly<Record<string, string>>;
  /** Frames to probe; defaults to {@link DEFAULT_CODE_COMPONENT_FRAMES}. */
  readonly frames?: readonly number[];
  /** Explicit Chrome binary; otherwise the renderer resolves it. */
  readonly chromeBinary?: string;
  /** Parent directory for the throwaway workspace; defaults to `os.tmpdir()`. */
  readonly tempRoot?: string;
  /** Per-capture wall-clock budget; defaults to 300 s. */
  readonly timeoutMs?: number;
  /** Concurrent capture tabs; defaults to `1` for byte-stable canvas paints. */
  readonly concurrency?: number;
}

/** The proof returned by a successful (or determinism-failing) verification. */
export interface CodeComponentVerificationProof {
  /** True only when the audit passed AND every frame hash matched on reorder. */
  readonly passed: boolean;
  /** The static security-gate report (always passing when returned). */
  readonly audit: CodeComponentAuditResult;
  /** SHA-256 content hash per probed frame (canonical `sha256:<hex>` form). */
  readonly frameHashes: Readonly<Record<number, string>>;
  /** Verified PNG dimensions per probed frame. */
  readonly frameDimensions: Readonly<
    Record<number, { readonly width: number; readonly height: number }>
  >;
  /** True when `[0,17,45]` and its reverse produced identical hashes. */
  readonly randomSeekVerified: boolean;
  /** Wall-clock time spent auditing, bundling and rendering. */
  readonly durationMs: number;
}

/** Raised when the static security gate rejects the component source. */
export class CodeComponentGateError extends Error {
  readonly audit: CodeComponentAuditResult;

  constructor(audit: CodeComponentAuditResult) {
    const summary = audit.violations
      .slice(0, 6)
      .map(
        (violation) =>
          `${violation.rule}@${String(violation.line)}:${String(violation.column)} ${violation.message}`,
      )
      .join("; ");
    super(`code component rejected by the static security gate: ${summary}`);
    this.name = "CodeComponentGateError";
    this.audit = audit;
  }
}

/** Raised when the component cannot be bundled (syntax, import gate, exports). */
export class CodeComponentBundleError extends Error {
  constructor(message: string, options: { readonly cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "CodeComponentBundleError";
  }
}

/* ------------------------------------------------------------- validation */

function requirePositiveInteger(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new RangeError(`${label} must be a finite integer, received ${String(value)}`);
  }
  if (value <= 0) throw new RangeError(`${label} must be > 0, received ${String(value)}`);
  return value;
}

function isAllowedModule(specifier: string): boolean {
  return ALLOWED_MODULES.some(
    (allowed) => specifier === allowed || specifier.startsWith(`${allowed}/`),
  );
}

/* --------------------------------------------------------------- bundling */

/**
 * esbuild resolver that rejects every runtime import outside `react` /
 * `react-dom` and every relative/absolute import (a code component must be a
 * single self-contained module).
 */
function createImportGatePlugin(): Plugin {
  return {
    name: "vm-code-component-import-gate",
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
        if (isAllowedModule(args.path)) return undefined;
        return {
          errors: [
            {
              text: `code component import ${JSON.stringify(args.path)} is not allowed; only react/react-dom may be imported`,
            },
          ],
        };
      });
      pluginBuild.onResolve({ filter: /^(?:\.\.?\/|\/)/ }, (args) => ({
        errors: [
          {
            text: `code component relative import ${JSON.stringify(args.path)} is not allowed; the component must be one self-contained module`,
          },
        ],
      }));
    },
  };
}

interface PreBundledComponent {
  readonly code: string;
  readonly inputModules: readonly string[];
}

/** Bundle the audited source into self-contained ESM through the import gate. */
async function prebundleComponent(source: string, workspace: string): Promise<PreBundledComponent> {
  let result: Awaited<ReturnType<typeof build>>;
  try {
    result = await build({
      stdin: {
        contents: source,
        resolveDir: workspace,
        sourcefile: "code-component.tsx",
        loader: "tsx",
      },
      bundle: true,
      write: false,
      format: "esm",
      platform: "browser",
      target: ["chrome110"],
      jsx: "automatic",
      legalComments: "none",
      logLevel: "silent",
      metafile: true,
      absWorkingDir: REPO_ROOT,
      nodePaths: [resolve(PACKAGE_DIR, "node_modules"), resolve(REPO_ROOT, "node_modules")],
      external: [
        "react",
        "react-dom",
        "react-dom/client",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
      ],
      plugins: [createImportGatePlugin()],
    });
  } catch (error) {
    const message =
      error !== null && typeof error === "object" && "errors" in error
        ? (error as { errors: { text: string }[] }).errors.map((entry) => entry.text).join("; ")
        : error instanceof Error
          ? error.message
          : String(error);
    throw new CodeComponentBundleError(`code component bundling failed: ${message}`, {
      cause: error,
    });
  }
  const output = result.outputFiles?.[0];
  if (output === undefined) {
    throw new CodeComponentBundleError("esbuild produced no output for the code component");
  }
  return {
    code: output.text,
    inputModules: Object.keys(result.metafile?.inputs ?? {}),
  };
}

/**
 * React host entry. It mounts a single canvas, builds the frame-pure sandbox
 * context and invokes the component's `render` on every frame commit.
 *
 * ABI: `render(sandbox, canvasContext?)`. The first argument is the spec
 * `SandboxedCodeComponentContext`; at runtime it also carries `canvas` and
 * `context` so a one-argument component can draw directly. The optional second
 * argument is the same `CanvasRenderingContext2D`.
 */
const HOST_ENTRY_SOURCE = `
import { useLayoutEffect, useRef } from "react";
import {
  useCurrentFrame,
  useFrameClock,
  useSeededRandom,
  useVideoConfig,
} from "@motion/renderer-native/frame-clock-context";
import * as component from "./component-bundle.js";

export default function CodeComponentHost(props) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const clock = useFrameClock();
  const random = useSeededRandom();
  const canvasRef = useRef(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("code-component host: 2d context unavailable");
    const host = component;
    if (typeof host.render !== "function") {
      throw new Error("code component must export render(sandboxContext, canvasContext?)");
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = "source-over";
    context.clearRect(0, 0, width, height);
    context.save();
    const sandbox = {
      frame,
      fps,
      width,
      height,
      seed: clock.seed,
      rng: {
        next: () => random.next(),
        nextInt: (min, max) => random.nextInt(min, max),
      },
      params: props.params === undefined ? {} : props.params,
      assets: props.assets === undefined ? {} : props.assets,
      canvas,
      context,
    };
    host.render(sandbox, context);
    context.restore();
  }, [frame, fps, width, height, clock.seed, random, props.params, props.assets]);

  useLayoutEffect(() => {
    const host = component;
    if (typeof host.dispose !== "function") return undefined;
    return () => {
      try {
        host.dispose();
      } catch (error) {
        // Disposal must never mask a render failure.
        void error;
      }
    };
  }, []);

  return <canvas ref={canvasRef} width={width} height={height} style={{ display: "block" }} />;
}
`;

/* -------------------------------------------------------------- verifying */

/**
 * Verify a code component end-to-end.
 *
 * @throws {CodeComponentGateError} when the static gate rejects the source
 *   (thrown before any bundling or browser launch).
 * @throws {CodeComponentBundleError} when esbuild/import-gating fails.
 * @throws {NativeRendererError} when the real Chrome capture fails.
 */
export async function verifyCodeComponentInChrome(
  options: VerifyCodeComponentOptions,
): Promise<CodeComponentVerificationProof> {
  const startedAt = Date.now();

  // 1. Security gate FIRST — never touch esbuild or Chrome for a rejected source.
  const audit = auditCodeComponentSource(options.source);
  if (!audit.passed) {
    throw new CodeComponentGateError(audit);
  }

  // 2. Validate the render script.
  const fps = requirePositiveInteger(options.fps ?? 30, "fps");
  const width = requirePositiveInteger(options.width ?? 320, "width");
  const height = requirePositiveInteger(options.height ?? 180, "height");
  const frames = Object.freeze([...(options.frames ?? DEFAULT_CODE_COMPONENT_FRAMES)]);
  if (frames.length < 2) {
    throw new RangeError("frames must contain at least two probes to prove random seek");
  }
  const seenFrames = new Set<number>();
  for (const frame of frames) {
    if (!Number.isInteger(frame) || frame < 0) {
      throw new RangeError(`frame ${String(frame)} must be a non-negative integer`);
    }
    if (seenFrames.has(frame)) throw new RangeError(`duplicate probe frame ${String(frame)}`);
    seenFrames.add(frame);
  }
  const maxFrame = Math.max(...frames);
  const durationInFrames = requirePositiveInteger(
    options.durationInFrames ?? Math.max(60, maxFrame + 1),
    "durationInFrames",
  );
  if (maxFrame >= durationInFrames) {
    throw new RangeError(`frame ${String(maxFrame)} is outside [0, ${String(durationInFrames)})`);
  }
  const concurrency = requirePositiveInteger(options.concurrency ?? 1, "concurrency");
  const timeoutMs = requirePositiveInteger(options.timeoutMs ?? 300_000, "timeoutMs");
  const seed = options.seed ?? 0;

  const workspaceParent = options.tempRoot ?? tmpdir();
  await mkdir(workspaceParent, { recursive: true });
  const workspace = await mkdtemp(resolve(workspaceParent, "vm-code-component-"));
  const chromeProfileRoot = resolve(workspace, "chrome");
  await mkdir(chromeProfileRoot, { recursive: true });

  const engine = createNativeCdpRenderEngine({
    ...(options.chromeBinary === undefined ? {} : { chromeBinary: options.chromeBinary }),
    concurrency,
    timeoutMs,
    tempRoot: chromeProfileRoot,
  });

  try {
    // 3. Pre-bundle through the import gate, then stage the host entry.
    const component = await prebundleComponent(options.source, workspace);
    await writeFile(resolve(workspace, "component-bundle.js"), component.code, "utf8");
    const entryPoint = resolve(workspace, "code-component-entry.tsx");
    await writeFile(entryPoint, HOST_ENTRY_SOURCE, "utf8");

    const document: NativeCompositionDocument = {
      kind: NATIVE_COMPOSITION_KIND,
      ref: sha256OfBuffer(Buffer.from(options.source, "utf8")),
      entryPoint,
      inputProps: {
        params: options.params ?? {},
        assets: options.assets ?? {},
      },
    };
    const config: FrameClockConfig = { fps, durationInFrames, width, height };
    const renderOptions = {
      config,
      seed,
      concurrency,
      timeoutMs,
    } as const;

    // 4. Forward order, then the exact reverse order on fresh browser state.
    const forward = await engine.captureFrames({ document, frames, options: renderOptions });
    const shuffledFrames = Object.freeze([...frames].reverse());
    const shuffled = await engine.captureFrames({
      document,
      frames: shuffledFrames,
      options: renderOptions,
    });

    const hashesByFrame = new Map<number, string>();
    const dimensionsByFrame = new Map<
      number,
      { readonly width: number; readonly height: number }
    >();
    for (const capture of forward.frames) {
      hashesByFrame.set(capture.frame, capture.contentHash);
      dimensionsByFrame.set(capture.frame, { width: capture.width, height: capture.height });
    }
    const randomSeekVerified = shuffled.frames.every(
      (capture) => hashesByFrame.get(capture.frame) === capture.contentHash,
    );

    const frameHashes: Record<number, string> = {};
    const frameDimensions: Record<number, { readonly width: number; readonly height: number }> = {};
    for (const frame of frames) {
      const hash = hashesByFrame.get(frame);
      const dimensions = dimensionsByFrame.get(frame);
      if (hash !== undefined) frameHashes[frame] = hash;
      if (dimensions !== undefined) frameDimensions[frame] = dimensions;
    }

    return {
      passed: audit.passed && randomSeekVerified,
      audit,
      frameHashes: Object.freeze(frameHashes),
      frameDimensions: Object.freeze(frameDimensions),
      randomSeekVerified,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    await engine.dispose();
    await rm(workspace, { recursive: true, force: true });
  }
}
