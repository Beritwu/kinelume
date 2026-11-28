// M2-01 Headless Render API — real Chrome CDP end-to-end acceptance test.
//
// Acceptance A05: a real HTTP `POST /v1/jobs` goes through the real persistent
// queue and the real worker pool, which renders PNG frames with
// `@motion/renderer-native` + the local Chrome binary, archives them in the CAS,
// and serves byte-exact artifacts over HTTP. The suite also proves the render
// staging directory (and the throwaway Chrome profile inside it) is gone.
//
// It runs whenever a Chrome binary exists; the skip branch is an environment
// guard, not a bypass.

import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveChromeBinary } from "@motion/renderer-native/cdp-client";

import {
  createRenderApiServer,
  createRenderWorkerPool,
  openRenderQueueStore,
  type RenderJobsResponse,
  type RenderJobRecord,
} from "./index.js";
import { hasPngMagic, readPngDimensions } from "./png.js";

const CHROME_BINARY = resolveChromeBinary();
const suite = CHROME_BINARY === null ? describe.skip : describe;

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

async function waitForJob(
  store: ReturnType<typeof openRenderQueueStore>,
  jobId: string,
  timeoutMs = 120_000,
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
        `timed out waiting for job ${jobId}; last status ${job?.status ?? "missing"}.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

suite("A05 real Chrome CDP HTTP render E2E", () => {
  it("renders, archives and streams verified PNGs, leaving no temp dirs", async () => {
    const root = await mkdtemp(join(tmpdir(), "render-api-e2e-"));
    const dataDir = join(root, "data");
    const tempBaseDir = join(root, "tmp");
    await mkdir(dataDir, { recursive: true });
    await mkdir(tempBaseDir, { recursive: true });

    const store = openRenderQueueStore({ dataDir });
    const pool = createRenderWorkerPool({
      store,
      concurrency: 1,
      pollIntervalMs: 10,
      diskDir: dataDir,
      minFreeBytes: 0,
      native: { tempBaseDir },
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
    try {
      const response = await fetch(`${address.url}/v1/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          width: 160,
          height: 90,
          fps: 10,
          durationInFrames: 5,
          frameCount: 2,
          seed: "render-api-e2e",
          // Frame-only inspection: the MP4 production path is covered by
          // `render-api-mp4.integration.test.ts`.
          outputMode: "frames",
          // Native production jobs require real scene content; this suite only
          // exercises PNG capture, so it opts into the built-in smoke fixture.
          testFixture: true,
        }),
      });
      expect(response.status).toBe(201);
      const submission = (await response.json()) as RenderJobsResponse;
      const jobId = submission.jobs[0]?.jobId;
      if (jobId === undefined) throw new Error("expected the submission to create a job.");

      const job = await waitForJob(store, jobId);
      expect(job.status).toBe("succeeded");
      expect(job.executionStatus).toBe("succeeded");
      expect(job.archiveStatus).toBe("durable");
      expect(job.framesCompleted).toBe(2);
      expect(job.totalFrames).toBe(2);
      expect(job.spec.width).toBe(160);
      expect(job.spec.height).toBe(90);
      expect(job.attempts).toHaveLength(1);
      expect(job.attempts[0]?.status).toBe("succeeded");

      const frames = job.artifacts.filter((artifact) => artifact.role === "frame");
      expect(frames.map((frame) => frame.name)).toEqual(["frame-000000.png", "frame-000001.png"]);
      const manifest = job.artifacts.find((artifact) => artifact.role === "manifest");
      expect(manifest).toBeDefined();

      // The listing endpoint agrees with the job detail.
      const listResponse = await fetch(`${address.url}/v1/jobs/${jobId}/artifacts`);
      expect(listResponse.status).toBe(200);
      const listing = (await listResponse.json()) as {
        jobId: string;
        artifacts: typeof job.artifacts;
      };
      expect(listing.jobId).toBe(jobId);
      expect(listing.artifacts.map((artifact) => artifact.name)).toEqual(
        job.artifacts.map((artifact) => artifact.name),
      );

      for (const frame of frames) {
        const artifactResponse = await fetch(
          `${address.url}/v1/jobs/${jobId}/artifacts/${frame.name}`,
        );
        expect(artifactResponse.status).toBe(200);
        expect(artifactResponse.headers.get("content-type")).toBe("image/png");
        const bytes = new Uint8Array(await artifactResponse.arrayBuffer());
        expect(hasPngMagic(bytes)).toBe(true);
        expect(sha256(bytes)).toBe(frame.contentHash);
        expect(frame.sizeBytes).toBe(bytes.byteLength);
        expect(readPngDimensions(bytes)).toEqual({ width: 160, height: 90 });
      }

      if (manifest === undefined) throw new Error("expected a manifest artifact.");
      const manifestResponse = await fetch(
        `${address.url}/v1/jobs/${jobId}/artifacts/${manifest.name}`,
      );
      expect(manifestResponse.status).toBe(200);
      expect(manifestResponse.headers.get("content-type")).toContain("application/json");
      const manifestBytes = new Uint8Array(await manifestResponse.arrayBuffer());
      expect(sha256(manifestBytes)).toBe(manifest.contentHash);
      const receipt = JSON.parse(Buffer.from(manifestBytes).toString("utf8")) as {
        jobId: string;
        renderer: { rendererId: string };
        artifacts: unknown[];
      };
      expect(receipt.jobId).toBe(jobId);
      expect(receipt.renderer.rendererId).toBe("native-chrome-cdp");
      expect(receipt.artifacts).toHaveLength(2);

      // A traversal-shaped artifact name is a clean 404, never a filesystem read.
      const traversal = await fetch(
        `${address.url}/v1/jobs/${jobId}/artifacts/..%2F..%2Frender-api.sqlite`,
      );
      expect(traversal.status).toBe(404);

      const succeededList = (await (
        await fetch(`${address.url}/v1/jobs?status=succeeded`)
      ).json()) as { jobs: readonly { jobId: string }[] };
      expect(succeededList.jobs.map((entry) => entry.jobId)).toContain(jobId);
    } finally {
      await server.stop();
      await pool.stop();
      leftovers = await readdir(tempBaseDir);
      store.close();
      await rm(root, { recursive: true, force: true });
    }

    expect(leftovers).toEqual([]);
  }, 240_000);
});
