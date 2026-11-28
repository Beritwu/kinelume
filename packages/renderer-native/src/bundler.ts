// M1-01 Native Chrome CDP Renderer — esbuild host-document bundler.
//
// Builds the scene entry plus this package's native React frame clock into ONE
// self-contained IIFE and wraps it in a minimal HTML harness exposing:
//
//   window.__VM_SEEK_FRAME__(frame, seed?)
//     Re-renders the scene at the exact integer frame with a React-flushed
//     commit and returns `{ ok, frame, seed }` synchronously.
//   window.__VM_READINESS__()
//     Awaits `document.fonts.ready`, every `<img>` decode, and any registered
//     readiness hook, then returns `{ ready: true, frame, seed, errors }`.
//
// Design constraints:
//   - `write: false`: nothing is written to disk, so no `node_modules/.cache`
//     or webpack-style directory is ever created (A03). The returned HTML is
//     fully inline.
//   - `format: "iife"` + `platform: "browser"`: the result is a single
//     self-contained document with no module loader and no network fetches.
//   - The workspace resolver plugin maps `@motion/*` source packages and their
//     NodeNext `.js` specifiers, so the entry can be authored against the real
//     workspace contracts without pre-building them.

import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import type { SeededRandom } from "@motion/browser-runtime/seeded-random";
import { build, type Plugin } from "esbuild";

import { NATIVE_FRAME_FORMAT } from "./contracts.js";
import { NativeRendererError } from "./errors.js";

/** The seed domain reused verbatim from the native frame clock. */
type FrameClockSeed = SeededRandom["seed"];

/** Package directory (`packages/renderer-native`), independent of CWD. */
const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Monorepo root, derived from the package location (never from CWD). */
const REPO_ROOT = resolve(PACKAGE_DIR, "..", "..");

/** Options for {@link bundleNativeHostDocument}. */
export interface NativeHostDocumentOptions {
  /** Absolute path to a `.ts`/`.tsx` module exporting the scene component. */
  readonly entryPoint: string;
  /** Fixed framing configuration handed to the host context. */
  readonly config: FrameClockConfig;
  /** Explicit PRNG seed handed to the host context. */
  readonly seed: FrameClockSeed;
  /** Optional deterministic input props passed to the scene component. */
  readonly inputProps?: Readonly<Record<string, unknown>>;
  /** Initial frame rendered before the first explicit seek; defaults to 0. */
  readonly initialFrame?: number;
  /** Override the repository root (tests); defaults to the detected root. */
  readonly workingDir?: string;
}

/** The self-contained host document produced by the bundler. */
export interface NativeHostDocumentBundle {
  /** Full HTML document with the IIFE and bootstrap inline. */
  readonly html: string;
  /** The IIFE JavaScript alone (useful for assertions/diagnostics). */
  readonly javascript: string;
  /** UTF-8 byte length of {@link html}. */
  readonly bytes: number;
  /** Wall-clock bundling time. */
  readonly durationMs: number;
  /** Absolute or repo-relative input module paths esbuild consumed. */
  readonly inputModules: readonly string[];
  /** Media type every captured frame uses. */
  readonly frameFormat: typeof NATIVE_FRAME_FORMAT;
}

function readPackageExports(repoRoot: string, packageName: string): Record<string, unknown> {
  const packageJsonPath = resolve(repoRoot, "packages", packageName, "package.json");
  const parsed = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
    readonly exports?: Record<string, unknown>;
  };
  return parsed.exports ?? {};
}

/** Pick the source target from an exports entry (`string` or `{default|types}`). */
function exportTarget(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (typeof entry === "object" && entry !== null) {
    const record = entry as Record<string, unknown>;
    const candidate = record["default"] ?? record["types"];
    if (typeof candidate === "string") return candidate;
  }
  return undefined;
}

/**
 * Resolve `@motion/<pkg>[/<subpath>]` to workspace TypeScript source.
 *
 * The exports map of each workspace package is the single source of truth for
 * which files are importable; bundling never reaches into a package's private
 * implementation files.
 */
function createWorkspaceResolverPlugin(repoRoot: string): Plugin {
  const exportsCache = new Map<string, Record<string, unknown>>();
  const exportsFor = (pkg: string): Record<string, unknown> => {
    let cached = exportsCache.get(pkg);
    if (cached === undefined) {
      cached = readPackageExports(repoRoot, pkg);
      exportsCache.set(pkg, cached);
    }
    return cached;
  };

  return {
    name: "motion-native-workspace",
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^@motion\/([a-z0-9-]+)(?:\/(.*))?$/ }, (args) => {
        const match = /^@motion\/([a-z0-9-]+)(?:\/(.*))?$/.exec(args.path);
        const packageName = match?.[1];
        if (packageName === undefined) {
          return { errors: [{ text: `cannot parse workspace specifier ${args.path}` }] };
        }
        let exportsMap: Record<string, unknown>;
        try {
          exportsMap = exportsFor(packageName);
        } catch (error) {
          return {
            errors: [
              {
                text: `unknown workspace package @motion/${packageName}: ${
                  error instanceof Error ? error.message : String(error)
                }`,
              },
            ],
          };
        }
        const subpath = match?.[2];
        const key = subpath === undefined || subpath.length === 0 ? "." : `./${subpath}`;
        const target = exportTarget(exportsMap[key]);
        if (target === undefined) {
          return {
            errors: [{ text: `no export ${JSON.stringify(key)} in @motion/${packageName}` }],
          };
        }
        return {
          path: resolve(repoRoot, "packages", packageName, target.replace(/^\.\//, "")),
        };
      });

      // NodeNext `.js` specifier in TypeScript source → the real `.ts`/`.tsx`.
      pluginBuild.onResolve({ filter: /\.js$/ }, (args) => {
        if (!args.path.startsWith(".")) return undefined;
        const base = resolve(args.resolveDir, args.path.replace(/\.js$/, ""));
        for (const extension of [".ts", ".tsx"]) {
          if (existsSync(base + extension)) return { path: base + extension };
        }
        return undefined;
      });
    },
  };
}

/** JSON safe for embedding in an inline `<script>` element. */
function inlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Inline JS safe for embedding in a `<script>` element. */
function inlineScript(js: string): string {
  return js.replace(/<\/script/gi, "<\\/script");
}

/**
 * The bootstrap/harness source.
 *
 * It is fed to esbuild via `stdin` so no staging file is ever written. The
 * scene entry is referenced by its absolute path, so no relative resolution
 * from a temp directory can fail.
 */
function createHarnessSource(entryPoint: string): string {
  return `
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { FrameClockProvider } from "@motion/renderer-native/frame-clock-context";
import * as DocumentModule from ${JSON.stringify(entryPoint)};

const initial = globalThis.__VM_INITIAL__ || {};
const config = initial.config;
const inputProps = initial.inputProps || {};
const errors = [];
let frame = Number.isInteger(initial.frame) ? initial.frame : 0;
let seed = initial.seed === undefined ? 0 : initial.seed;

globalThis.__VM_HOST_HOOKS__ = [];

// The readiness-hook bridge MUST exist before the initial render: host
// primitives (LockedFontLoader, BrandFont, NativeVideo) register their gates in
// useLayoutEffect during the initial mount, and an undefined bridge silently
// downgrades registration to a no-op. Defining it after the first flushSync
// would therefore drop every first-mount hook from __VM_READINESS__.
globalThis.__VM_REGISTER_READINESS_HOOK__ = (hook, name) => {
  if (typeof hook !== "function") {
    throw new TypeError("readiness hook must be a function");
  }
  globalThis.__VM_HOST_HOOKS__.push({ hook, name: name === undefined ? null : String(name) });
  return globalThis.__VM_HOST_HOOKS__.length - 1;
};

function recordError(value) {
  const message = value && value.message ? String(value.message) : String(value);
  if (errors.indexOf(message) === -1) errors.push(message);
}

globalThis.addEventListener("error", (event) => {
  recordError((event && (event.error || event.message)) || "unknown error");
});
globalThis.addEventListener("unhandledrejection", (event) => {
  recordError((event && event.reason) || "unhandled rejection");
});

const Candidate = DocumentModule.default || DocumentModule.Root || DocumentModule.Composition || DocumentModule.App;
if (typeof Candidate !== "function") {
  throw new Error("native host document has no default/Root/Composition component export");
}

const sceneElement = () => createElement(
  FrameClockProvider,
  { config, frame, seed },
  createElement(Candidate, inputProps),
);

const container = document.getElementById("vm-root");
if (!container) {
  throw new Error("native host document is missing the #vm-root container");
}
const root = createRoot(container);
flushSync(() => {
  root.render(sceneElement());
});

globalThis.__VM_SEEK_FRAME__ = (nextFrame, nextSeed) => {
  if (!Number.isInteger(nextFrame) || nextFrame < 0) {
    throw new RangeError("__VM_SEEK_FRAME__ requires a non-negative integer frame");
  }
  frame = nextFrame;
  if (nextSeed !== undefined) seed = nextSeed;
  flushSync(() => {
    root.render(sceneElement());
  });
  return { ok: true, frame, seed };
};

globalThis.__VM_READINESS__ = async () => {
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }
  const images = Array.from(document.images || []);
  await Promise.all(
    images.map((image) => (typeof image.decode === "function" ? image.decode().catch(() => undefined) : undefined)),
  );
  const hooks = globalThis.__VM_HOST_HOOKS__.slice();
  for (const entry of hooks) {
    await entry.hook();
  }
  // Force style/layout so the screenshot sees the committed frame.
  void document.body.offsetHeight;
  return { ready: true, frame, seed, errors: errors.slice() };
};

globalThis.__VM_HOST_READY__ = true;
`;
}

/** Minimal page chrome shared by every rendered frame. */
const BASE_STYLES = `
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #ffffff; }
  #vm-root { width: 100%; height: 100%; }
  *, *::before, *::after { box-sizing: border-box; animation: none !important; transition: none !important; }
`;

/**
 * Bundle a scene entry into a self-contained HTML host document.
 *
 * @throws {NativeRendererError} code `NATIVE_BUNDLE_FAILED` when esbuild fails
 *   or the entry cannot be resolved.
 */
export async function bundleNativeHostDocument(
  options: NativeHostDocumentOptions,
): Promise<NativeHostDocumentBundle> {
  if (!options.entryPoint || !existsSync(options.entryPoint)) {
    throw new NativeRendererError(
      "NATIVE_BUNDLE_FAILED",
      `scene entry point does not exist: ${options.entryPoint}`,
    );
  }

  const repoRoot = options.workingDir ?? REPO_ROOT;
  const startedAt = Date.now();
  const initial = {
    config: options.config,
    seed: options.seed,
    inputProps: options.inputProps ?? {},
    frame: options.initialFrame ?? 0,
  };

  let result: Awaited<ReturnType<typeof build>>;
  try {
    result = await build({
      stdin: {
        contents: createHarnessSource(options.entryPoint),
        resolveDir: PACKAGE_DIR,
        sourcefile: "motion-native-host.tsx",
        loader: "tsx",
      },
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: ["chrome110"],
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      // Locked brand/locked fonts are imported as real font files by the host;
      // inline them as base64 data URLs so the document is fully self-contained
      // and no external file path can escape the page.
      loader: {
        ".woff2": "dataurl",
        ".woff": "dataurl",
        ".ttf": "dataurl",
        ".otf": "dataurl",
      },
      legalComments: "none",
      logLevel: "silent",
      metafile: true,
      absWorkingDir: repoRoot,
      nodePaths: [resolve(PACKAGE_DIR, "node_modules"), resolve(repoRoot, "node_modules")],
      plugins: [createWorkspaceResolverPlugin(repoRoot)],
    });
  } catch (error) {
    const message =
      error !== null && typeof error === "object" && "errors" in error
        ? (error as { errors: { text: string }[] }).errors.map((entry) => entry.text).join("; ")
        : error instanceof Error
          ? error.message
          : String(error);
    throw new NativeRendererError("NATIVE_BUNDLE_FAILED", `esbuild bundling failed: ${message}`, {
      cause: error,
    });
  }

  const output = result.outputFiles?.[0];
  if (output === undefined) {
    throw new NativeRendererError(
      "NATIVE_BUNDLE_FAILED",
      "esbuild produced no output for the native host document",
    );
  }
  const javascript = output.text;
  const html = [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<style>${BASE_STYLES}</style>`,
    "</head>",
    "<body>",
    '<div id="vm-root"></div>',
    `<script>globalThis.__VM_INITIAL__ = ${inlineJson(initial)};</script>`,
    `<script>${inlineScript(javascript)}</script>`,
    "</body>",
    "</html>",
  ].join("\n");

  return {
    html,
    javascript,
    bytes: Buffer.byteLength(html, "utf8"),
    durationMs: Date.now() - startedAt,
    inputModules: Object.keys(result.metafile?.inputs ?? {}),
    frameFormat: NATIVE_FRAME_FORMAT,
  };
}

/** Exposed for tests: the detected monorepo root. */
export const NATIVE_REPO_ROOT = REPO_ROOT;
