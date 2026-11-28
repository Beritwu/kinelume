// M1-01 Native Chrome CDP Renderer — unit suite (no Chrome launched).
//
// Covers acceptance criteria that do not need a real browser:
//   A01 — zero dependency on the legacy video framework,
//   A02 — unified RendererAdapter conformance,
//   A03 — esbuild bundling speed and no `.cache` tree,
//   A06 — temp directory lifecycle on success and failure.

import { existsSync, statSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import {
  assertRendererAdapterConformance,
  checkRendererAdapterConformance,
  type AdapterRenderParams,
  type ContentHash,
} from "@motion/core/renderer-adapter";

import { bundleNativeHostDocument } from "./bundler.js";
import type { NativeTempCleanupReport } from "./contracts.js";
import {
  FrameClockProvider,
  useCurrentFrame,
  useSeededRandom,
  useVideoConfig,
} from "./frame-clock-context.js";
import { sha256OfBuffer } from "./hash.js";
import {
  checkDiskHeadroom,
  NATIVE_TEMP_PREFIX,
  sweepStaleRenderTempDirs,
  withTempRenderDir,
} from "./temp-cleanup.js";
import {
  createNativeRendererAdapter,
  nativeRangeDirectoryName,
  nativeStillFileName,
} from "./native-adapter.js";
import type { NativeRenderEngine } from "./contracts.js";
import { NativeRendererError } from "./errors.js";
import {
  assertNotSymlinkTarget,
  createLockedOutputDirectory,
  resolveLockedFilePath,
  resolveLockedSubdirectory,
} from "./output-path-lock.js";

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(PACKAGE_DIR, "..", "..");

const CONFIG = { fps: 30, durationInFrames: 60, width: 320, height: 180 } as const;
const SEED = "unit-seed";

const temporaryRoots: string[] = [];

async function makeTempRoot(label: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `${NATIVE_TEMP_PREFIX}unit-${label}-`));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  while (temporaryRoots.length > 0) {
    const root = temporaryRoots.pop();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  }
});

const LEGACY_PACKAGE = ["rem", "otion"].join("");
const LEGACY_SCOPE = `@${LEGACY_PACKAGE}`;

/** Run `fn` and return whatever it threw, or `undefined` when it did not throw. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

async function listFilesRecursively(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFilesRecursively(path)));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }
  return files;
}

describe("A01 — zero dependency on the legacy video framework", () => {
  it("declares no legacy package in any dependency field", async () => {
    const manifest = JSON.parse(
      await readFile(join(PACKAGE_DIR, "package.json"), "utf8"),
    ) as Record<string, unknown>;
    for (const field of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      const block = manifest[field];
      if (block === undefined || typeof block !== "object" || block === null) continue;
      for (const name of Object.keys(block as Record<string, unknown>)) {
        expect(
          name === LEGACY_PACKAGE || name.startsWith(`${LEGACY_SCOPE}/`),
          `${field}: ${name}`,
        ).toBe(false);
      }
      expect(JSON.stringify(block).includes(LEGACY_PACKAGE), field).toBe(false);
    }
  });

  it("contains no legacy import/specifier in any source or manifest file", async () => {
    const files = await listFilesRecursively(PACKAGE_DIR);
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      if (!/\.(?:ts|tsx|json|md)$/.test(file)) continue;
      const text = await readFile(file, "utf8");
      expect(
        text.includes(LEGACY_PACKAGE),
        `${relative(REPO_ROOT, file)} references the legacy framework`,
      ).toBe(false);
      expect(
        text.includes(LEGACY_SCOPE),
        `${relative(REPO_ROOT, file)} references a legacy scoped package`,
      ).toBe(false);
    }
  });
});

function fakePng(width: number, height: number, marker: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  new DataView(bytes.buffer).setUint32(16, width, false);
  new DataView(bytes.buffer).setUint32(20, height, false);
  new DataView(bytes.buffer).setUint32(24, marker, false);
  return bytes;
}

/** Deterministic fake engine: hashes differ per frame, no browser involved. */
function createFakeEngine(): NativeRenderEngine {
  let lastCleanup: NativeTempCleanupReport = { removed: [], failed: [], complete: true };
  return {
    async captureStill(request) {
      const png = fakePng(
        request.options.config.width,
        request.options.config.height,
        request.frame + 1,
      );
      return {
        frame: request.frame,
        contentHash: sha256OfBuffer(png),
        width: request.options.config.width,
        height: request.options.config.height,
        png,
        ...(request.outputPath === undefined ? {} : { outputPath: request.outputPath }),
        diagnostics: [],
      };
    },
    async captureFrames(request) {
      return {
        frames: request.frames.map((frame) => {
          const png = fakePng(
            request.options.config.width,
            request.options.config.height,
            frame + 1,
          );
          return {
            frame,
            contentHash: sha256OfBuffer(png),
            width: request.options.config.width,
            height: request.options.config.height,
            png,
            diagnostics: [],
          };
        }),
        diagnostics: [],
      };
    },
    lastCleanupReport: () => lastCleanup,
    async dispose() {
      lastCleanup = { removed: [], failed: [], complete: true };
    },
  };
}

const DOCUMENT = {
  kind: "native-composition" as const,
  ref: `sha256:${"a".repeat(64)}` as ContentHash,
  entryPoint: join(PACKAGE_DIR, "src", "frame-clock-context.tsx"),
};

function params(overrides: Partial<AdapterRenderParams> = {}): AdapterRenderParams {
  return { config: CONFIG, seed: SEED, ...overrides };
}

describe("A02 — unified RendererAdapter conformance", () => {
  it("passes checkRendererAdapterConformance and assertRendererAdapterConformance", async () => {
    const outputRoot = await makeTempRoot("conformance");
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document: DOCUMENT,
      engine: createFakeEngine(),
    });
    expect(adapter.rendererId).toBe("native-chrome-cdp");
    expect(adapter.rendererVersion).toBe("1.0.0");
    expect(adapter.capabilities).toEqual({ still: true, range: true, video: false });
    const result = checkRendererAdapterConformance(adapter);
    expect(result.ok).toBe(true);
    expect(result.outputKindEnforced).toBe(true);
    expect(() => assertRendererAdapterConformance(adapter)).not.toThrow();
  });

  it("renderStill returns a content-addressed still output", async () => {
    const outputRoot = await makeTempRoot("still");
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document: DOCUMENT,
      engine: createFakeEngine(),
    });
    const output = await adapter.renderStill(7, params());
    expect(output.kind).toBe("still");
    expect(output.frame).toBe(7);
    expect(output.format).toBe("png");
    expect(output.preview_mode).toBe("same_pipeline_lowq");
    expect(output.reference_eligible).toBe(true);
    expect(output.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("merges effectInputProps into the constructor document input props", async () => {
    const outputRoot = await makeTempRoot("effect-props");
    const seen: Record<string, unknown>[] = [];
    const base = createFakeEngine();
    const engine: NativeRenderEngine = {
      ...base,
      async captureStill(request) {
        seen.push(request.document.inputProps ?? {});
        return base.captureStill(request);
      },
    };
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document: { ...DOCUMENT, inputProps: { seed: SEED, keep: true } },
      engine,
    });
    await adapter.renderStill(0, {
      ...params(),
      effectInputProps: { motionCapabilityEffects: [{ capabilityId: "camera.move" }] },
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      seed: SEED,
      keep: true,
      motionCapabilityEffects: [{ capabilityId: "camera.move" }],
    });
  });

  it("records a configured renderer id (composition-root selection alias)", async () => {
    const outputRoot = await makeTempRoot("renderer-alias");
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document: DOCUMENT,
      engine: createFakeEngine(),
      rendererId: "composition-host",
    });
    expect(adapter.rendererId).toBe("composition-host");
    const output = await adapter.renderStill(0, params());
    expect(output.rendererId).toBe("composition-host");
    expect(checkRendererAdapterConformance(adapter).ok).toBe(true);
  });

  it("renderRange returns an ordered frames output with one entry per frame", async () => {
    const outputRoot = await makeTempRoot("range");
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document: DOCUMENT,
      engine: createFakeEngine(),
    });
    const output = await adapter.renderRange(0, 5, params());
    expect(output.kind).toBe("frames");
    expect(output.startFrame).toBe(0);
    expect(output.endFrame).toBe(5);
    expect(output.frames.map((entry) => entry.frame)).toEqual([0, 1, 2, 3, 4]);
    for (const entry of output.frames) {
      expect(entry.format).toBe("png");
      expect(entry.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
  });

  it("records approximate_live as not reference eligible", async () => {
    const outputRoot = await makeTempRoot("preview-mode");
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document: DOCUMENT,
      engine: createFakeEngine(),
    });
    const output = await adapter.renderStill(0, params({ preview_mode: "approximate_live" }));
    expect(output.preview_mode).toBe("approximate_live");
    expect(output.reference_eligible).toBe(false);
  });

  it("fails closed on an invalid frame clock config", async () => {
    const outputRoot = await makeTempRoot("invalid-config");
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document: DOCUMENT,
      engine: createFakeEngine(),
    });
    await expect(
      adapter.renderStill(0, { config: { ...CONFIG, fps: 0 }, seed: SEED }),
    ).rejects.toMatchObject({ code: "NATIVE_INVALID_CONFIG" });
  });

  it("fails closed on out-of-range still and range requests", async () => {
    const outputRoot = await makeTempRoot("out-of-range");
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document: DOCUMENT,
      engine: createFakeEngine(),
    });
    await expect(adapter.renderStill(CONFIG.durationInFrames, params())).rejects.toMatchObject({
      code: "NATIVE_FRAME_OUT_OF_RANGE",
    });
    await expect(adapter.renderRange(3, 3, params())).rejects.toMatchObject({
      code: "NATIVE_FRAME_OUT_OF_RANGE",
    });
    await expect(
      adapter.renderRange(0, CONFIG.durationInFrames + 1, params()),
    ).rejects.toMatchObject({
      code: "NATIVE_FRAME_OUT_OF_RANGE",
    });
  });

  it("requires a document when the adapter is not constructor-bound", async () => {
    const outputRoot = await makeTempRoot("document-required");
    const adapter = createNativeRendererAdapter({ outputRoot, engine: createFakeEngine() });
    await expect(adapter.renderStill(0, params())).rejects.toBeInstanceOf(NativeRendererError);
    await expect(adapter.renderStill(0, params())).rejects.toMatchObject({
      code: "NATIVE_DOCUMENT_REQUIRED",
    });
  });

  it("accepts a Core document handle and rejects a wrong kind", async () => {
    const outputRoot = await makeTempRoot("document-handle");
    const adapter = createNativeRendererAdapter({ outputRoot, engine: createFakeEngine() });
    const handle = {
      ref: `sha256:${"b".repeat(64)}` as ContentHash,
      kind: "native-composition",
      version: "1",
      entryPoint: DOCUMENT.entryPoint,
    };
    const output = await adapter.renderStill(3, params({ document: handle }));
    expect(output.frame).toBe(3);
    await expect(
      adapter.renderStill(3, params({ document: { ...handle, kind: "other-composition" } })),
    ).rejects.toMatchObject({ code: "NATIVE_DOCUMENT_KIND_MISMATCH" });
  });

  it("exposes the expected on-disk naming convention", () => {
    expect(nativeStillFileName(9)).toBe("still-frame-9.png");
    expect(nativeRangeDirectoryName(0, 48)).toBe("frames-0-48");
  });
});

const SCENE_SOURCE = `
import { useCurrentFrame, useSeededRandom, useVideoConfig } from "@motion/renderer-native/frame-clock-context";

export default function Scene() {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const random = useSeededRandom();
  const x = (frame * 4) % Math.max(1, width - 40);
  const color = \`hsl(\${Math.floor(random.next() * 360)} 80% 50%)\`;
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={width} height={height}>
      <rect width={width} height={height} fill="#ffffff" />
      <rect x={x} y={height / 2} width={40} height={40} fill={color} />
      <text x={8} y={height - 12} fontSize={18} fill="#111111">{String(frame)}</text>
    </svg>
  );
}
`;

describe("A03 — esbuild native host bundler", () => {
  it("bundles a React + FrameClockContext scene quickly into a self-contained harness", async () => {
    const staging = await makeTempRoot("bundle");
    const entryPoint = join(staging, "Scene.tsx");
    await writeFile(entryPoint, SCENE_SOURCE, "utf8");

    const startedAt = Date.now();
    const bundle = await bundleNativeHostDocument({
      entryPoint,
      config: CONFIG,
      seed: SEED,
    });
    const elapsed = Date.now() - startedAt;

    expect(bundle.durationMs).toBeLessThan(2_000);
    expect(elapsed).toBeLessThan(5_000);
    expect(bundle.frameFormat).toBe("png");
    expect(bundle.html).toContain("<!DOCTYPE html>");
    expect(bundle.html).toContain("__VM_SEEK_FRAME__");
    expect(bundle.html).toContain("__VM_READINESS__");
    expect(bundle.html).toContain("__VM_INITIAL__");
    expect(bundle.bytes).toBeGreaterThan(50_000);
    expect(bundle.inputModules.length).toBeGreaterThan(0);

    // Self-contained: the inline IIFE must not emit bare module imports.
    expect(bundle.javascript).not.toMatch(/^\s*import\s+.*\s+from\s+["']/m);
  }, 60_000);

  it("creates no webpack-style `.cache` tree", async () => {
    const cachePath = join(REPO_ROOT, "node_modules", ".cache");
    const existedBefore = existsSync(cachePath);
    const mtimeBefore = existedBefore ? statSync(cachePath).mtimeMs : null;

    const staging = await makeTempRoot("bundle-cache");
    const entryPoint = join(staging, "Scene.tsx");
    await writeFile(entryPoint, SCENE_SOURCE, "utf8");
    await bundleNativeHostDocument({ entryPoint, config: CONFIG, seed: SEED });

    if (!existedBefore) {
      expect(existsSync(cachePath)).toBe(false);
    } else {
      expect(statSync(cachePath).mtimeMs).toBe(mtimeBefore);
    }
  }, 60_000);

  it("fails closed for a missing entry point", async () => {
    await expect(
      bundleNativeHostDocument({
        entryPoint: join(tmpdir(), "definitely-missing-scene.tsx"),
        config: CONFIG,
        seed: SEED,
      }),
    ).rejects.toMatchObject({ code: "NATIVE_BUNDLE_FAILED" });
  });
});

describe("native frame-clock context", () => {
  function probe(): string {
    return renderToStaticMarkup(
      createElement(
        FrameClockProvider,
        { config: CONFIG, frame: 17, seed: SEED },
        createElement(Probe),
      ),
    );
  }

  function Probe(): ReturnType<typeof createElement> {
    const frame = useCurrentFrame();
    const config = useVideoConfig();
    const random = useSeededRandom();
    return createElement(
      "span",
      null,
      `${frame}|${config.fps}|${config.width}x${config.height}|${random.next().toFixed(8)}`,
    );
  }

  it("exposes frame, config and a seeded PRNG without any video framework", () => {
    const first = probe();
    const second = probe();
    expect(first).toBe(second);
    expect(first).toContain("17|30|320x180|");
    expect(first).not.toContain("NaN");
  });

  it("derives a different deterministic stream per frame", () => {
    const frame17 = renderToStaticMarkup(
      createElement(
        FrameClockProvider,
        { config: CONFIG, frame: 17, seed: SEED },
        createElement(Probe),
      ),
    );
    const frame45 = renderToStaticMarkup(
      createElement(
        FrameClockProvider,
        { config: CONFIG, frame: 45, seed: SEED },
        createElement(Probe),
      ),
    );
    expect(frame17).not.toBe(frame45);
    expect(frame45).toBe(
      renderToStaticMarkup(
        createElement(
          FrameClockProvider,
          { config: CONFIG, frame: 45, seed: SEED },
          createElement(Probe),
        ),
      ),
    );
  });
});

describe("A06 — temp/cache lifecycle", () => {
  it("creates a temp dir, runs work, and removes it on success", async () => {
    let observed: string | undefined;
    const value = await withTempRenderDir("motion-native-unit-success-", async (dir) => {
      observed = dir;
      expect(existsSync(dir)).toBe(true);
      await writeFile(join(dir, "artifact.txt"), "hello", "utf8");
      return 42;
    });
    expect(value).toBe(42);
    expect(observed).toBeDefined();
    expect(existsSync(observed as string)).toBe(false);
  });

  it("removes the temp dir even when the work throws", async () => {
    let observed: string | undefined;
    await expect(
      withTempRenderDir("motion-native-unit-throw-", async (dir) => {
        observed = dir;
        await writeFile(join(dir, "artifact.txt"), "hello", "utf8");
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(observed).toBeDefined();
    expect(existsSync(observed as string)).toBe(false);
  });

  it("reports cleanup through the callback", async () => {
    let report: NativeTempCleanupReport | undefined;
    await withTempRenderDir(
      "motion-native-unit-report-",
      async (dir) => {
        expect(dir.length).toBeGreaterThan(0);
      },
      { onCleanup: (value) => (report = value) },
    );
    expect(report?.complete).toBe(true);
    expect(report?.removed.length).toBe(1);
    expect(report?.failed).toEqual([]);
  });

  it("sweeps only stale, prefixed directories", async () => {
    const root = await makeTempRoot("sweep-root");
    const oldDir = join(root, `${NATIVE_TEMP_PREFIX}old`);
    const freshDir = join(root, `${NATIVE_TEMP_PREFIX}fresh`);
    const strangerDir = join(root, "not-ours-old");
    await mkdir(oldDir, { recursive: true });
    await mkdir(freshDir, { recursive: true });
    await mkdir(strangerDir, { recursive: true });
    const tenSecondsAgo = new Date(Date.now() - 10_000);
    await utimes(oldDir, tenSecondsAgo, tenSecondsAgo);
    await utimes(strangerDir, tenSecondsAgo, tenSecondsAgo);

    const report = await sweepStaleRenderTempDirs(root, 1_000);
    expect(report.complete).toBe(true);
    expect(report.removed).toContain(oldDir);
    expect(existsSync(oldDir)).toBe(false);
    expect(existsSync(freshDir)).toBe(true);
    expect(existsSync(strangerDir)).toBe(true);
  });

  it("checks disk headroom and fails closed on an impossible minimum", async () => {
    const root = await makeTempRoot("disk");
    expect(await checkDiskHeadroom(root, 0)).toBe(true);
    expect(await checkDiskHeadroom(root, Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(await checkDiskHeadroom(join(root, "missing"), 0)).toBe(false);
  });
});

describe("output path lock hardening", () => {
  it("rejects a null byte in the output root", async () => {
    const root = await makeTempRoot("lock-null-root");
    const error = thrownBy(() => createLockedOutputDirectory(`${root}\0`));
    expect(error).toBeInstanceOf(NativeRendererError);
    expect(error).toMatchObject({ code: "NATIVE_OUTPUT_PATH_REJECTED" });
  });

  it("rejects a null byte in an output name", async () => {
    const root = await makeTempRoot("lock-null-name");
    const locked = createLockedOutputDirectory(root);
    for (const resolvePath of [resolveLockedFilePath, resolveLockedSubdirectory]) {
      const error = thrownBy(() => resolvePath(locked, "frame\0.png"));
      expect(error).toBeInstanceOf(NativeRendererError);
      expect(error).toMatchObject({ code: "NATIVE_OUTPUT_PATH_REJECTED" });
    }
  });

  it("rejects a pre-existing symlink at a file target before writing", async () => {
    const root = await makeTempRoot("lock-symlink");
    const outside = join(root, "outside.txt");
    await writeFile(outside, "outside", "utf8");
    const link = join(root, "frame-000000.png");
    await symlink(outside, link);

    const error: unknown = await assertNotSymlinkTarget(link).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(NativeRendererError);
    expect(error).toMatchObject({ code: "NATIVE_OUTPUT_PATH_REJECTED" });
    // The guard inspects the link without ever following/writing its target.
    expect(await readFile(outside, "utf8")).toBe("outside");

    // A missing target is allowed (the write creates it), as is a regular file.
    await expect(assertNotSymlinkTarget(join(root, "frame-000001.png"))).resolves.toBeUndefined();
    const regular = join(root, "frame-000002.png");
    await writeFile(regular, "pixels", "utf8");
    await expect(assertNotSymlinkTarget(regular)).resolves.toBeUndefined();
  });
});
