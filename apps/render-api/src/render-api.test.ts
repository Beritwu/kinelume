// M2-01 Headless Render API — HTTP + SQLite + worker pool acceptance tests.
//
// Coverage:
//   A01 — bearer auth (timing-safe), non-loopback fail-closed bind, body limit,
//   A02 — idempotent replay, 409 fingerprint conflict, multi-aspect expansion,
//   A03 — cancel fencing, retry preserving attempt history, crash recovery,
//         disk-headroom guard,
//   A04 — signed webhook delivery verified by a local HTTP receiver, plus the
//         bounded retry policy.
//
// The executor is injected everywhere here so the suite is fast and
// deterministic; the real Chrome CDP path is covered by
// `render-api-chrome.integration.test.ts`.

import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  RenderApiError,
  buildJobSpecs,
  computeRequestFingerprint,
  createRenderApiServer,
  createRenderWorkerPool,
  createWebhookNotifier,
  isLoopbackHost,
  openRenderQueueStore,
  parseRenderJobRequest,
  signWebhookPayload,
  timingSafeEqualString,
  WEBHOOK_EVENT_HEADER,
  WEBHOOK_JOB_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  type ClaimedRenderJob,
  type ExecuteJob,
  type HealthReport,
  type RenderApiServer,
  type RenderArtifactsResponse,
  type RenderJobDetailResponse,
  type RenderJobsListResponse,
  type RenderJobsResponse,
  type RenderJobRecord,
  type RenderQueueStore,
  type RenderWorkerPool,
  type WebhookNotifier,
  type WebhookPayload,
} from "./index.js";

/** A real 1x1 PNG used by the fake executor (valid signature + IHDR). */
const TINY_PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64",
  ),
);

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  const pending = cleanups.splice(0).reverse();
  for (const cleanup of pending) {
    try {
      await cleanup();
    } catch {
      // Cleanup failures must not mask the test outcome.
    }
  }
});

interface SetupOptions {
  readonly token?: string;
  readonly maxBodyBytes?: number;
  readonly minFreeBytes?: number;
  readonly executeJob?: ExecuteJob;
  readonly startPool?: boolean;
  readonly concurrency?: number;
  readonly pollIntervalMs?: number;
  readonly webhookNotifier?: WebhookNotifier;
}

interface TestContext {
  readonly dataDir: string;
  readonly store: RenderQueueStore;
  readonly pool: RenderWorkerPool;
  readonly server: RenderApiServer;
  readonly baseUrl: string;
  readonly token: string;
}

function fakeExecutor(counter?: { calls: number }): ExecuteJob {
  return async ({ job, reportProgress }) => {
    if (counter !== undefined) counter.calls += 1;
    reportProgress(job.totalFrames);
    return {
      artifacts: [
        {
          name: "frame-000000.png",
          bytes: TINY_PNG,
          role: "frame",
          frame: 0,
          width: 1,
          height: 1,
        },
      ],
      renderer: {
        rendererId: "fake-renderer",
        rendererVersion: "0.0.0",
        previewMode: "same_pipeline_lowq",
        referenceEligible: true,
      },
    };
  };
}

async function tempDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "render-api-test-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function openStore(dataDir: string): RenderQueueStore {
  const store = openRenderQueueStore({ dataDir });
  cleanups.push(() => store.close());
  return store;
}

async function setup(options: SetupOptions = {}): Promise<TestContext> {
  const dataDir = await tempDataDir();
  const store = openStore(dataDir);
  const pool = createRenderWorkerPool({
    store,
    concurrency: options.concurrency ?? 1,
    pollIntervalMs: options.pollIntervalMs ?? 5,
    diskDir: dataDir,
    executeJob: options.executeJob ?? fakeExecutor(),
    ...(options.minFreeBytes === undefined ? {} : { minFreeBytes: options.minFreeBytes }),
    ...(options.webhookNotifier === undefined ? {} : { webhookNotifier: options.webhookNotifier }),
  });
  cleanups.push(() => pool.stop());
  if (options.startPool === true) pool.start();

  const token = options.token ?? "";
  const server = createRenderApiServer({
    store,
    port: 0,
    diskDir: dataDir,
    workers: () => pool.stats(),
    ...(token.length === 0 ? {} : { bearerToken: token }),
    ...(options.maxBodyBytes === undefined ? {} : { maxBodyBytes: options.maxBodyBytes }),
    ...(options.minFreeBytes === undefined ? {} : { minFreeBytes: options.minFreeBytes }),
  });
  const address = await server.start();
  cleanups.push(() => server.stop());

  return { dataDir, store, pool, server, baseUrl: address.url, token };
}

function headersFor(ctx: TestContext, extra: Record<string, string> = {}): Record<string, string> {
  return ctx.token.length === 0 ? extra : { authorization: `Bearer ${ctx.token}`, ...extra };
}

async function get(ctx: TestContext, path: string): Promise<Response> {
  return fetch(`${ctx.baseUrl}${path}`, { headers: headersFor(ctx) });
}

async function submit(ctx: TestContext, body: unknown, idempotencyKey?: string): Promise<Response> {
  const extra: Record<string, string> = { "content-type": "application/json" };
  if (idempotencyKey !== undefined) extra["idempotency-key"] = idempotencyKey;
  return fetch(`${ctx.baseUrl}/v1/jobs`, {
    method: "POST",
    headers: headersFor(ctx, extra),
    body: JSON.stringify(body),
  });
}

async function jsonOf<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function firstJob(payload: RenderJobsResponse): RenderJobRecord {
  const job = payload.jobs[0];
  if (job === undefined) throw new Error("expected the submission to create a job.");
  return job;
}

async function waitForJob(
  store: RenderQueueStore,
  jobId: string,
  predicate: (job: RenderJobRecord) => boolean,
  timeoutMs = 5_000,
): Promise<RenderJobRecord> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const job = store.getJob(jobId);
    if (job !== null && predicate(job)) return job;
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for job ${jobId}; last status ${job?.status ?? "missing"}.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function createSingleJob(
  store: RenderQueueStore,
  overrides: Record<string, unknown> = {},
): RenderJobRecord {
  const normalized = parseRenderJobRequest({
    width: 64,
    height: 36,
    fps: 10,
    durationInFrames: 5,
    frameCount: 1,
    seed: "unit-seed",
    testFixture: true,
    ...overrides,
  });
  const result = store.createBatch({
    specs: buildJobSpecs(normalized),
    idempotencyKey: null,
    requestFingerprint: computeRequestFingerprint(normalized),
  });
  const job = result.jobs[0];
  if (job === undefined) throw new Error("expected the batch to create a job.");
  return job;
}

function requireClaimed(claimed: ClaimedRenderJob | null): ClaimedRenderJob {
  if (claimed === null) throw new Error("expected a queued job to be claimable.");
  return claimed;
}

describe("A01 REST API and auth security", () => {
  it("rejects missing and wrong bearer tokens, accepts the exact token", async () => {
    const ctx = await setup({ token: "s3cret-token" });

    const missing = await fetch(`${ctx.baseUrl}/v1/health`);
    expect(missing.status).toBe(401);

    const wrong = await fetch(`${ctx.baseUrl}/v1/health`, {
      headers: { authorization: "Bearer not-the-token" },
    });
    expect(wrong.status).toBe(401);

    const ok = await get(ctx, "/v1/health");
    expect(ok.status).toBe(200);
    const health = await jsonOf<HealthReport>(ok);
    expect(health.service).toBe("render-api");
    expect(health.queue.total).toBe(0);
    expect(health.disk.directory).toBe(ctx.dataDir);
  });

  it("compares tokens with the timing-safe helper", () => {
    expect(timingSafeEqualString("abc", "abc")).toBe(true);
    expect(timingSafeEqualString("abc", "abd")).toBe(false);
    expect(timingSafeEqualString("abc", "abcd")).toBe(false);
  });

  it("fails closed for non-loopback binds without opt-in AND token", async () => {
    const dataDir = await tempDataDir();
    const store = openStore(dataDir);

    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);

    expect(() => createRenderApiServer({ store, host: "0.0.0.0" })).toThrowError(RenderApiError);
    expect(() =>
      createRenderApiServer({ store, host: "0.0.0.0", allowRemoteBind: true }),
    ).toThrowError(/bearerToken/);
    // Opt-in + token is the only accepted remote configuration.
    expect(() =>
      createRenderApiServer({
        store,
        host: "0.0.0.0",
        allowRemoteBind: true,
        bearerToken: "remote-token",
      }),
    ).not.toThrow();
  });

  it("rejects an oversized request body", async () => {
    const ctx = await setup({ maxBodyBytes: 32 });
    const response = await submit(ctx, { seed: randomBytes(64).toString("hex") });
    expect(response.status).toBe(413);
  });

  it("returns 404 for unknown job ids and artifact names", async () => {
    const ctx = await setup();
    const missingJob = await get(ctx, "/v1/jobs/job_does-not-exist");
    expect(missingJob.status).toBe(404);
    const traversal = await get(ctx, "/v1/jobs/job_x/artifacts/..%2F..%2Frender-api.sqlite");
    expect(traversal.status).toBe(404);
  });
});

describe("A02 idempotency and multi-aspect batches", () => {
  it("expands 16:9 / 9:16 / 1:1 into three linked jobs", async () => {
    const ctx = await setup();
    const response = await submit(ctx, {
      aspects: ["16:9", "9:16", "1:1"],
      fps: 12,
      durationInFrames: 6,
      frameCount: 1,
      seed: "batch-seed",
      testFixture: true,
    });
    expect(response.status).toBe(201);
    const payload = await jsonOf<RenderJobsResponse>(response);
    expect(payload.jobs).toHaveLength(3);
    expect(payload.batch.jobCount).toBe(3);
    expect(payload.batch.statusCounts.queued).toBe(3);

    const dimensions = payload.jobs.map((job) => [job.spec.width, job.spec.height]);
    expect(dimensions).toEqual([
      [1920, 1080],
      [1080, 1920],
      [1080, 1080],
    ]);
    const batchIds = new Set(payload.jobs.map((job) => job.batchId));
    expect(batchIds).toEqual(new Set([payload.batchId]));

    const listed = await get(ctx, `/v1/jobs?batchId=${payload.batchId}`);
    expect(listed.status).toBe(200);
    const listPayload = await jsonOf<RenderJobsListResponse>(listed);
    expect(listPayload.jobs).toHaveLength(3);
    expect(listPayload.batch?.batchId).toBe(payload.batchId);

    const detail = await jsonOf<RenderJobDetailResponse>(
      await get(ctx, `/v1/jobs/${firstJob(payload).jobId}`),
    );
    expect(detail.batch?.jobCount).toBe(3);
  });

  it("replays the exact jobs for an identical Idempotency-Key", async () => {
    const ctx = await setup();
    const body = { aspects: ["16:9", "9:16", "1:1"], seed: "idempotent", testFixture: true };

    const firstResponse = await submit(ctx, body, "key-1");
    expect(firstResponse.status).toBe(201);
    const first = await jsonOf<RenderJobsResponse>(firstResponse);
    expect(first.idempotentHit).toBe(false);

    const secondResponse = await submit(ctx, body, "key-1");
    expect(secondResponse.status).toBe(200);
    const second = await jsonOf<RenderJobsResponse>(secondResponse);
    expect(second.idempotentHit).toBe(true);
    expect(second.batchId).toBe(first.batchId);
    expect(second.jobs.map((job) => job.jobId)).toEqual(first.jobs.map((job) => job.jobId));
    expect(ctx.store.queueStats().total).toBe(3);
  });

  it("returns 409 IDEMPOTENCY_CONFLICT for a reused key with another payload", async () => {
    const ctx = await setup();
    const first = await submit(
      ctx,
      { width: 64, height: 36, seed: "a", testFixture: true },
      "conflict-key",
    );
    expect(first.status).toBe(201);

    const conflict = await submit(
      ctx,
      { width: 64, height: 36, seed: "b", testFixture: true },
      "conflict-key",
    );
    expect(conflict.status).toBe(409);
    const body = await jsonOf<{ error: { code: string } }>(conflict);
    expect(body.error.code).toBe("IDEMPOTENCY_CONFLICT");
    expect(ctx.store.queueStats().total).toBe(1);
  });
});

describe("M3-02 dual-backend request validation", () => {
  it("defaults to native and rejects a blender payload on the native backend", () => {
    const normalized = parseRenderJobRequest({ width: 64, height: 36, testFixture: true });
    expect(normalized.backend).toBe("native");
    expect(normalized.blender).toBeNull();

    expect(() =>
      parseRenderJobRequest({
        width: 64,
        height: 36,
        blender: { packId: "blender.frosted-glass-showcase" },
      }),
    ).toThrowError(/only allowed/);
    expect(() => parseRenderJobRequest({ backend: "native", blender: {} })).toThrowError(
      /only allowed/,
    );
  });

  it("requires and strictly validates the blender payload", () => {
    expect(() => parseRenderJobRequest({ backend: "blender" })).toThrowError(/required/);
    expect(() => parseRenderJobRequest({ backend: "vulkan" })).toThrowError(/backend/);
    expect(() =>
      parseRenderJobRequest({ backend: "blender", blender: { slots: {} } }),
    ).toThrowError(/either/);
    expect(() =>
      parseRenderJobRequest({ backend: "blender", blender: { packId: "blender.nope" } }),
    ).toThrowError(/packId/);
    expect(() =>
      parseRenderJobRequest({ backend: "blender", blender: { stage: "not-a-stage" } }),
    ).toThrowError(/stage/);
    expect(() =>
      parseRenderJobRequest({
        backend: "blender",
        blender: {
          packId: "blender.frosted-glass-showcase",
          stage: "storybook-miniature-diorama",
        },
      }),
    ).toThrowError(/does not match/);
    expect(() =>
      parseRenderJobRequest({
        backend: "blender",
        blender: { packId: "blender.frosted-glass-showcase", extra: 1 },
      }),
    ).toThrowError(/does not accept/);
    expect(() =>
      parseRenderJobRequest({
        backend: "blender",
        blender: { packId: "blender.frosted-glass-showcase", slots: [] },
      }),
    ).toThrowError(/JSON object/);
  });

  it("carries backend + blender into every expanded spec and the fingerprint", () => {
    const normalized = parseRenderJobRequest({
      backend: "blender",
      aspects: ["16:9", "9:16"],
      scale: 0.1,
      blender: {
        packId: "blender.frosted-glass-showcase",
        slots: { title: "VM 3D" },
        renderSettings: { samples: 4 },
      },
    });
    const specs = buildJobSpecs(normalized);
    expect(specs).toHaveLength(2);
    for (const spec of specs) {
      expect(spec.backend).toBe("blender");
      expect(spec.blender?.packId).toBe("blender.frosted-glass-showcase");
      expect(spec.blender?.slots).toEqual({ title: "VM 3D" });
      expect(spec.blender?.renderSettings).toEqual({ samples: 4 });
    }
    expect(specs.map((spec) => [spec.width, spec.height])).toEqual([
      [192, 108],
      [108, 192],
    ]);

    const native = parseRenderJobRequest({
      backend: "native",
      aspects: ["16:9", "9:16"],
      scale: 0.1,
      testFixture: true,
    });
    expect(computeRequestFingerprint(normalized)).not.toBe(computeRequestFingerprint(native));
  });
});

describe("CLOSURE-S2 native scene gate and video-export request validation", () => {
  it("rejects a native job with no scene content and no testFixture (MISSING_SCENE_INPUT)", async () => {
    const ctx = await setup();
    const response = await submit(ctx, { width: 64, height: 36, seed: "no-scene" });
    expect(response.status).toBe(400);
    const body = await jsonOf<{ error: { code: string; message: string } }>(response);
    expect(body.error.code).toBe("MISSING_SCENE_INPUT");
    expect(ctx.store.queueStats().total).toBe(0);

    let error: unknown;
    try {
      parseRenderJobRequest({ width: 64, height: 36 });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(RenderApiError);
    expect((error as RenderApiError).code).toBe("MISSING_SCENE_INPUT");
  });

  it("accepts real motionScene / motionCapabilityEffects scene content", () => {
    const scene = parseRenderJobRequest({
      width: 64,
      height: 36,
      inputProps: { motionScene: { scene: { root: "s" }, assets: {} } },
    });
    expect(scene.inputProps).toEqual({ motionScene: { scene: { root: "s" }, assets: {} } });
    expect(scene.testFixture).toBe(false);

    const effects = parseRenderJobRequest({
      width: 64,
      height: 36,
      inputProps: { motionCapabilityEffects: [{ capabilityId: "vcg.art.cel-anime" }] },
    });
    expect(effects.inputProps).not.toBeNull();

    const fixture = parseRenderJobRequest({ width: 64, height: 36, testFixture: true });
    expect(fixture.testFixture).toBe(true);
  });

  it("validates explicit frame ranges and the mp4/frames output mode", () => {
    const ranged = parseRenderJobRequest({
      width: 64,
      height: 36,
      startFrame: 5,
      endFrame: 9,
      testFixture: true,
    });
    expect(ranged.startFrame).toBe(5);
    expect(ranged.endFrame).toBe(9);
    expect(ranged.frameCount).toBe(4);
    expect(ranged.outputMode).toBe("mp4");

    const frameOnly = parseRenderJobRequest({
      width: 64,
      height: 36,
      frameCount: 2,
      outputMode: "frames",
      testFixture: true,
    });
    expect(frameOnly.startFrame).toBe(0);
    expect(frameOnly.endFrame).toBe(2);
    expect(frameOnly.outputMode).toBe("frames");

    expect(() =>
      parseRenderJobRequest({ width: 64, height: 36, startFrame: 1, testFixture: true }),
    ).toThrowError(/startFrame/);
    expect(() =>
      parseRenderJobRequest({
        width: 64,
        height: 36,
        startFrame: 4,
        endFrame: 4,
        testFixture: true,
      }),
    ).toThrowError(/endFrame/);
    expect(() =>
      parseRenderJobRequest({
        width: 64,
        height: 36,
        startFrame: 0,
        endFrame: 4,
        frameCount: 3,
        testFixture: true,
      }),
    ).toThrowError(/frameCount/);
    expect(() =>
      parseRenderJobRequest({ width: 64, height: 36, outputMode: "gif", testFixture: true }),
    ).toThrowError(/outputMode/);
  });

  it("validates audio paths syntactically and records asset pins", () => {
    const parsed = parseRenderJobRequest({
      width: 64,
      height: 36,
      testFixture: true,
      assetPins: [{ id: "vcg.art.cel-anime", version: "2.0.0", digest: "sha256:abc" }],
      audio: {
        narrationPath: "/tmp/narration.wav",
        bgmPath: "/tmp/bgm.wav",
        speechWindows: [{ startSec: 0, endSec: 1 }],
      },
    });
    expect(parsed.assetPins).toEqual([
      { id: "vcg.art.cel-anime", version: "2.0.0", digest: "sha256:abc" },
    ]);
    expect(parsed.audio?.narrationPath).toBe("/tmp/narration.wav");
    expect(parsed.audio?.duckDb).toBe(-12);
    expect(parsed.audio?.releaseFrames).toBe(15);

    expect(() =>
      parseRenderJobRequest({
        width: 64,
        height: 36,
        testFixture: true,
        audio: { narrationPath: "relative.wav" },
      }),
    ).toThrowError(/absolute/);
    expect(() =>
      parseRenderJobRequest({
        width: 64,
        height: 36,
        testFixture: true,
        audio: { bgmPath: "/tmp/../etc/passwd" },
      }),
    ).toThrowError(/"\.\."/);
    expect(() =>
      parseRenderJobRequest({
        width: 64,
        height: 36,
        testFixture: true,
        assetPins: [
          { id: "a", version: "1", digest: "d" },
          { id: "a", version: "2", digest: "e" },
        ],
      }),
    ).toThrowError(/duplicate/);
  });
});

describe("A03 persistent queue, cancel/retry and restart recovery", () => {
  it("cancels a queued job so no worker can claim it", async () => {
    const ctx = await setup();
    const created = firstJob(
      await jsonOf<RenderJobsResponse>(
        await submit(ctx, { seed: "cancel-queued", testFixture: true }),
      ),
    );

    const response = await fetch(`${ctx.baseUrl}/v1/jobs/${created.jobId}/cancel`, {
      method: "POST",
      headers: headersFor(ctx),
    });
    expect(response.status).toBe(200);
    const payload = await jsonOf<{ job: RenderJobRecord }>(response);
    expect(payload.job.status).toBe("cancelled");
    expect(payload.job.executionStatus).toBe("cancelled");
    expect(ctx.store.claimNextQueuedJob("worker-after-cancel")).toBeNull();
  });

  it("fences a cancelled running job with STALE_LEASE", async () => {
    const ctx = await setup();
    const job = createSingleJob(ctx.store, { seed: "cancel-running" });
    const claimed = requireClaimed(ctx.store.claimNextQueuedJob("worker-1"));

    ctx.store.cancelJob(job.jobId);
    let error: unknown;
    try {
      ctx.store.updateProgress(job.jobId, claimed.workerLeaseId, 1);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(RenderApiError);
    expect((error as RenderApiError).code).toBe("STALE_LEASE");
    expect(() =>
      ctx.store.completeJob(job.jobId, claimed.workerLeaseId, { artifacts: [] }),
    ).toThrowError(/stale/i);
  });

  it("retries into a new attempt without losing the failed attempt", async () => {
    const ctx = await setup();
    const job = createSingleJob(ctx.store, { seed: "retry" });
    const claimed = requireClaimed(ctx.store.claimNextQueuedJob("worker-1"));
    const failed = ctx.store.failJob(job.jobId, claimed.workerLeaseId, {
      code: "BOOM",
      message: "forced failure",
    });
    expect(failed.status).toBe("failed");
    expect(failed.attempts).toHaveLength(1);

    const retried = ctx.store.retryJob(job.jobId);
    expect(retried.status).toBe("queued");
    expect(retried.attempts).toHaveLength(2);
    expect(retried.attempts[0]?.status).toBe("failed");
    expect(retried.attempts[0]?.attemptNumber).toBe(1);
    expect(retried.attempts[1]?.status).toBe("queued");
    expect(retried.attempts[1]?.attemptNumber).toBe(2);

    const reclaimed = requireClaimed(ctx.store.claimNextQueuedJob("worker-2"));
    expect(reclaimed.attemptId).toBe(retried.currentAttemptId);
    expect(reclaimed.job.attempts).toHaveLength(2);
    expect(reclaimed.job.attempts[1]?.status).toBe("running");

    const retriedAgain = await fetch(`${ctx.baseUrl}/v1/jobs/${job.jobId}/retry`, {
      method: "POST",
      headers: headersFor(ctx),
    });
    expect(retriedAgain.status).toBe(409);
  });

  it("requeues interrupted jobs on restart without re-running durable ones", async () => {
    const dataDir = await tempDataDir();
    let store = openRenderQueueStore({ dataDir });

    const interrupted = createSingleJob(store, { seed: "crash" });
    requireClaimed(store.claimNextQueuedJob("worker-crash"));

    const durable = createSingleJob(store, { seed: "durable" });
    const durableClaim = requireClaimed(store.claimNextQueuedJob("worker-durable"));
    store.completeJob(durable.jobId, durableClaim.workerLeaseId, {
      artifacts: [{ name: "frame-000000.png", bytes: TINY_PNG, role: "frame", frame: 0 }],
    });
    store.close();

    store = openRenderQueueStore({ dataDir });
    cleanups.push(() => store.close());
    const recovered = store.requeueInterruptedJobs();
    expect(recovered).toBe(1);

    const interruptedAfter = store.getJob(interrupted.jobId);
    expect(interruptedAfter?.status).toBe("queued");
    expect(interruptedAfter?.attempts[0]?.status).toBe("interrupted");
    expect(interruptedAfter?.workerLeaseId).toBeNull();

    const durableAfter = store.getJob(durable.jobId);
    expect(durableAfter?.status).toBe("succeeded");
    expect(durableAfter?.archiveStatus).toBe("durable");
    expect(durableAfter?.attempts).toHaveLength(1);
    expect(durableAfter?.attempts[0]?.status).toBe("succeeded");
  });

  it("fails a job before rendering when disk headroom is insufficient", async () => {
    const counter = { calls: 0 };
    const ctx = await setup({
      startPool: true,
      pollIntervalMs: 5,
      minFreeBytes: Number.MAX_SAFE_INTEGER,
      executeJob: async () => {
        counter.calls += 1;
        return { artifacts: [] };
      },
    });
    const created = firstJob(
      await jsonOf<RenderJobsResponse>(
        await submit(ctx, { seed: "disk-guard", testFixture: true }),
      ),
    );
    const failed = await waitForJob(ctx.store, created.jobId, (job) => job.status === "failed");
    expect(failed.error?.code).toBe("DISK_HEADROOM");
    expect(counter.calls).toBe(0);
  });
});

interface ReceivedWebhook {
  readonly headers: IncomingHttpHeaders;
  readonly body: Buffer;
}

interface WebhookReceiver {
  readonly url: string;
  readonly requests: ReceivedWebhook[];
  readonly close: () => Promise<void>;
}

async function startWebhookReceiver(
  respond: (attempt: number) => number,
): Promise<WebhookReceiver> {
  const requests: ReceivedWebhook[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      requests.push({ headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(respond(requests.length));
      res.end("ok");
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the webhook receiver did not get a TCP address.");
  }
  const close = (): Promise<void> =>
    new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeAllConnections();
    });
  cleanups.push(close);
  return { url: `http://127.0.0.1:${address.port}/hook`, requests, close };
}

describe("A04 signed webhook delivery", () => {
  it("posts a signed success payload verified by a local receiver", async () => {
    const receiver = await startWebhookReceiver(() => 200);
    const secret = "webhook-secret";
    const notifier = createWebhookNotifier({ secret, maxAttempts: 2, baseDelayMs: 5 });
    const ctx = await setup({
      startPool: true,
      pollIntervalMs: 5,
      webhookNotifier: notifier,
    });

    const created = firstJob(
      await jsonOf<RenderJobsResponse>(
        await submit(ctx, { seed: "webhook", webhookUrl: receiver.url, testFixture: true }),
      ),
    );
    await waitForJob(ctx.store, created.jobId, (job) => job.status === "succeeded");
    await notifier.drain();

    expect(receiver.requests).toHaveLength(1);
    const received = receiver.requests[0] as ReceivedWebhook;
    expect(received.headers[WEBHOOK_EVENT_HEADER.toLowerCase()]).toBe("job.succeeded");
    expect(received.headers[WEBHOOK_JOB_ID_HEADER.toLowerCase()]).toBe(created.jobId);
    expect(received.headers[WEBHOOK_SIGNATURE_HEADER.toLowerCase()]).toBe(
      signWebhookPayload(secret, received.body),
    );

    const payload = JSON.parse(received.body.toString("utf8")) as WebhookPayload;
    expect(payload.event).toBe("job.succeeded");
    expect(payload.jobId).toBe(created.jobId);
    expect(payload.status).toBe("succeeded");
    expect(payload.job.artifacts.length).toBeGreaterThan(0);
  });

  it("retries a failing receiver with bounded backoff", async () => {
    const receiver = await startWebhookReceiver((attempt) => (attempt < 3 ? 500 : 200));
    const notifier = createWebhookNotifier({
      secret: "retry-secret",
      maxAttempts: 3,
      baseDelayMs: 1,
    });
    const ctx = await setup({
      startPool: true,
      pollIntervalMs: 5,
      webhookNotifier: notifier,
    });

    const created = firstJob(
      await jsonOf<RenderJobsResponse>(
        await submit(ctx, {
          seed: "webhook-retry",
          webhookUrl: receiver.url,
          testFixture: true,
        }),
      ),
    );
    await waitForJob(ctx.store, created.jobId, (job) => job.status === "succeeded");
    await notifier.drain();

    expect(receiver.requests).toHaveLength(3);
    for (const received of receiver.requests) {
      expect(received.headers[WEBHOOK_SIGNATURE_HEADER.toLowerCase()]).toBe(
        signWebhookPayload("retry-secret", received.body),
      );
    }
  });

  it("lists stored artifacts after a job is archived", async () => {
    const ctx = await setup({ startPool: true, pollIntervalMs: 5 });
    const created = firstJob(
      await jsonOf<RenderJobsResponse>(await submit(ctx, { seed: "artifacts", testFixture: true })),
    );
    await waitForJob(ctx.store, created.jobId, (job) => job.status === "succeeded");

    const response = await get(ctx, `/v1/jobs/${created.jobId}/artifacts`);
    expect(response.status).toBe(200);
    const payload = await jsonOf<RenderArtifactsResponse>(response);
    expect(payload.jobId).toBe(created.jobId);
    expect(payload.artifacts.map((artifact) => artifact.role)).toEqual(["frame", "manifest"]);

    const frame = payload.artifacts[0];
    if (frame === undefined) throw new Error("expected a frame artifact.");
    const stream = await get(ctx, `/v1/jobs/${created.jobId}/artifacts/${frame.name}`);
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toBe("image/png");
    const bytes = new Uint8Array(await stream.arrayBuffer());
    expect(Buffer.from(bytes).equals(Buffer.from(TINY_PNG))).toBe(true);
  });
});
