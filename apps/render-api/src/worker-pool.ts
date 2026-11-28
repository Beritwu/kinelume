// M2-01 Headless Render API — concurrent worker pool.
//
// The pool owns N claim loops. Each loop atomically claims the next queued job
// from the persistent store, checks disk headroom, executes the job through
// {@link ExecuteJob} and archives the result. The default executor renders real
// PNG frames with `@motion/renderer-native` inside `withTempRenderDir`, so the
// job's staging directory (and the throwaway Chrome profile underneath it) is
// removed in a `finally` on success, failure and cancellation.
//
// Tests inject `executeJob` to keep their scenarios fast and deterministic;
// production code uses the native executor unless explicitly overridden.

import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { DEFAULT_PREVIEW_MODE, referenceEligibleFor } from "@motion/core/renderer-adapter";
import {
  BLENDER_RENDERER_ID,
  BLENDER_RENDERER_VERSION,
  BLENDER_STAGE_PACK_VERSION,
  blenderFrameFileName,
  blenderRangeDirectoryName,
  createBlenderRendererAdapter,
  getBlenderStagePack,
  getBlenderStagePackForStage,
  materializeBlenderStageRequest,
  normalizeBlenderSceneDocument,
  readPngIhdr as readBlenderPngIhdr,
  resolveBlenderBinary,
  withTempRenderDir as withBlenderRenderTempDir,
  type BlenderSceneDocument,
} from "@motion/renderer-blender";
import { NATIVE_RENDERER_ID, NATIVE_RENDERER_VERSION } from "@motion/renderer-native/contracts";
import { sha256OfBuffer } from "@motion/renderer-native/hash";
import { createDefaultNativeHostDocument } from "@motion/renderer-native/host-document";
import {
  createNativeRendererAdapter,
  nativeRangeDirectoryName,
} from "@motion/renderer-native/native-adapter";
import {
  createNativeCdpRenderEngine,
  nativeFrameFileName,
} from "@motion/renderer-native/native-engine";
import { checkDiskHeadroom, withTempRenderDir } from "@motion/renderer-native/temp-cleanup";

import {
  RenderApiError,
  isRenderApiError,
  type NormalizedRenderAudioConfig,
  type RenderArtifactInput,
  type RenderJobRecord,
  type RenderJobSpec,
  type RendererReceiptInfo,
  type WorkerPoolStats,
} from "./contracts.js";
import { DEFAULT_MIN_FREE_BYTES } from "./health.js";
import { hasPngMagic, readPngDimensions } from "./png.js";
import type { ClaimedRenderJob, RenderQueueStore } from "./queue-store.js";
import { assertAudioInputFiles, encodeAndVerifyMp4, type Mp4Verification } from "./video-export.js";
import { webhookEventFor, type WebhookNotifier } from "./webhook.js";

/** Context handed to a job executor. */
export interface JobExecutionContext {
  readonly job: RenderJobRecord;
  readonly attemptId: string;
  readonly workerLeaseId: string;
  /** Record render progress; a fenced (cancelled) job throws `STALE_LEASE`. */
  readonly reportProgress: (framesCompleted: number) => void;
}

/** Artifacts + renderer receipt returned by an executor. */
export interface JobExecutionOutput {
  readonly artifacts: readonly RenderArtifactInput[];
  readonly renderer?: RendererReceiptInfo;
  /** Extra manifest fields merged over the archived receipt. */
  readonly manifest?: Readonly<Record<string, unknown>>;
}

/** A pluggable job executor (the default one renders with native Chrome). */
export type ExecuteJob = (context: JobExecutionContext) => Promise<JobExecutionOutput>;

/** Options for {@link createNativeJobExecutor}. */
export interface NativeJobExecutorOptions {
  /** Explicit Chrome binary; otherwise resolved from the environment. */
  readonly chromeBinary?: string;
  /** Per-render wall-clock budget; the renderer default (600 s) applies if absent. */
  readonly timeoutMs?: number;
  /** Capture-tab concurrency inside one render; defaults to the renderer's 2. */
  readonly tabConcurrency?: number;
  /** Parent directory for the per-job temp staging dir; defaults to `os.tmpdir()`. */
  readonly tempBaseDir?: string;
  /** Explicit `ffmpeg` binary for MP4 export (otherwise resolved). */
  readonly ffmpegBinary?: string;
  /** Explicit `ffprobe` binary for MP4 verification (otherwise resolved). */
  readonly ffprobeBinary?: string;
}

/** Prefix of every per-job staging directory this app creates. */
export const RENDER_API_TEMP_PREFIX = "render-api-render-";

/** The renderer identity recorded in every native job's manifest. */
export function nativeRendererReceipt(): RendererReceiptInfo {
  const previewMode = DEFAULT_PREVIEW_MODE;
  return {
    rendererId: NATIVE_RENDERER_ID,
    rendererVersion: NATIVE_RENDERER_VERSION,
    previewMode,
    referenceEligible: referenceEligibleFor(previewMode),
  };
}

/** One verified frame recorded in the job manifest. */
interface ManifestFrameEntry {
  readonly frame: number;
  readonly name: string;
  readonly contentHash: string;
  readonly sizeBytes: number;
}

/** A Blender stage-pack pin recorded in the manifest. */
interface ManifestPackPin {
  readonly kind: "blender-stage-pack";
  readonly id: string;
  readonly version: string;
}

const blenderVersionCache = new Map<string, string>();

/** Read the real Blender binary version once (e.g. `4.2.9`), cached per binary. */
async function blenderBinaryVersion(binary: string | null): Promise<string> {
  if (binary === null) return "unknown";
  const cached = blenderVersionCache.get(binary);
  if (cached !== undefined) return cached;
  const version = await new Promise<string>((resolve) => {
    execFile(
      binary,
      ["--version"],
      { timeout: 20_000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          resolve("unknown");
          return;
        }
        const match = /Blender\s+(\d+\.\d+\.\d+)/i.exec(`${stdout}${stderr}`);
        resolve(match?.[1] ?? "unknown");
      },
    );
  });
  blenderVersionCache.set(binary, version);
  return version;
}

/** The stage-pack pin a Blender job rendered, or null for a raw stage. */
function blenderPackPin(spec: RenderJobSpec): ManifestPackPin | null {
  const config = spec.blender;
  if (config === null) return null;
  const pack =
    config.packId !== null
      ? getBlenderStagePack(config.packId)
      : config.stage !== null
        ? getBlenderStagePackForStage(config.stage)
        : null;
  if (pack === null) return null;
  return { kind: "blender-stage-pack", id: pack.id, version: BLENDER_STAGE_PACK_VERSION };
}

/** The audio summary recorded in the manifest. */
function audioManifestSummary(audio: NormalizedRenderAudioConfig | null): unknown {
  if (audio === null) return null;
  return {
    narrationPath: audio.narrationPath,
    bgmPath: audio.bgmPath,
    hasNarration: audio.narrationPath !== null,
    hasBgm: audio.bgmPath !== null,
    speechWindows: audio.speechWindows,
    duckDb: audio.duckDb,
    releaseFrames: audio.releaseFrames,
    subtitleText: audio.subtitleText,
  };
}

/** Build the complete manifest fields archived beside the job's artifacts. */
function buildManifestExtras(input: {
  readonly spec: RenderJobSpec;
  readonly renderer: RendererReceiptInfo;
  readonly frames: readonly ManifestFrameEntry[];
  readonly mp4: Mp4Verification | null;
  readonly blenderVersion: string | null;
  readonly packPin: ManifestPackPin | null;
}): Readonly<Record<string, unknown>> {
  const { spec, renderer, frames, mp4, blenderVersion, packPin } = input;
  return {
    schema: "render-api.manifest.v2",
    projectId: spec.projectId,
    shotId: spec.shotId,
    assetPins: spec.assetPins,
    rendererId: renderer.rendererId,
    rendererVersion: renderer.rendererVersion,
    blenderVersion,
    packPin,
    output: {
      mode: spec.outputMode,
      width: spec.width,
      height: spec.height,
      fps: spec.fps,
      frameCount: spec.frameCount,
      startFrame: spec.startFrame,
      endFrame: spec.endFrame,
    },
    frames,
    finalVideoSha256: mp4 === null ? null : mp4.sha256,
    finalVideoBytes: mp4 === null ? null : mp4.bytes,
    ffprobe: mp4 === null ? null : mp4.ffprobe,
    decodeVerified: mp4 === null ? false : mp4.decodeVerified,
    audio: audioManifestSummary(spec.audio),
    executionStatus: "succeeded",
  };
}

/**
 * Encode and verify the final MP4 for a job, returning the verified artifact
 * bytes plus the ffprobe summary. Only called when `outputMode === "mp4"`.
 */
async function encodeMp4Artifact(input: {
  readonly spec: RenderJobSpec;
  readonly tempDir: string;
  readonly frameDir: string;
  readonly framePattern: string;
  readonly ffmpegBinary: string | undefined;
  readonly ffprobeBinary: string | undefined;
}): Promise<{ readonly verification: Mp4Verification; readonly bytes: Uint8Array }> {
  const { spec, tempDir, frameDir, framePattern, ffmpegBinary, ffprobeBinary } = input;
  if (spec.audio !== null) assertAudioInputFiles(spec.audio);
  const verification = await encodeAndVerifyMp4({
    frameDir,
    fps: spec.fps,
    width: spec.width,
    height: spec.height,
    expectedFrameCount: spec.frameCount,
    tempDir,
    startNumber: spec.startFrame,
    framePattern,
    ...(spec.audio === null ? {} : { audio: spec.audio }),
    ...(ffmpegBinary === undefined ? {} : { ffmpegBinary }),
    ...(ffprobeBinary === undefined ? {} : { ffprobeBinary }),
  });
  const bytes = new Uint8Array(await readFile(verification.mp4Path));
  return { verification, bytes };
}

/**
 * Build the production native executor.
 *
 * Renders the job's explicit `[startFrame, endFrame)` range with the native
 * Chrome CDP adapter (real scene input props, or the built-in smoke fixture for
 * a `testFixture: true` job), verifies every PNG, and — when `outputMode` is
 * `"mp4"` — encodes and verifies the final MP4 before returning either artifact
 * for atomic CAS archival.
 */
export function createNativeJobExecutor(options: NativeJobExecutorOptions = {}): ExecuteJob {
  return async (context: JobExecutionContext): Promise<JobExecutionOutput> => {
    const spec = context.job.spec;
    const tempOptions = options.tempBaseDir === undefined ? {} : { baseDir: options.tempBaseDir };
    return withTempRenderDir(
      RENDER_API_TEMP_PREFIX,
      async (dir) => {
        const engine = createNativeCdpRenderEngine({
          ...(options.chromeBinary === undefined ? {} : { chromeBinary: options.chromeBinary }),
          ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
          ...(options.tabConcurrency === undefined ? {} : { concurrency: options.tabConcurrency }),
          // The throwaway Chrome profile lives inside this job's staging dir, so
          // the single `withTempRenderDir` cleanup removes everything.
          tempRoot: dir,
        });
        try {
          // Real scene content is required by the contract gate; `testFixture`
          // jobs deliberately fall back to the shipped smoke fixture.
          const document =
            spec.inputProps === null
              ? createDefaultNativeHostDocument()
              : createDefaultNativeHostDocument({ inputProps: spec.inputProps });
          const adapter = createNativeRendererAdapter({
            outputRoot: dir,
            document,
            engine,
            ...(options.tabConcurrency === undefined
              ? {}
              : { concurrency: options.tabConcurrency }),
            ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
          });
          const output = await adapter.renderRange(spec.startFrame, spec.endFrame, {
            config: {
              fps: spec.fps,
              durationInFrames: spec.durationInFrames,
              width: spec.width,
              height: spec.height,
            },
            seed: spec.seed,
          });
          const framesDir = join(dir, nativeRangeDirectoryName(spec.startFrame, spec.endFrame));
          const artifacts: RenderArtifactInput[] = [];
          const frameEntries: ManifestFrameEntry[] = [];
          for (let offset = 0; offset < spec.frameCount; offset += 1) {
            const frame = spec.startFrame + offset;
            const name = nativeFrameFileName(frame);
            const bytes = new Uint8Array(await readFile(join(framesDir, name)));
            const entry = output.frames[offset];
            if (entry === undefined) {
              throw new RenderApiError(
                "INTERNAL",
                500,
                `the native renderer produced no frame ${frame}.`,
              );
            }
            if (sha256OfBuffer(bytes) !== entry.contentHash) {
              throw new RenderApiError(
                "INTERNAL",
                500,
                `frame ${frame} bytes do not match the renderer's reported content hash.`,
              );
            }
            if (!hasPngMagic(bytes)) {
              throw new RenderApiError("INTERNAL", 500, `frame ${frame} is not a valid PNG.`);
            }
            const dimensions = readPngDimensions(bytes);
            if (dimensions.width !== spec.width || dimensions.height !== spec.height) {
              throw new RenderApiError(
                "INTERNAL",
                500,
                `frame ${frame} is ${dimensions.width}x${dimensions.height}, expected ` +
                  `${spec.width}x${spec.height}.`,
              );
            }
            artifacts.push({
              name,
              bytes,
              role: "frame",
              frame,
              width: dimensions.width,
              height: dimensions.height,
            });
            frameEntries.push({
              frame,
              name,
              contentHash: entry.contentHash,
              sizeBytes: bytes.byteLength,
            });
            context.reportProgress(offset + 1);
          }

          let mp4: Mp4Verification | null = null;
          if (spec.outputMode === "mp4") {
            const encoded = await encodeMp4Artifact({
              spec,
              tempDir: dir,
              frameDir: framesDir,
              framePattern: "frame-%06d.png",
              ffmpegBinary: options.ffmpegBinary,
              ffprobeBinary: options.ffprobeBinary,
            });
            mp4 = encoded.verification;
            artifacts.push({
              name: "output.mp4",
              bytes: encoded.bytes,
              role: "video",
              width: spec.width,
              height: spec.height,
            });
          }

          const receipt = nativeRendererReceipt();
          return {
            artifacts,
            renderer: receipt,
            manifest: buildManifestExtras({
              spec,
              renderer: receipt,
              frames: frameEntries,
              mp4,
              blenderVersion: null,
              packPin: null,
            }),
          };
        } finally {
          await engine.dispose();
        }
      },
      tempOptions,
    );
  };
}

/** Options for {@link createBlenderJobExecutor}. */
export interface BlenderJobExecutorOptions {
  /** Explicit Blender binary; otherwise resolved from the environment/defaults. */
  readonly blenderBinary?: string;
  /** Per-render wall-clock budget; the renderer default (600 s) applies if absent. */
  readonly timeoutMs?: number;
  /** Cycles thread count; the engine default applies if absent. */
  readonly threads?: number;
  /** Parent directory for the per-job temp staging dir; defaults to `os.tmpdir()`. */
  readonly tempBaseDir?: string;
  /** Explicit `ffmpeg` binary for MP4 export (otherwise resolved). */
  readonly ffmpegBinary?: string;
  /** Explicit `ffprobe` binary for MP4 verification (otherwise resolved). */
  readonly ffprobeBinary?: string;
}

/** The renderer identity recorded in every Blender job's manifest. */
export function blenderRendererReceipt(): RendererReceiptInfo {
  const previewMode = DEFAULT_PREVIEW_MODE;
  return {
    rendererId: BLENDER_RENDERER_ID,
    rendererVersion: BLENDER_RENDERER_VERSION,
    previewMode,
    referenceEligible: referenceEligibleFor(previewMode),
  };
}

/** Artifact name published by the Blender executor (matches the native shape). */
function blenderArtifactName(frame: number): string {
  return `frame-${String(frame).padStart(6, "0")}.png`;
}

/**
 * Materialize a job's `blender` payload into a validated scene document.
 *
 * `packId` wins when both a pack and a stage are present (the contract layer
 * has already proven they agree). Raw `camera`/`renderSettings` overrides are
 * layered on top of the pack defaults and re-validated by the normalizer.
 */
function buildBlenderSceneDocument(spec: RenderJobSpec): BlenderSceneDocument {
  const config = spec.blender;
  if (config === null) {
    throw new RenderApiError(
      "BAD_REQUEST",
      400,
      "a blender-backed job is missing its blender configuration.",
    );
  }
  const pack =
    config.packId !== null
      ? getBlenderStagePack(config.packId)
      : config.stage !== null
        ? getBlenderStagePackForStage(config.stage)
        : null;
  if (pack === null) {
    throw new RenderApiError(
      "BAD_REQUEST",
      400,
      "a blender-backed job must select a known stage pack or stage preset.",
    );
  }

  const base = materializeBlenderStageRequest(pack.id, config.slots ?? {});
  const camera = config.camera === null ? base.camera : { ...base.camera, ...config.camera };
  const renderSettings =
    config.renderSettings === null
      ? base.renderSettings
      : { ...base.renderSettings, ...config.renderSettings };

  return normalizeBlenderSceneDocument({
    kind: base.kind,
    stage: base.stage,
    slots: base.slots,
    camera,
    renderSettings,
  });
}

/**
 * Build the production Blender executor: materialize the requested stage pack,
 * render the explicit `[startFrame, endFrame)` range with Cycles inside a
 * throwaway staging dir, verify every PNG (magic, IHDR dimensions and RGBA when
 * transparency is requested), and — when `outputMode` is `"mp4"` — encode and
 * verify the final MP4 before returning artifacts for atomic CAS archival.
 */
export function createBlenderJobExecutor(options: BlenderJobExecutorOptions = {}): ExecuteJob {
  return async (context: JobExecutionContext): Promise<JobExecutionOutput> => {
    const spec = context.job.spec;
    const document = buildBlenderSceneDocument(spec);
    const tempOptions = options.tempBaseDir === undefined ? {} : { baseDir: options.tempBaseDir };
    const blenderBinary = options.blenderBinary ?? resolveBlenderBinary();
    const version = await blenderBinaryVersion(blenderBinary);
    return withBlenderRenderTempDir(
      RENDER_API_TEMP_PREFIX,
      async (dir) => {
        const adapter = createBlenderRendererAdapter({
          outputRoot: dir,
          document,
          ...(options.blenderBinary === undefined ? {} : { blenderBinary: options.blenderBinary }),
          ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
          ...(options.threads === undefined ? {} : { threads: options.threads }),
          // The throwaway Blender job directory lives inside this job's staging
          // dir, so the single `withTempRenderDir` cleanup removes everything.
          tempRoot: dir,
        });
        const output = await adapter.renderRange(spec.startFrame, spec.endFrame, {
          config: {
            fps: spec.fps,
            durationInFrames: spec.durationInFrames,
            width: spec.width,
            height: spec.height,
          },
          seed: spec.seed,
        });
        const framesDir = join(dir, blenderRangeDirectoryName(spec.startFrame, spec.endFrame));
        const artifacts: RenderArtifactInput[] = [];
        const frameEntries: ManifestFrameEntry[] = [];
        for (let offset = 0; offset < spec.frameCount; offset += 1) {
          const frame = spec.startFrame + offset;
          const bytes = new Uint8Array(
            await readFile(join(framesDir, blenderFrameFileName(frame))),
          );
          const entry = output.frames[offset];
          if (entry === undefined) {
            throw new RenderApiError(
              "INTERNAL",
              500,
              `the Blender renderer produced no frame ${frame}.`,
            );
          }
          if (sha256OfBuffer(bytes) !== entry.contentHash) {
            throw new RenderApiError(
              "INTERNAL",
              500,
              `frame ${frame} bytes do not match the renderer's reported content hash.`,
            );
          }
          if (!hasPngMagic(bytes)) {
            throw new RenderApiError("INTERNAL", 500, `frame ${frame} is not a valid PNG.`);
          }
          const header = readBlenderPngIhdr(bytes);
          if (header.width !== spec.width || header.height !== spec.height) {
            throw new RenderApiError(
              "INTERNAL",
              500,
              `frame ${frame} is ${header.width}x${header.height}, expected ` +
                `${spec.width}x${spec.height}.`,
            );
          }
          if (document.renderSettings.transparentBackground && header.colorType !== 6) {
            throw new RenderApiError(
              "INTERNAL",
              500,
              `frame ${frame} has PNG color type ${header.colorType}, expected 6 (RGBA) ` +
                "because transparentBackground was requested.",
            );
          }
          const name = blenderArtifactName(frame);
          artifacts.push({
            name,
            bytes,
            role: "frame",
            frame,
            width: header.width,
            height: header.height,
          });
          frameEntries.push({
            frame,
            name,
            contentHash: entry.contentHash,
            sizeBytes: bytes.byteLength,
          });
          context.reportProgress(offset + 1);
        }

        let mp4: Mp4Verification | null = null;
        if (spec.outputMode === "mp4") {
          const encoded = await encodeMp4Artifact({
            spec,
            tempDir: dir,
            frameDir: framesDir,
            // Blender writes `frame-<n>.png` (unpadded).
            framePattern: "frame-%d.png",
            ffmpegBinary: options.ffmpegBinary,
            ffprobeBinary: options.ffprobeBinary,
          });
          mp4 = encoded.verification;
          artifacts.push({
            name: "output.mp4",
            bytes: encoded.bytes,
            role: "video",
            width: spec.width,
            height: spec.height,
          });
        }

        const receipt = blenderRendererReceipt();
        return {
          artifacts,
          renderer: receipt,
          manifest: buildManifestExtras({
            spec,
            renderer: receipt,
            frames: frameEntries,
            mp4,
            blenderVersion: version,
            packPin: blenderPackPin(spec),
          }),
        };
      },
      tempOptions,
    );
  };
}

/** Options for {@link createRenderWorkerPool}. */
export interface RenderWorkerPoolOptions {
  readonly store: RenderQueueStore;
  /** Concurrent claim loops; defaults to 2. */
  readonly concurrency?: number;
  /** Idle poll interval; defaults to 250 ms. */
  readonly pollIntervalMs?: number;
  /** Filesystem checked for headroom before each job; defaults to the data dir. */
  readonly diskDir?: string;
  /** Minimum free bytes required to start a job; defaults to 64 MiB. */
  readonly minFreeBytes?: number;
  /** Test seam replacing the native executor. */
  readonly executeJob?: ExecuteJob;
  /** Options for the default native executor. */
  readonly native?: NativeJobExecutorOptions;
  /** Options for the default Blender executor. */
  readonly blender?: BlenderJobExecutorOptions;
  /** Terminal-state webhook delivery (fire-and-forget). */
  readonly webhookNotifier?: WebhookNotifier;
  /** Loop-level error sink; defaults to swallowing after a job failure is recorded. */
  readonly onError?: (error: unknown) => void;
}

/** A running worker pool. */
export interface RenderWorkerPool {
  /** Number of concurrent claim loops. */
  readonly concurrency: number;
  /** Start claiming jobs (idempotent). */
  start(): void;
  /** Stop claiming and wait for in-flight jobs to settle. */
  stop(): Promise<void>;
  /** Live counters for `GET /v1/health`. */
  stats(): WorkerPoolStats;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function errorCodeOf(error: unknown): string {
  if (error instanceof RenderApiError) return error.code;
  if (error !== null && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return "RENDER_FAILED";
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Build the concurrent worker pool. It does not claim anything until
 * {@link RenderWorkerPool.start} is called.
 */
export function createRenderWorkerPool(options: RenderWorkerPoolOptions): RenderWorkerPool {
  const store = options.store;
  const concurrency = Math.max(1, Math.floor(options.concurrency ?? 2));
  const pollIntervalMs = Math.max(1, options.pollIntervalMs ?? 250);
  const diskDir = options.diskDir ?? store.dataDir;
  const minFreeBytes = options.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
  const executeJob =
    options.executeJob ??
    (() => {
      const nativeExecutor = createNativeJobExecutor(options.native ?? {});
      const blenderExecutor = createBlenderJobExecutor(options.blender ?? {});
      return (context: JobExecutionContext): Promise<JobExecutionOutput> =>
        context.job.spec.backend === "blender" ? blenderExecutor(context) : nativeExecutor(context);
    })();
  const notifyWebhook = (job: RenderJobRecord): void => {
    if (options.webhookNotifier === undefined) return;
    const event = webhookEventFor(job.status);
    if (event !== null) options.webhookNotifier.notify(event, job);
  };

  let running = false;
  let busy = 0;
  let loops: Promise<void>[] = [];

  async function recordFailure(
    claimed: ClaimedRenderJob,
    code: string,
    message: string,
  ): Promise<void> {
    try {
      notifyWebhook(store.failJob(claimed.job.jobId, claimed.workerLeaseId, { code, message }));
    } catch (error) {
      if (!isRenderApiError(error, "STALE_LEASE")) throw error;
    }
  }

  async function runClaimed(claimed: ClaimedRenderJob): Promise<void> {
    const headroom = await checkDiskHeadroom(diskDir, minFreeBytes);
    if (!headroom) {
      await recordFailure(
        claimed,
        "DISK_HEADROOM",
        `refusing to render: ${diskDir} has less than ${minFreeBytes} free bytes.`,
      );
      return;
    }
    try {
      const output = await executeJob({
        job: claimed.job,
        attemptId: claimed.attemptId,
        workerLeaseId: claimed.workerLeaseId,
        reportProgress: (framesCompleted) =>
          store.updateProgress(claimed.job.jobId, claimed.workerLeaseId, framesCompleted),
      });
      notifyWebhook(store.completeJob(claimed.job.jobId, claimed.workerLeaseId, output));
    } catch (error) {
      if (isRenderApiError(error, "STALE_LEASE")) return;
      await recordFailure(claimed, errorCodeOf(error), errorMessageOf(error));
    }
  }

  async function loop(workerId: string): Promise<void> {
    while (running) {
      let claimed: ClaimedRenderJob | null;
      try {
        claimed = store.claimNextQueuedJob(workerId);
      } catch (error) {
        options.onError?.(error);
        await sleep(pollIntervalMs);
        continue;
      }
      if (claimed === null) {
        await sleep(pollIntervalMs);
        continue;
      }
      busy += 1;
      try {
        await runClaimed(claimed);
      } catch (error) {
        options.onError?.(error);
      } finally {
        busy -= 1;
      }
    }
  }

  return {
    concurrency,
    start: () => {
      if (running) return;
      running = true;
      loops = Array.from({ length: concurrency }, (_unused, index) => loop(`worker-${index + 1}`));
    },
    stop: async () => {
      running = false;
      await Promise.all(loops);
      loops = [];
    },
    stats: () => ({
      concurrency,
      busy,
      idle: Math.max(0, concurrency - busy),
    }),
  };
}
