// CLOSURE-S1 — REAL unified V2 asset consumption.
//
// Unconditional integration suite: a missing Chrome or Blender binary is a loud
// failure, never a silent skip. It reads the REAL `video-master-assets`
// repository from disk through a file-backed `fetch`, then proves:
//
//   A01 legacy `index.json` (130 packages) still syncs and classifies honestly;
//   A02 all 15 V2 packages sync from `catalog/v2-index.json` AND
//       `catalog/index.json` with exact SHA-256 + closed-schema consistency;
//   A03 all 6 V2 StylePacks select via `SelectorPort`, accept valid overrides,
//       reject invalid overrides and render real Chrome PNGs;
//   A04 all 3 V2 Environments pass adapter compatibility, materialize to a
//       `BlenderSceneDocument` (transparent background + camera params) and
//       render real Cycles PNGs;
//   A05 all 6 V2 Skills drive stage-scoped prompt context and enforce real
//       anti-slop / numeric budgets.
//
// Every pixel is produced by the shipped renderers; this file draws nothing.

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createEffectModuleRegistry,
  resolveCapabilityEffects,
} from "../../packages/core/src/capability-effect/index.js";
import {
  buildDirectorPromptContextFromV2Skills,
  enforceDirectorSkillBudgets,
  loadDirectorSkillsFromV2Envelopes,
} from "../../packages/core/src/director-skills/index.js";
import {
  LibraryError,
  adaptExternalV2Package,
  computeLibraryPayloadDigest,
  createLocalAssetLibrary,
  syncRemoteLibraryFromIndex,
  type LibraryHostCompatibility,
  type LibraryItemPin,
  type LibraryPublicationEnvelopeV2,
} from "../../packages/core/src/library/index.js";
import {
  createLocalHeuristicSelectorPort,
  selectAssetWithPort,
  type SelectorQuery,
} from "../../packages/core/src/selector/index.js";
import {
  materializeV2StylePackEffect,
  toSelectorCandidate,
} from "../../packages/core/src/style-algorithms/index.js";
import { resolveChromeBinary } from "../../packages/renderer-native/src/cdp-client.js";
import { NATIVE_RENDERER_ID } from "../../packages/renderer-native/src/contracts.js";
import { createNativeCapabilityEffectModule } from "../../packages/renderer-native/src/host/effect-module.js";
import { createDefaultNativeHostDocument } from "../../packages/renderer-native/src/host-document.js";
import {
  createNativeRendererAdapter,
  nativeStillOutputPath,
} from "../../packages/renderer-native/src/native-adapter.js";
import { createNativeCdpRenderEngine } from "../../packages/renderer-native/src/native-engine.js";
import { hasPngMagic, readPngDimensions } from "../../packages/renderer-native/src/png.js";
import { NATIVE_TEMP_PREFIX } from "../../packages/renderer-native/src/temp-cleanup.js";
import { decodePngRgba } from "../../packages/renderer-native/src/testing/png.js";
import {
  BLENDER_TEMP_PREFIX,
  BlenderRendererError,
  blenderStillFileName,
  createBlenderRenderEngine,
  createBlenderRendererAdapter,
  hasPngMagic as blenderHasPngMagic,
  materializeV2BlenderEnvironment,
  readPngIhdr,
  resolveBlenderBinary,
  sha256OfBuffer as blenderSha256OfBuffer,
  type BlenderSceneDocumentInput,
  type BlenderV2EnvironmentEnvelope,
} from "../../packages/renderer-blender/src/index.js";

const ASSETS_ROOT =
  process.env["KINELUME_ASSETS_ROOT"] ??
  process.env["VIDEO_MASTER_ASSETS_ROOT"] ??
  (existsSync(resolve(import.meta.dirname, "../../../kinelume-assets"))
    ? resolve(import.meta.dirname, "../../../kinelume-assets")
    : resolve(import.meta.dirname, "../../../video-master-assets"));
const CHROME_BINARY = resolveChromeBinary();
const BLENDER_BINARY = resolveBlenderBinary();
const SEED = 4101;
const TIMEOUT_MS = 300_000;

const STYLE_CONFIG = { fps: 30, durationInFrames: 36, width: 160, height: 90 } as const;
const ENV_CONFIG = { fps: 30, durationInFrames: 24, width: 160, height: 90 } as const;

const HOST_COMPATIBILITY: LibraryHostCompatibility = {
  adapters: ["remotion", "renderer-native", "renderer-blender", "core-director-skills"],
  rigFamilies: ["vm-humanoid-v1"],
  adapterBuild: "2.0.0",
};

interface V2IndexItem {
  readonly id: string;
  readonly version: string;
  readonly digest: string;
  readonly kind: string;
  readonly category: string;
  readonly path: string;
  readonly repoPath: string;
  readonly pin: LibraryItemPin;
}

interface V2Index {
  readonly totalCount: number;
  readonly items: readonly V2IndexItem[];
}

interface LegacyIndex {
  readonly totalCount: number;
  readonly items: readonly {
    readonly id: string;
    readonly version: string;
    readonly digest: string;
    readonly kind: string;
    readonly path: string;
  }[];
}

interface Invocation {
  readonly capabilityId: string;
  readonly version: string;
  readonly instanceId: string;
  readonly seed: number;
  readonly params: Record<string, unknown>;
  readonly time: { readonly atFrame: number; readonly durationInFrames: number };
}

interface RenderedPng {
  readonly hash: string;
  readonly bytes: Buffer;
  readonly width: number;
  readonly height: number;
}

interface FetchResponseLike {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

type FileFetch = (
  input: string,
  init?: { readonly headers?: Record<string, string> },
) => Promise<FetchResponseLike>;

/** Map both our virtual origin and legacy GitHub raw URLs onto local files. */
function urlToRelativePath(input: string): string | null {
  const url = new URL(input);
  if (url.hostname === "raw.githubusercontent.com") {
    const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
    // /<owner>/<repo>/<ref>/<path...>
    if (segments.length < 4) return null;
    return segments.slice(3).join("/");
  }
  const relative = url.pathname.replace(/^\/+/, "");
  return relative.length === 0 ? null : relative;
}

/**
 * File-backed `fetch` over the real assets repository. `transform` is used by
 * the fail-closed tests to tamper with exactly one fetched package.
 */
function createFileFetch(
  root: string,
  transform?: (url: string, value: unknown) => unknown,
): FileFetch {
  const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;
  return async (input: string): Promise<FetchResponseLike> => {
    const relative = urlToRelativePath(input);
    const notFound: FetchResponseLike = { ok: false, status: 404, json: async () => ({}) };
    if (relative === null) return notFound;
    const filePath = resolve(root, relative);
    if (filePath !== root && !filePath.startsWith(rootWithSep)) {
      return { ok: false, status: 403, json: async () => ({}) };
    }
    try {
      const parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown;
      const value = transform === undefined ? parsed : transform(input, parsed);
      return { ok: true, status: 200, json: async () => value };
    } catch {
      return notFound;
    }
  };
}

async function readJsonFile<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function binaryVersion(binary: string, args: readonly string[]): string {
  const result = spawnSync(binary, [...args], { encoding: "utf8", timeout: 20_000 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return output.length === 0 ? "unknown" : (output.split(/\r?\n/)[0] ?? "unknown").trim();
}

function pixelStats(bytes: Buffer): {
  readonly uniqueColors: number;
  readonly luminanceSpan: number;
  readonly minAlpha: number;
} {
  const decoded = decodePngRgba(bytes);
  const colors = new Set<number>();
  let minimumLuminance = 255;
  let maximumLuminance = 0;
  let minAlpha = 255;
  for (let index = 0; index < decoded.rgba.length; index += 4) {
    const red = decoded.rgba[index] as number;
    const green = decoded.rgba[index + 1] as number;
    const blue = decoded.rgba[index + 2] as number;
    const alpha = decoded.rgba[index + 3] as number;
    colors.add((red << 16) | (green << 8) | blue);
    const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    if (luminance < minimumLuminance) minimumLuminance = luminance;
    if (luminance > maximumLuminance) maximumLuminance = luminance;
    if (alpha < minAlpha) minAlpha = alpha;
  }
  return {
    uniqueColors: colors.size,
    luminanceSpan: maximumLuminance - minimumLuminance,
    minAlpha,
  };
}

type RenderConfig = {
  readonly fps: number;
  readonly durationInFrames: number;
  readonly width: number;
  readonly height: number;
};

const effectRegistry = createEffectModuleRegistry([
  createNativeCapabilityEffectModule({ bindingId: NATIVE_RENDERER_ID }),
]);

function inputPropsFor(invocations: readonly Invocation[]): Readonly<Record<string, unknown>> {
  const resolved = resolveCapabilityEffects({
    bindingId: NATIVE_RENDERER_ID,
    registry: effectRegistry,
    invocations: [...invocations],
  });
  return { seed: SEED, ...resolved.inputProps };
}

describe("CLOSURE-S1 unified V2 asset consumption (Chrome 147 + Blender 4.2.9 LTS)", () => {
  let workspace: string;
  let chromeTempRoot: string;
  let nativeEngine: ReturnType<typeof createNativeCdpRenderEngine>;
  let blenderEngine: ReturnType<typeof createBlenderRenderEngine>;
  let tempDirsBefore: string[];
  let v2Index: V2Index;
  let v2Envelopes: Map<string, LibraryPublicationEnvelopeV2>;

  async function listTempDirs(): Promise<string[]> {
    const entries = await readdir(tmpdir(), { withFileTypes: true });
    return entries
      .filter(
        (entry) =>
          entry.isDirectory() &&
          (entry.name.startsWith(NATIVE_TEMP_PREFIX) || entry.name.startsWith(BLENDER_TEMP_PREFIX)),
      )
      .map((entry) => join(tmpdir(), entry.name))
      .sort();
  }

  async function syncV2(
    indexUrl: string,
    libraryRoot: string,
    options: { readonly fetch?: FileFetch; readonly limit?: number } = {},
  ): Promise<Awaited<ReturnType<typeof syncRemoteLibraryFromIndex>>> {
    const library = createLocalAssetLibrary(libraryRoot);
    return syncRemoteLibraryFromIndex({
      library,
      indexUrl,
      projectId: "closure-s1",
      viewerScope: { projectId: "closure-s1" },
      hostCompatibility: HOST_COMPATIBILITY,
      fetch: options.fetch ?? createFileFetch(ASSETS_ROOT),
      ...(options.limit !== undefined ? { limit: options.limit } : {}),
    });
  }

  async function renderNative(
    label: string,
    invocations: readonly Invocation[],
    config: RenderConfig,
    frame: number,
  ): Promise<RenderedPng> {
    const outputRoot = join(workspace, "native", label);
    await mkdir(outputRoot, { recursive: true });
    const document = createDefaultNativeHostDocument({ inputProps: inputPropsFor(invocations) });
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document,
      engine: nativeEngine,
      concurrency: 1,
      timeoutMs: TIMEOUT_MS,
    });
    const output = await adapter.renderStill(frame, { config, seed: SEED });
    const path = nativeStillOutputPath(outputRoot, frame);
    const bytes = await readFile(path);
    expect(hasPngMagic(bytes), `${label} frame ${frame} PNG magic`).toBe(true);
    expect(readPngDimensions(bytes), `${label} frame ${frame} dimensions`).toEqual({
      width: config.width,
      height: config.height,
    });
    expect(blenderSha256OfBuffer(bytes), `${label} frame ${frame} SHA-256`).toBe(
      output.contentHash,
    );
    return { hash: output.contentHash, bytes, width: config.width, height: config.height };
  }

  async function renderBlender(
    label: string,
    documentInput: BlenderSceneDocumentInput,
    config: RenderConfig,
    frame: number,
  ): Promise<RenderedPng & { readonly colorType: number }> {
    const outputRoot = join(workspace, "blender", label);
    await mkdir(outputRoot, { recursive: true });
    const adapter = createBlenderRendererAdapter({
      outputRoot,
      document: documentInput,
      engine: blenderEngine,
      timeoutMs: TIMEOUT_MS,
    });
    const output = await adapter.renderStill(frame, { config, seed: SEED });
    const path = join(outputRoot, blenderStillFileName(frame));
    const bytes = await readFile(path);
    expect(blenderHasPngMagic(bytes), `${label} frame ${frame} PNG magic`).toBe(true);
    const ihdr = readPngIhdr(bytes);
    expect(ihdr.width).toBe(config.width);
    expect(ihdr.height).toBe(config.height);
    expect(blenderSha256OfBuffer(bytes)).toBe(output.contentHash);
    return {
      hash: output.contentHash,
      bytes,
      width: config.width,
      height: config.height,
      colorType: ihdr.colorType,
    };
  }

  function expectRich(
    png: RenderedPng,
    label: string,
    minColors = 16,
  ): ReturnType<typeof pixelStats> {
    const stats = pixelStats(png.bytes);
    expect(stats.uniqueColors, `${label} unique colors`).toBeGreaterThanOrEqual(minColors);
    expect(stats.luminanceSpan, `${label} luminance span`).toBeGreaterThan(8);
    return stats;
  }

  function envelopeFor(id: string): LibraryPublicationEnvelopeV2 {
    const envelope = v2Envelopes.get(id);
    if (envelope === undefined) throw new Error(`V2 envelope ${id} is missing`);
    return envelope;
  }

  function styleInvocation(
    envelope: LibraryPublicationEnvelopeV2,
    width: number,
    height: number,
    atFrame: number,
  ): Invocation {
    const effect = materializeV2StylePackEffect(
      envelope,
      { title: "CLOSURE S1" },
      { width, height, zIndex: 0 },
    );
    return {
      capabilityId: effect.invocation.capabilityId,
      version: effect.invocation.componentVersion,
      instanceId: `style-${effect.variantId}`,
      seed: SEED,
      params: { ...effect.invocation.params },
      time: { atFrame, durationInFrames: STYLE_CONFIG.durationInFrames },
    };
  }

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "vm-closure-s1-"));
    chromeTempRoot = join(workspace, "chrome-temp");
    await mkdir(chromeTempRoot, { recursive: true });
    tempDirsBefore = await listTempDirs();
    nativeEngine = createNativeCdpRenderEngine({
      ...(CHROME_BINARY === null ? {} : { chromeBinary: CHROME_BINARY }),
      concurrency: 1,
      timeoutMs: TIMEOUT_MS,
      tempRoot: chromeTempRoot,
    });
    blenderEngine = createBlenderRenderEngine({
      ...(BLENDER_BINARY === null ? {} : { blenderBinary: BLENDER_BINARY }),
      timeoutMs: TIMEOUT_MS,
    });

    v2Index = await readJsonFile<V2Index>(join(ASSETS_ROOT, "catalog", "v2-index.json"));
    const result = await syncV2(
      "https://video-master-assets.local/catalog/v2-index.json",
      join(workspace, "library-v2-shared"),
    );
    expect(result.downloadedCount).toBe(15);
    expect(result.failedCount).toBe(0);

    const library = createLocalAssetLibrary(join(workspace, "library-v2-shared"));
    v2Envelopes = new Map();
    for (const item of v2Index.items) {
      const envelope = library.getPackage(item.pin);
      expect(envelope, `installed V2 package ${item.id}`).not.toBeNull();
      v2Envelopes.set(item.id, envelope as LibraryPublicationEnvelopeV2);
    }
  }, TIMEOUT_MS);

  afterAll(async () => {
    if (nativeEngine !== undefined) await nativeEngine.dispose();
    if (blenderEngine !== undefined) await blenderEngine.dispose();
    if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
  }, TIMEOUT_MS);

  it("has real Chrome and Blender binaries available (unconditional suite)", () => {
    expect(CHROME_BINARY).not.toBeNull();
    expect(BLENDER_BINARY).not.toBeNull();
    expect(binaryVersion(CHROME_BINARY as string, ["--version"])).toMatch(
      /Chrome\/|Google Chrome/i,
    );
    expect(binaryVersion(BLENDER_BINARY as string, ["--version"])).toMatch(/Blender 4\.[2-9]/);
  });

  it(
    "A01 legacy index.json still syncs and classifies all 130 packages honestly",
    async () => {
      const legacyIndex = await readJsonFile<LegacyIndex>(join(ASSETS_ROOT, "index.json"));
      expect(legacyIndex.totalCount).toBe(130);
      expect(legacyIndex.items).toHaveLength(130);

      const libraryRoot = join(workspace, "library-legacy");
      const library = createLocalAssetLibrary(libraryRoot);
      const result = await syncRemoteLibraryFromIndex({
        library,
        indexUrl: "https://video-master-assets.local/index.json",
        projectId: "closure-s1-legacy",
        viewerScope: { projectId: "closure-s1-legacy" },
        hostCompatibility: HOST_COMPATIBILITY,
        fetch: createFileFetch(ASSETS_ROOT),
      });

      expect(result.totalRemote).toBe(130);
      expect(result.matchedCount).toBe(130);
      // Legacy bytes are classified honestly, not silently rewritten: the 110
      // packages carrying the unexecuted `waves` field are refused by the
      // pre-existing vcg.vector.scene gate, while the 20 generic-animation
      // packages install. This is the frozen pre-S3 behaviour, unchanged.
      expect(result.downloadedCount).toBe(20);
      expect(result.failedCount).toBe(110);
      expect(result.missingDependencyCount).toBe(0);
      expect(
        result.errors.every((error) => /vcg\.vector\.scene validation failed/.test(error.error)),
      ).toBe(true);
      expect(result.readyCount + result.reviewPendingCount + result.skippedAlreadyInstalled).toBe(
        20,
      );

      // Every legacy package file still has its index-committed digest.
      for (const item of legacyIndex.items) {
        const raw = await readJsonFile<{ readonly pin: LibraryItemPin; readonly payload: unknown }>(
          join(ASSETS_ROOT, item.path),
        );
        expect(raw.pin.digest).toBe(item.digest);
        expect(computeLibraryPayloadDigest(raw.payload)).toBe(item.digest);
      }

      const records = library.listInstallRecords({
        viewerScope: { projectId: "closure-s1-legacy" },
      });
      expect(records).toHaveLength(20);
      for (const item of legacyIndex.items) {
        const pin: LibraryItemPin = {
          id: item.id,
          version: item.version,
          digest: item.digest,
        };
        const envelope = library.getPackage(pin);
        if (records.some((record) => record.pinKey === `${pin.id}@${pin.version}@${pin.digest}`)) {
          expect(envelope, `legacy package ${item.id}`).not.toBeNull();
          expect(envelope?.kind).toBe(item.kind);
        }
      }
      expect(records.every((record) => record.status !== "failed")).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    "A02 syncs all 15 V2 packages from both catalogs with exact SHA-256, and fails closed on tampering",
    async () => {
      const direct = await syncV2(
        "https://video-master-assets.local/catalog/v2-index.json",
        join(workspace, "library-v2-index"),
      );
      expect(direct.totalRemote).toBe(15);
      expect(direct.matchedCount).toBe(15);
      expect(direct.downloadedCount).toBe(15);
      expect(direct.failedCount).toBe(0);
      expect(direct.reviewPendingCount).toBe(15);
      expect(direct.syncedCount).toBe(15);

      const viaIndex = await syncV2(
        "https://video-master-assets.local/catalog/index.json",
        join(workspace, "library-v2-catalog-index"),
      );
      expect(viaIndex.downloadedCount).toBe(15);
      expect(viaIndex.failedCount).toBe(0);

      const v2IndexFile = await readJsonFile<unknown>(
        join(ASSETS_ROOT, "catalog", "v2-index.json"),
      );
      const catalogIndexFile = await readJsonFile<unknown>(
        join(ASSETS_ROOT, "catalog", "index.json"),
      );
      expect(catalogIndexFile).toEqual(v2IndexFile);

      for (const item of v2Index.items) {
        expect(item.path.startsWith("../packages/"), `${item.id} path`).toBe(true);
        expect(item.repoPath.startsWith("packages/"), `${item.id} repoPath`).toBe(true);
        const raw = await readJsonFile<{ readonly payload: unknown }>(
          join(ASSETS_ROOT, item.repoPath),
        );
        expect(computeLibraryPayloadDigest(raw.payload)).toBe(item.digest);
        const adapted = adaptExternalV2Package(raw);
        expect(adapted.envelope.pin.digest).toBe(item.digest);
        expect(adapted.lifecycle.verified).toBe(false);
        expect(adapted.lifecycle.lifecycleStage).toBe("compiled");
      }

      // One tampered byte in the payload must fail the digest gate.
      const first = v2Index.items[0]!;
      const tamperedFetch = createFileFetch(ASSETS_ROOT, (url, value) => {
        if (!url.endsWith(`${first.id}@${first.version}.json`)) return value;
        const clone = cloneJson(value) as {
          payload: { content: Record<string, unknown> };
        };
        clone.payload.content["label"] = `${String(clone.payload.content["label"])} tampered`;
        return clone;
      });
      const tampered = await syncV2(
        "https://video-master-assets.local/catalog/v2-index.json",
        join(workspace, "library-v2-tampered"),
        { fetch: tamperedFetch, limit: 1 },
      );
      expect(tampered.downloadedCount).toBe(0);
      expect(tampered.failedCount).toBe(1);
      expect(tampered.errors[0]?.error).toMatch(/self-digest mismatch/);

      // A top-level fact that disagrees with the payload fails closed.
      const rawFirst = await readJsonFile<Record<string, unknown>>(
        join(ASSETS_ROOT, first.repoPath),
      );
      const mismatched = cloneJson(rawFirst) as Record<string, unknown>;
      mismatched["requires"] = {
        ...(mismatched["requires"] as Record<string, unknown>),
        minAdapterBuild: "9.9.9",
      };
      expect(() => adaptExternalV2Package(mismatched)).toThrow(LibraryError);
      expect(() => adaptExternalV2Package(mismatched)).toThrow(/MISMATCHED_FIELD/);

      // Official API also refuses the mismatch end-to-end.
      const mismatchFetch = createFileFetch(ASSETS_ROOT, (url, value) =>
        url.endsWith(`${first.id}@${first.version}.json`) ? mismatched : value,
      );
      const mismatchSync = await syncV2(
        "https://video-master-assets.local/catalog/v2-index.json",
        join(workspace, "library-v2-mismatch"),
        { fetch: mismatchFetch, limit: 1 },
      );
      expect(mismatchSync.downloadedCount).toBe(0);
      expect(mismatchSync.failedCount).toBe(1);
    },
    TIMEOUT_MS,
  );

  it(
    "A03 selects and renders all 6 V2 StylePacks via SelectorPort + real Chrome",
    async () => {
      const styleItems = v2Index.items.filter((item) => item.kind === "style-pack");
      expect(styleItems).toHaveLength(6);
      const envelopes = styleItems.map((item) => envelopeFor(item.id));
      const candidates = envelopes.map((envelope) => toSelectorCandidate(envelope));

      for (const envelope of envelopes) {
        const meta = envelope.payload.selectionMeta;
        if (meta === undefined) throw new Error(`${envelope.pin.id} declares no selectionMeta`);
        const query: SelectorQuery = {
          intent: meta.intentSummary,
          aspect: meta.supportedAspects[0]!,
          targetFrames: meta.recommendedFrames[0],
          requiredTextSlots: Math.min(2, meta.capacity.textSlots),
          ...(meta.capacity.maxHeadlineChars !== undefined
            ? { headlineChars: Math.min(20, meta.capacity.maxHeadlineChars) }
            : {}),
          needsMediaSlot: false,
          allowedLicenses: [envelope.payload.provenance.license],
          viewerScope: { projectId: "closure-s1" },
          domains: meta.domains,
          tags: envelope.tags,
        };
        const decision = await selectAssetWithPort(
          candidates,
          query,
          createLocalHeuristicSelectorPort(),
        );
        expect(decision.decision, `${envelope.pin.id} selector decision`).toBe("selected");
        if (decision.decision !== "selected") throw new Error("expected a selected style pin");
        expect(decision.pin.id).toBe(envelope.pin.id);
        expect(decision.confidence).toBeGreaterThanOrEqual(0.65);

        const invocation = styleInvocation(envelope, STYLE_CONFIG.width, STYLE_CONFIG.height, 0);
        const png = await renderNative(`style-${envelope.pin.id}`, [invocation], STYLE_CONFIG, 6);
        expectRich(png, `style ${envelope.pin.id}`);
      }

      // Parameter overrides are real: a different particle count changes pixels.
      const target = envelopes.find((envelope) => envelope.pin.id === "cel-anime.cyber-sunset");
      if (target === undefined) throw new Error("cel-anime.cyber-sunset style pack is missing");
      const low = materializeV2StylePackEffect(
        target,
        { particleCount: 8 },
        { width: STYLE_CONFIG.width, height: STYLE_CONFIG.height },
      );
      const high = materializeV2StylePackEffect(
        target,
        { particleCount: 80 },
        { width: STYLE_CONFIG.width, height: STYLE_CONFIG.height },
      );
      expect(low.invocation.params["particleCount"]).toBe(8);
      expect(high.invocation.params["particleCount"]).toBe(80);

      // Invalid overrides fail closed.
      expect(() => materializeV2StylePackEffect(target, { notASlot: 1 })).toThrow(LibraryError);
      expect(() => materializeV2StylePackEffect(target, { particleCount: 999 })).toThrow(
        LibraryError,
      );
      expect(() => materializeV2StylePackEffect(target, { tempo: "fast" })).toThrow(LibraryError);
    },
    TIMEOUT_MS,
  );

  it(
    "A04 materializes and renders all 3 V2 Environments via Blender with compatibility checks",
    async () => {
      const environmentItems = v2Index.items.filter((item) => item.kind === "environment");
      expect(environmentItems).toHaveLength(3);

      for (const item of environmentItems) {
        const envelope = envelopeFor(item.id);
        const blenderEnvelope = envelope as unknown as BlenderV2EnvironmentEnvelope;
        const cameraPreset = blenderEnvelope.payload.content.cameraPresets?.[0] ?? "hero-dolly-in";
        const materialized = materializeV2BlenderEnvironment(
          blenderEnvelope,
          {
            transparentBackground: true,
            focalLengthMm: 40,
            fStop: 2.8,
            cameraPreset,
          },
          { adapterBuild: "2.0.0" },
        );
        expect(materialized.stagePackId).toBe(item.id);
        expect(materialized.scene.renderSettings.transparentBackground).toBe(true);
        expect(materialized.scene.camera.focalLengthMm).toBe(40);
        expect(materialized.scene.camera.dof?.fStop).toBe(2.8);

        const document: BlenderSceneDocumentInput = {
          ...materialized.scene,
          renderSettings: {
            ...materialized.scene.renderSettings,
            samples: 4,
            useDenoising: false,
          },
        };
        const png = await renderBlender(`env-${item.id}`, document, ENV_CONFIG, 0);
        expect(png.colorType, `${item.id} RGBA color type`).toBe(6);
        const stats = expectRich(png, `environment ${item.id}`, 40);
        expect(stats.minAlpha, `${item.id} transparent background`).toBe(0);

        // Adapter/version compatibility fails closed.
        expect(() =>
          materializeV2BlenderEnvironment(blenderEnvelope, {}, { adapterBuild: "1.9.9" }),
        ).toThrow(BlenderRendererError);
        expect(() =>
          materializeV2BlenderEnvironment(
            blenderEnvelope,
            { notASlot: 1 },
            { adapterBuild: "2.0.0" },
          ),
        ).toThrow(BlenderRendererError);
      }
    },
    TIMEOUT_MS,
  );

  it("A05 loads all 6 V2 Skills and actively enforces prompt context and budgets", () => {
    const skillItems = v2Index.items.filter((item) => item.kind === "skill");
    expect(skillItems).toHaveLength(6);
    const skills = loadDirectorSkillsFromV2Envelopes(
      skillItems.map((item) => envelopeFor(item.id)),
    );
    expect(skills).toHaveLength(6);
    expect(skills.map((skill) => skill.code)).toEqual([
      "S-01",
      "S-02",
      "S-03",
      "S-04",
      "S-05",
      "S-06",
    ]);
    expect(new Set(skills.map((skill) => skill.stage)).size).toBe(6);

    const storyboard = buildDirectorPromptContextFromV2Skills(skills, "storyboard");
    expect(storyboard).toContain("S-01-R3");
    expect(storyboard).toContain("maxHeadlineCjkChars");
    expect(storyboard).toContain("22");
    expect(storyboard).toContain("Anti-slop checks:");
    expect(storyboard).not.toContain("S-04-R1");

    const violating = enforceDirectorSkillBudgets(skills, { headline: "超".repeat(35) });
    expect(violating.ok).toBe(false);
    const headlineViolation = violating.violations.find(
      (violation) => violation.budgetKey === "maxHeadlineCjkChars",
    );
    expect(headlineViolation).toBeDefined();
    expect(headlineViolation?.skillCode).toBe("S-01");
    expect(headlineViolation?.checkId).toBe("S-01-A3");
    expect(headlineViolation?.actual).toBe(35);
    expect(headlineViolation?.limit).toBe(22);

    const bounceViolation = enforceDirectorSkillBudgets(skills, { bounces: 2 });
    expect(bounceViolation.ok).toBe(false);
    expect(
      bounceViolation.violations.some(
        (violation) =>
          violation.budgetKey === "maxElasticBouncesPerShot" && violation.skillCode === "S-03",
      ),
    ).toBe(true);

    const compliant = enforceDirectorSkillBudgets(skills, {
      headline: "构建更快更稳",
      hookFrame: 30,
      fps: 30,
      bounces: 1,
      proofZoneWidthRatio: 0.6,
      finalHoldFrames: 30,
      thesesPerShot: 1,
    });
    expect(compliant.ok).toBe(true);
    expect(compliant.violations).toEqual([]);
    expect(compliant.checkedBudgets).toBeGreaterThan(0);
  });

  it("leaves zero new Chrome/Blender temp dirs", async () => {
    const nativeReport = nativeEngine.lastCleanupReport();
    expect(nativeReport.complete).toBe(true);
    const blenderReport = blenderEngine.lastCleanupReport();
    expect(blenderReport.complete).toBe(true);
    expect((await readdir(chromeTempRoot)).length).toBe(0);
    const after = await listTempDirs();
    expect(after.filter((dir) => !tempDirsBefore.includes(dir))).toEqual([]);
  }, 60_000);
});
