// M3-02 Headless Render API — real HTTP -> Blender 4.2.9 LTS E2E.
//
// This suite is unconditional on purpose: it proves acceptance A03 with the real
// binary instead of silently skipping. A real `POST /v1/jobs` (`backend:
// "blender"`, two aspects) travels through the real persistent queue and worker
// pool, renders RGBA PNGs with Cycles in the local Blender 4.2.9 LTS install,
// archives them in the CAS, and serves byte-exact artifacts over HTTP.
//
// It also proves the staging directories are gone afterwards: the per-job temp
// dir, the throwaway Blender job dir and every `motion-*` directory in the OS
// temp root.

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveBlenderBinary } from "@motion/renderer-blender/blender-engine";
import { readPngIhdr } from "@motion/renderer-blender/png";

import {
  createRenderApiServer,
  createRenderWorkerPool,
  openRenderQueueStore,
  type RenderArtifactsResponse,
  type RenderJobRecord,
  type RenderJobsResponse,
} from "./index.js";
import { hasPngMagic } from "./png.js";

const BLENDER_BINARY = resolveBlenderBinary();
const TEST_TIMEOUT_MS = 240_000;
const EXPECTED_DIMENSIONS: ReadonlyArray<readonly [number, number]> = [
  [192, 108],
  [108, 192],
];

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

async function snapshotMotionTempDirs(): Promise<string[]> {
  const entries = await readdir(tmpdir());
  return entries.filter((name) => name.startsWith("motion-")).sort();
}

async function waitForJob(
  baseUrl: string,
  jobId: string,
  timeoutMs = 180_000,
): Promise<RenderJobRecord> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const response = await fetch(`${baseUrl}/v1/jobs/${jobId}`);
    if (response.status !== 200) {
      throw new Error(`GET /v1/jobs/${jobId} returned ${response.status}.`);
    }
    const body = (await response.json()) as { job: RenderJobRecord };
    const job = body.job;
    if (job.status === "succeeded" || job.status === "failed" || job.status === "cancelled") {
      return job;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for job ${jobId}; last status ${job.status} (${job.error?.message ?? "no error"}).`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe("M3-02 real HTTP -> Blender 4.2.9 LTS multi-aspect E2E", () => {
  it(
    "renders 16:9 and 9:16 RGBA PNGs through the queue and leaves no temp dirs",
    async () => {
      // Fail loudly (never skip) when the pinned Blender install is missing.
      expect(BLENDER_BINARY, "Blender 4.2.9 LTS binary is required for this suite").not.toBeNull();

      const root = await mkdtemp(join(tmpdir(), "render-api-blender-e2e-"));
      const dataDir = join(root, "data");
      const tempBaseDir = join(root, "tmp");
      await mkdir(dataDir, { recursive: true });
      await mkdir(tempBaseDir, { recursive: true });

      const motionTempBefore = await snapshotMotionTempDirs();

      const store = openRenderQueueStore({ dataDir });
      const pool = createRenderWorkerPool({
        store,
        concurrency: 1,
        pollIntervalMs: 20,
        diskDir: dataDir,
        minFreeBytes: 0,
        blender: {
          tempBaseDir,
          ...(BLENDER_BINARY === null ? {} : { blenderBinary: BLENDER_BINARY }),
        },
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

      let leftovers: string[] = [];
      let motionTempAfter: string[] = [];
      try {
        const response = await fetch(`${address.url}/v1/jobs`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            backend: "blender",
            aspects: ["16:9", "9:16"],
            scale: 0.1,
            durationInFrames: 2,
            // Frame-only inspection: the MP4 production path is covered by the
            // CLOSURE-S2 suite.
            outputMode: "frames",
            blender: {
              packId: "blender.frosted-glass-showcase",
              slots: { title: "VM 3D" },
              renderSettings: { samples: 4, transparentBackground: true },
            },
          }),
        });
        expect(response.status).toBe(201);
        const submission = (await response.json()) as RenderJobsResponse;
        expect(submission.idempotentHit).toBe(false);
        expect(submission.batch.jobCount).toBe(2);
        expect(submission.jobs).toHaveLength(2);
        expect(new Set(submission.jobs.map((job) => job.batchId)).size).toBe(1);
        expect(submission.jobs.map((job) => job.spec.backend)).toEqual(["blender", "blender"]);
        expect(submission.jobs.map((job) => job.spec.width)).toEqual([192, 108]);
        expect(submission.jobs.map((job) => job.spec.height)).toEqual([108, 192]);
        expect(submission.jobs.map((job) => job.spec.blender?.packId)).toEqual([
          "blender.frosted-glass-showcase",
          "blender.frosted-glass-showcase",
        ]);

        for (let index = 0; index < submission.jobs.length; index += 1) {
          const submitted = submission.jobs[index];
          const expected = EXPECTED_DIMENSIONS[index];
          if (submitted === undefined || expected === undefined) {
            throw new Error(`missing submitted job or expected dimensions at index ${index}.`);
          }
          const [expectedWidth, expectedHeight] = expected;
          expect(submitted.spec.width).toBe(expectedWidth);
          expect(submitted.spec.height).toBe(expectedHeight);

          const job = await waitForJob(address.url, submitted.jobId);
          expect(job.status, job.error?.message).toBe("succeeded");
          expect(job.executionStatus).toBe("succeeded");
          expect(job.archiveStatus).toBe("durable");
          expect(job.spec.backend).toBe("blender");
          expect(job.attempts).toHaveLength(1);
          expect(job.attempts[0]?.status).toBe("succeeded");

          const listResponse = await fetch(`${address.url}/v1/jobs/${job.jobId}/artifacts`);
          expect(listResponse.status).toBe(200);
          const listing = (await listResponse.json()) as RenderArtifactsResponse;
          expect(listing.jobId).toBe(job.jobId);

          const frameRecord = listing.artifacts.find((artifact) => artifact.role === "frame");
          const manifestRecord = listing.artifacts.find((artifact) => artifact.role === "manifest");
          expect(frameRecord?.name).toBe("frame-000000.png");
          expect(manifestRecord?.name).toBe("manifest.json");

          const frameResponse = await fetch(
            `${address.url}/v1/jobs/${job.jobId}/artifacts/frame-000000.png`,
          );
          expect(frameResponse.status).toBe(200);
          expect(frameResponse.headers.get("content-type")).toBe("image/png");
          const bytes = new Uint8Array(await frameResponse.arrayBuffer());
          expect(hasPngMagic(bytes)).toBe(true);
          const header = readPngIhdr(bytes);
          expect(header.colorType).toBe(6);
          expect(header.width).toBe(expectedWidth);
          expect(header.height).toBe(expectedHeight);
          expect(frameRecord === undefined ? null : sha256(bytes)).toBe(
            frameRecord?.contentHash ?? null,
          );
          expect(frameRecord?.sizeBytes).toBe(bytes.byteLength);

          // The HTTP bytes are exactly the CAS bytes addressed by the record hash.
          if (frameRecord === undefined) throw new Error("expected a frame artifact record.");
          const casBytes = store.readCasObject(frameRecord.contentHash);
          expect(Buffer.from(casBytes).equals(Buffer.from(bytes))).toBe(true);

          const manifestResponse = await fetch(
            `${address.url}/v1/jobs/${job.jobId}/artifacts/manifest.json`,
          );
          expect(manifestResponse.status).toBe(200);
          expect(manifestResponse.headers.get("content-type")).toContain("application/json");
          const manifestBytes = new Uint8Array(await manifestResponse.arrayBuffer());
          expect(sha256(manifestBytes)).toBe(manifestRecord?.contentHash);
          const receipt = JSON.parse(Buffer.from(manifestBytes).toString("utf8")) as {
            jobId: string;
            renderer: { rendererId: string; rendererVersion: string };
            artifacts: unknown[];
          };
          expect(receipt.jobId).toBe(job.jobId);
          expect(receipt.renderer.rendererId).toBe("blender-cycles");
          expect(receipt.renderer.rendererVersion.length).toBeGreaterThan(0);
          expect(receipt.artifacts).toHaveLength(1);
        }
      } finally {
        await server.stop();
        await pool.stop();
        leftovers = await readdir(tempBaseDir);
        motionTempAfter = await snapshotMotionTempDirs();
        store.close();
        await rm(root, { recursive: true, force: true });
      }

      expect(leftovers).toEqual([]);
      expect(motionTempAfter).toEqual(motionTempBefore);
    },
    TEST_TIMEOUT_MS,
  );
});
