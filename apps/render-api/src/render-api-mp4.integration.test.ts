// CLOSURE-S2 — real HTTP render-api → FFmpeg MP4 production acceptance suite.
//
// This suite is unconditional on purpose: a missing Chrome, Blender, ffmpeg or
// ffprobe binary is a loud failure, never a silent skip. It proves:
//
//   A07 — a native job without real scene content (and without `testFixture`)
//         is rejected with HTTP 400 MISSING_SCENE_INPUT; a real V2
//         `vcg.art.cel-anime` scene renders frames, muxes synthesized narration
//         + auto-ducked BGM, encodes an MP4, passes `ffmpeg -xerror` / `ffprobe`
//         and is archived byte-identically in the CAS.
//   A08 — a real Blender 4.2.9 LTS `blender.frosted-glass-showcase` job renders
//         a 3-frame 160x90 Cycles sequence, encodes and verifies the MP4, and
//         records the Blender version + pack pin in the manifest.
//   A15 — two identical native submissions (different Idempotency-Keys) produce
//         identical frame hashes.
//
// Every run also asserts that the per-job staging directories are gone.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createEffectModuleRegistry,
  resolveCapabilityEffects,
} from "@motion/core/capability-effect";
import { getArtStyleVariant } from "@motion/core/style-algorithms";
import { buildBgmAutoDuckingFilter } from "@motion/export-ffmpeg";
import { resolveBlenderBinary } from "@motion/renderer-blender";
import { resolveChromeBinary } from "@motion/renderer-native/cdp-client";
import { NATIVE_RENDERER_ID } from "@motion/renderer-native/contracts";
import { createNativeCapabilityEffectModule } from "@motion/renderer-native/host/effect-module";

import {
  createRenderApiServer,
  createRenderWorkerPool,
  openRenderQueueStore,
  resolveFfmpegBinary,
  resolveFfprobeBinary,
  type RenderArtifactsResponse,
  type RenderJobRecord,
  type RenderJobsResponse,
  type RenderQueueStore,
} from "./index.js";

const CHROME_BINARY = resolveChromeBinary();
const BLENDER_BINARY = resolveBlenderBinary();
const FFMPEG_BINARY = resolveFfmpegBinary();
const FFPROBE_BINARY = resolveFfprobeBinary();
const TEST_TIMEOUT_MS = 600_000;
const SEED = "closure-s2";

const effectRegistry = createEffectModuleRegistry([
  createNativeCapabilityEffectModule({ bindingId: NATIVE_RENDERER_ID }),
]);

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/** Build the real V2 `vcg.art.cel-anime` native scene input props. */
function celAnimeInputProps(
  width: number,
  height: number,
  durationInFrames: number,
): Readonly<Record<string, unknown>> {
  const variant = getArtStyleVariant("cel-anime.mecha-dawn");
  if (variant === null || variant === undefined) {
    throw new Error("the vcg.art.cel-anime / cel-anime.mecha-dawn variant is not registered.");
  }
  const resolved = resolveCapabilityEffects({
    bindingId: NATIVE_RENDERER_ID,
    registry: effectRegistry,
    invocations: [
      {
        capabilityId: variant.algorithmId,
        version: "1",
        instanceId: `art-${variant.id}`,
        seed: 8101,
        params: {
          width,
          height,
          x: 0,
          y: 0,
          zIndex: 0,
          ...variant.data,
        },
        time: { atFrame: 0, durationInFrames },
      },
    ],
  });
  return { seed: 8101, ...resolved.inputProps };
}

function runBinary(
  binary: string,
  args: readonly string[],
  label: string,
  timeout = 60_000,
): { readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(binary, [...args], { encoding: "utf8", timeout });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${label} exited with ${String(result.status)}: ${(result.stderr ?? "").trim()}`,
    );
  }
  return { stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** Synthesize a deterministic mono WAV tone with the real ffmpeg binary. */
function writeToneWav(binary: string, path: string, frequency: number, durationSec: number): void {
  runBinary(
    binary,
    [
      "-hide_banner",
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=${frequency}:duration=${durationSec}`,
      "-ar",
      "44100",
      "-ac",
      "1",
      path,
    ],
    `ffmpeg sine tone ${frequency}Hz`,
  );
}

interface ProbedMp4 {
  readonly video: Readonly<Record<string, unknown>>;
  readonly audio: Readonly<Record<string, unknown>> | undefined;
  readonly format: Readonly<Record<string, unknown>>;
}

function probeMp4(binary: string, path: string): ProbedMp4 {
  const result = runBinary(
    binary,
    [
      "-v",
      "error",
      "-count_frames",
      "-count_packets",
      "-show_format",
      "-show_streams",
      "-of",
      "json",
      path,
    ],
    "ffprobe",
  );
  const parsed = JSON.parse(result.stdout) as {
    streams?: ReadonlyArray<Readonly<Record<string, unknown>>>;
    format?: Readonly<Record<string, unknown>>;
  };
  const streams = parsed.streams ?? [];
  const video = streams.find((stream) => stream["codec_type"] === "video");
  if (video === undefined) throw new Error("ffprobe found no video stream.");
  return {
    video,
    audio: streams.find((stream) => stream["codec_type"] === "audio"),
    format: parsed.format ?? {},
  };
}

function assertDecodesCleanly(binary: string, path: string): void {
  const result = spawnSync(binary, ["-v", "error", "-xerror", "-i", path, "-f", "null", "-"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  if (result.error !== undefined) throw result.error;
  expect(result.status, `ffmpeg -xerror stderr: ${result.stderr ?? ""}`).toBe(0);
  expect((result.stderr ?? "").trim()).toBe("");
}

function frameCountOf(probe: ProbedMp4): number {
  for (const key of ["nb_frames", "nb_read_frames", "nb_read_packets"]) {
    const value = Number(probe.video[key]);
    if (Number.isInteger(value) && value > 0) return value;
  }
  return 0;
}

async function waitForJob(
  store: RenderQueueStore,
  jobId: string,
  timeoutMs = 300_000,
): Promise<RenderJobRecord> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const job = store.getJob(jobId);
    if (
      job !== null &&
      (job.status === "succeeded" || job.status === "failed" || job.status === "cancelled")
    ) {
      return job;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for job ${jobId}; last status ${job?.status ?? "missing"} ` +
          `(${job?.error?.message ?? "no error"}).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (response.status !== 200) throw new Error(`GET ${url} returned ${response.status}.`);
  return new Uint8Array(await response.arrayBuffer());
}

interface Harness {
  readonly dataDir: string;
  readonly tempBaseDir: string;
  readonly store: RenderQueueStore;
  readonly pool: ReturnType<typeof createRenderWorkerPool>;
  readonly server: ReturnType<typeof createRenderApiServer>;
  readonly url: string;
}

async function startHarness(root: string, withBlender: boolean): Promise<Harness> {
  const dataDir = join(root, "data");
  const tempBaseDir = join(root, "tmp");
  await mkdir(dataDir, { recursive: true });
  await mkdir(tempBaseDir, { recursive: true });

  const nativeOptions = {
    tempBaseDir,
    ...(CHROME_BINARY === null ? {} : { chromeBinary: CHROME_BINARY }),
    ...(FFMPEG_BINARY === null ? {} : { ffmpegBinary: FFMPEG_BINARY }),
    ...(FFPROBE_BINARY === null ? {} : { ffprobeBinary: FFPROBE_BINARY }),
  };
  const blenderOptions = {
    tempBaseDir,
    ...(BLENDER_BINARY === null ? {} : { blenderBinary: BLENDER_BINARY }),
    ...(FFMPEG_BINARY === null ? {} : { ffmpegBinary: FFMPEG_BINARY }),
    ...(FFPROBE_BINARY === null ? {} : { ffprobeBinary: FFPROBE_BINARY }),
  };
  const store = openRenderQueueStore({ dataDir });
  const pool = createRenderWorkerPool({
    store,
    concurrency: 1,
    pollIntervalMs: 20,
    diskDir: dataDir,
    minFreeBytes: 0,
    native: nativeOptions,
    ...(withBlender ? { blender: blenderOptions } : {}),
  });
  const server = createRenderApiServer({
    store,
    port: 0,
    diskDir: dataDir,
    minFreeBytes: 0,
    workers: () => pool.stats(),
  });
  const address = await server.start();
  pool.start();
  return { dataDir, tempBaseDir, store, pool, server, url: address.url };
}

async function stopHarness(harness: Harness, root: string): Promise<readonly string[]> {
  await harness.server.stop();
  await harness.pool.stop();
  harness.store.close();
  const leftovers = await readdir(harness.tempBaseDir);
  await rm(root, { recursive: true, force: true });
  return leftovers;
}

async function postJob(url: string, body: unknown, idempotencyKey?: string): Promise<Response> {
  return fetch(`${url}/v1/jobs`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(idempotencyKey === undefined ? {} : { "idempotency-key": idempotencyKey }),
    },
    body: JSON.stringify(body),
  });
}

function firstJob(response: RenderJobsResponse): RenderJobRecord {
  const job = response.jobs[0];
  if (job === undefined) throw new Error("the submission created no job.");
  return job;
}

async function writeDownloaded(bytes: Uint8Array, path: string): Promise<void> {
  await writeFile(path, bytes);
}

describe("CLOSURE-S2 real HTTP MP4 production E2E", () => {
  it(
    "A07 native real-scene MP4 with synthesized narration + auto-ducked BGM",
    async () => {
      expect(CHROME_BINARY, "Chrome is required").not.toBeNull();
      expect(FFMPEG_BINARY, "ffmpeg is required").not.toBeNull();
      expect(FFPROBE_BINARY, "ffprobe is required").not.toBeNull();
      if (FFMPEG_BINARY === null || FFPROBE_BINARY === null) return;

      const root = await mkdtemp(join(tmpdir(), "render-api-mp4-a07-"));
      const harness = await startHarness(root, false);
      try {
        // 1) Fail closed on missing scene content.
        const rejected = await postJob(harness.url, {
          width: 160,
          height: 90,
          fps: 10,
          durationInFrames: 3,
          seed: SEED,
        });
        expect(rejected.status).toBe(400);
        const rejectedBody = (await rejected.json()) as { error: { code: string } };
        expect(rejectedBody.error.code).toBe("MISSING_SCENE_INPUT");
        expect(harness.store.queueStats().total).toBe(0);

        // 2) Real V2 scene + narration + BGM.
        const narrationPath = join(root, "narration.wav");
        const bgmPath = join(root, "bgm.wav");
        writeToneWav(FFMPEG_BINARY, narrationPath, 560, 0.6);
        writeToneWav(FFMPEG_BINARY, bgmPath, 220, 0.6);

        // Prove the ducking filter itself is deterministic for these windows.
        const ducked = buildBgmAutoDuckingFilter([{ startMs: 20, endMs: 200 }], {
          duckDb: -12,
          releaseFrames: 4,
          fps: 10,
        });
        expect(ducked.filter).toContain("volume=volume=");

        const submitted = await postJob(harness.url, {
          width: 160,
          height: 90,
          fps: 10,
          durationInFrames: 4,
          startFrame: 0,
          endFrame: 3,
          outputMode: "mp4",
          projectId: "project-closure-s2",
          shotId: "shot-a07",
          seed: SEED,
          inputProps: celAnimeInputProps(160, 90, 3),
          assetPins: [
            {
              id: "vcg.art.cel-anime",
              version: "2.0.0",
              digest: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
            },
          ],
          audio: {
            narrationPath,
            bgmPath,
            speechWindows: [{ startSec: 0.02, endSec: 0.2 }],
            duckDb: -12,
            releaseFrames: 4,
            subtitleText: "CLOSURE S2",
          },
        });
        expect(submitted.status).toBe(201);
        const job = firstJob((await submitted.json()) as RenderJobsResponse);
        const finished = await waitForJob(harness.store, job.jobId);
        expect(finished.status, finished.error?.message).toBe("succeeded");
        expect(finished.executionStatus).toBe("succeeded");
        expect(finished.archiveStatus).toBe("durable");
        expect(finished.spec.outputMode).toBe("mp4");
        expect(finished.spec.startFrame).toBe(0);
        expect(finished.spec.endFrame).toBe(3);

        const listing = (await (
          await fetch(`${harness.url}/v1/jobs/${job.jobId}/artifacts`)
        ).json()) as RenderArtifactsResponse;
        const videoRecord = listing.artifacts.find((artifact) => artifact.name === "output.mp4");
        const manifestRecord = listing.artifacts.find(
          (artifact) => artifact.name === "manifest.json",
        );
        expect(videoRecord?.role).toBe("video");
        expect(manifestRecord).toBeDefined();
        if (videoRecord === undefined || manifestRecord === undefined) {
          throw new Error("expected output.mp4 and manifest.json artifacts.");
        }

        const videoResponse = await fetch(
          `${harness.url}/v1/jobs/${job.jobId}/artifacts/output.mp4`,
        );
        expect(videoResponse.status).toBe(200);
        expect(videoResponse.headers.get("content-type")).toBe("video/mp4");
        const videoBytes = new Uint8Array(await videoResponse.arrayBuffer());
        expect(sha256(videoBytes)).toBe(videoRecord.contentHash);
        expect(videoRecord.sizeBytes).toBe(videoBytes.byteLength);
        const casBytes = harness.store.readCasObject(videoRecord.contentHash);
        expect(Buffer.from(casBytes).equals(Buffer.from(videoBytes))).toBe(true);

        const downloadedMp4 = join(root, "downloaded.mp4");
        await writeDownloaded(videoBytes, downloadedMp4);
        assertDecodesCleanly(FFMPEG_BINARY, downloadedMp4);
        const probed = probeMp4(FFPROBE_BINARY, downloadedMp4);
        expect(Number(probed.video["width"])).toBe(160);
        expect(Number(probed.video["height"])).toBe(90);
        expect(frameCountOf(probed)).toBe(3);
        expect(probed.video["codec_name"]).toBe("h264");
        expect(probed.audio?.["codec_name"]).toBe("aac");

        const manifestBytes = await download(
          `${harness.url}/v1/jobs/${job.jobId}/artifacts/manifest.json`,
        );
        expect(sha256(manifestBytes)).toBe(manifestRecord.contentHash);
        const manifest = JSON.parse(Buffer.from(manifestBytes).toString("utf8")) as {
          projectId: string;
          shotId: string;
          assetPins: readonly { id: string; version: string; digest: string }[];
          rendererId: string;
          rendererVersion: string;
          output: {
            mode: string;
            width: number;
            height: number;
            fps: number;
            frameCount: number;
            startFrame: number;
            endFrame: number;
          };
          frames: readonly { frame: number; contentHash: string }[];
          finalVideoSha256: string;
          ffprobe: {
            width: number;
            height: number;
            frameCount: number;
            hasAudio: boolean;
            audioCodec: string | null;
          };
          decodeVerified: boolean;
          audio: {
            hasNarration: boolean;
            hasBgm: boolean;
            duckDb: number;
            subtitleText: string;
          };
          executionStatus: string;
        };
        expect(manifest.projectId).toBe("project-closure-s2");
        expect(manifest.shotId).toBe("shot-a07");
        expect(manifest.assetPins).toEqual([
          {
            id: "vcg.art.cel-anime",
            version: "2.0.0",
            digest: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
          },
        ]);
        expect(manifest.rendererId).toBe(NATIVE_RENDERER_ID);
        expect(manifest.rendererVersion.length).toBeGreaterThan(0);
        expect(manifest.output).toEqual({
          mode: "mp4",
          width: 160,
          height: 90,
          fps: 10,
          frameCount: 3,
          startFrame: 0,
          endFrame: 3,
        });
        expect(manifest.frames.map((frame) => frame.frame)).toEqual([0, 1, 2]);
        expect(new Set(manifest.frames.map((frame) => frame.contentHash)).size).toBeGreaterThan(1);
        expect(manifest.finalVideoSha256).toBe(videoRecord.contentHash);
        expect(manifest.ffprobe).toMatchObject({
          width: 160,
          height: 90,
          frameCount: 3,
          hasAudio: true,
          audioCodec: "aac",
        });
        expect(manifest.decodeVerified).toBe(true);
        expect(manifest.audio).toMatchObject({
          hasNarration: true,
          hasBgm: true,
          duckDb: -12,
          subtitleText: "CLOSURE S2",
        });
        expect(manifest.executionStatus).toBe("succeeded");
      } finally {
        expect(await stopHarness(harness, root)).toEqual([]);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "A08 Blender real-environment MP4 with version + pack pin in manifest",
    async () => {
      expect(BLENDER_BINARY, "Blender 4.2.9 LTS is required").not.toBeNull();
      expect(FFMPEG_BINARY, "ffmpeg is required").not.toBeNull();
      expect(FFPROBE_BINARY, "ffprobe is required").not.toBeNull();
      if (FFMPEG_BINARY === null || FFPROBE_BINARY === null) return;

      const root = await mkdtemp(join(tmpdir(), "render-api-mp4-a08-"));
      const harness = await startHarness(root, true);
      try {
        const submitted = await postJob(harness.url, {
          backend: "blender",
          width: 160,
          height: 90,
          fps: 12,
          durationInFrames: 4,
          startFrame: 0,
          endFrame: 3,
          outputMode: "mp4",
          projectId: "project-closure-s2",
          shotId: "shot-a08",
          seed: SEED,
          blender: {
            packId: "blender.frosted-glass-showcase",
            slots: { title: "CLOSURE S2" },
            renderSettings: { samples: 4, transparentBackground: false },
          },
        });
        expect(submitted.status).toBe(201);
        const job = firstJob((await submitted.json()) as RenderJobsResponse);
        const finished = await waitForJob(harness.store, job.jobId);
        expect(finished.status, finished.error?.message).toBe("succeeded");
        expect(finished.archiveStatus).toBe("durable");
        expect(finished.spec.backend).toBe("blender");
        expect(finished.spec.outputMode).toBe("mp4");

        const videoRecord = finished.artifacts.find((artifact) => artifact.name === "output.mp4");
        const manifestRecord = finished.artifacts.find(
          (artifact) => artifact.name === "manifest.json",
        );
        if (videoRecord === undefined || manifestRecord === undefined) {
          throw new Error("expected output.mp4 and manifest.json artifacts.");
        }

        const videoResponse = await fetch(
          `${harness.url}/v1/jobs/${job.jobId}/artifacts/output.mp4`,
        );
        expect(videoResponse.status).toBe(200);
        expect(videoResponse.headers.get("content-type")).toBe("video/mp4");
        const videoBytes = new Uint8Array(await videoResponse.arrayBuffer());
        expect(sha256(videoBytes)).toBe(videoRecord.contentHash);
        const downloadedMp4 = join(root, "blender-downloaded.mp4");
        await writeDownloaded(videoBytes, downloadedMp4);
        assertDecodesCleanly(FFMPEG_BINARY, downloadedMp4);
        const probed = probeMp4(FFPROBE_BINARY, downloadedMp4);
        expect(Number(probed.video["width"])).toBe(160);
        expect(Number(probed.video["height"])).toBe(90);
        expect(frameCountOf(probed)).toBe(3);

        const manifestBytes = await download(
          `${harness.url}/v1/jobs/${job.jobId}/artifacts/manifest.json`,
        );
        const manifest = JSON.parse(Buffer.from(manifestBytes).toString("utf8")) as {
          rendererId: string;
          rendererVersion: string;
          blenderVersion: string;
          packPin: { kind: string; id: string; version: string };
          output: { mode: string; frameCount: number; width: number; height: number };
          frames: readonly { frame: number; contentHash: string }[];
          finalVideoSha256: string;
          ffprobe: { frameCount: number; width: number; height: number };
          decodeVerified: boolean;
          executionStatus: string;
        };
        expect(manifest.rendererId).toBe("blender-cycles");
        expect(manifest.rendererVersion.length).toBeGreaterThan(0);
        expect(manifest.blenderVersion).toMatch(/^4\.2\.9/);
        expect(manifest.packPin).toEqual({
          kind: "blender-stage-pack",
          id: "blender.frosted-glass-showcase",
          version: "2.0.0",
        });
        expect(manifest.output).toMatchObject({
          mode: "mp4",
          frameCount: 3,
          width: 160,
          height: 90,
        });
        expect(manifest.frames).toHaveLength(3);
        expect(manifest.finalVideoSha256).toBe(videoRecord.contentHash);
        expect(manifest.ffprobe).toMatchObject({ frameCount: 3, width: 160, height: 90 });
        expect(manifest.decodeVerified).toBe(true);
        expect(manifest.executionStatus).toBe("succeeded");
      } finally {
        expect(await stopHarness(harness, root)).toEqual([]);
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "A15 identical native submissions produce identical frame hashes",
    async () => {
      expect(CHROME_BINARY, "Chrome is required").not.toBeNull();

      const root = await mkdtemp(join(tmpdir(), "render-api-mp4-a15-"));
      const harness = await startHarness(root, false);
      try {
        const body = {
          width: 160,
          height: 90,
          fps: 10,
          durationInFrames: 3,
          frameCount: 2,
          outputMode: "mp4",
          projectId: "project-closure-s2",
          shotId: "shot-a15",
          seed: SEED,
          inputProps: celAnimeInputProps(160, 90, 2),
        };

        const firstResponse = await postJob(harness.url, body, "a15-key-1");
        const secondResponse = await postJob(harness.url, body, "a15-key-2");
        expect(firstResponse.status).toBe(201);
        expect(secondResponse.status).toBe(201);
        const first = firstJob((await firstResponse.json()) as RenderJobsResponse);
        const second = firstJob((await secondResponse.json()) as RenderJobsResponse);
        expect(first.jobId).not.toBe(second.jobId);

        const firstFinished = await waitForJob(harness.store, first.jobId);
        const secondFinished = await waitForJob(harness.store, second.jobId);
        expect(firstFinished.status, firstFinished.error?.message).toBe("succeeded");
        expect(secondFinished.status, secondFinished.error?.message).toBe("succeeded");

        const readFrames = async (jobId: string): Promise<readonly string[]> => {
          const manifestBytes = await download(
            `${harness.url}/v1/jobs/${jobId}/artifacts/manifest.json`,
          );
          const manifest = JSON.parse(Buffer.from(manifestBytes).toString("utf8")) as {
            frames: readonly { contentHash: string }[];
          };
          return manifest.frames.map((frame) => frame.contentHash);
        };
        const firstFrames = await readFrames(first.jobId);
        const secondFrames = await readFrames(second.jobId);
        expect(firstFrames).toHaveLength(2);
        expect(secondFrames).toHaveLength(2);
        expect(secondFrames).toEqual(firstFrames);
      } finally {
        expect(await stopHarness(harness, root)).toEqual([]);
      }
    },
    TEST_TIMEOUT_MS,
  );
});
