// M2-01 Headless Render API — `node:http` REST surface.
//
// Security posture (fail closed):
//   - binds `127.0.0.1` by default; a non-loopback host is refused unless
//     `allowRemoteBind: true` AND a non-empty bearer token is configured;
//   - bearer comparison is constant-time (`crypto.timingSafeEqual` over
//     SHA-256 digests, so token length cannot be probed);
//   - request bodies are bounded (2 MiB by default);
//   - artifact URLs are validated flat names resolved through the database,
//     never joined into a filesystem path, and the CAS read is re-hashed.
//
// Endpoints:
//   GET    /v1/health
//   POST   /v1/jobs
//   GET    /v1/jobs
//   GET    /v1/jobs/:jobId
//   POST   /v1/jobs/:jobId/cancel
//   POST   /v1/jobs/:jobId/retry
//   GET    /v1/jobs/:jobId/artifacts
//   GET    /v1/jobs/:jobId/artifacts/:name

import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import {
  RenderApiError,
  buildJobSpecs,
  computeRequestFingerprint,
  isRenderJobStatus,
  parseRenderJobRequest,
  type RenderApiErrorCode,
  type RenderJobStatus,
  type WorkerPoolStats,
} from "./contracts.js";
import { createHealthProbe, DEFAULT_MIN_FREE_BYTES, type HealthProbe } from "./health.js";
import { ARTIFACT_NAME_PATTERN, type RenderQueueStore } from "./queue-store.js";
import { assertAudioInputFiles } from "./video-export.js";

/** Default bind host (loopback only, per the local-first posture). */
export const DEFAULT_RENDER_API_HOST = "127.0.0.1";

/** Default HTTP body ceiling. */
export const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;

/** Longest accepted `batchId` query value. */
const BATCH_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Longest accepted job id. */
const JOB_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Options for {@link createRenderApiServer}. */
export interface RenderApiServerOptions {
  readonly store: RenderQueueStore;
  /** Bind host; defaults to `127.0.0.1`. */
  readonly host?: string;
  /** Bind port; defaults to `0` (ephemeral). */
  readonly port?: number;
  /** Require `Authorization: Bearer <token>` on every route when non-empty. */
  readonly bearerToken?: string;
  /** Explicit opt-in required to bind a non-loopback host. */
  readonly allowRemoteBind?: boolean;
  /** Maximum accepted request body; defaults to 2 MiB. */
  readonly maxBodyBytes?: number;
  /** Live worker counters; defaults to a static zeroed snapshot. */
  readonly workers?: () => WorkerPoolStats;
  /** Health probe; defaults to the real binary/disk/queue probe. */
  readonly health?: HealthProbe;
  /** Disk directory for the default health probe; defaults to the store dir. */
  readonly diskDir?: string;
  /** Minimum free bytes for the default health probe. */
  readonly minFreeBytes?: number;
  /** Clock seam. */
  readonly now?: () => number;
}

/** A started (or startable) render API server. */
export interface RenderApiServer {
  readonly server: Server;
  start(): Promise<{ readonly host: string; readonly port: number; readonly url: string }>;
  stop(): Promise<void>;
}

/** True for the loopback hosts this service accepts without an explicit opt-in. */
export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  if (normalized === "localhost" || normalized === "::1" || normalized === "[::1]") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized);
}

/** Constant-time string comparison over fixed-length digests. */
export function timingSafeEqualString(a: string, b: string): boolean {
  const left = createHash("sha256").update(a, "utf8").digest();
  const right = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(left, right);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(payload.byteLength),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(payload);
}

function sendError(res: ServerResponse, error: unknown): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (error instanceof RenderApiError) {
    sendJson(res, error.httpStatus, {
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    });
    return;
  }
  sendJson(res, 500, {
    error: { code: "INTERNAL" satisfies RenderApiErrorCode, message: "internal server error" },
  });
}

function badRequest(message: string): never {
  throw new RenderApiError("BAD_REQUEST", 400, message);
}

function notFound(message: string): never {
  throw new RenderApiError("NOT_FOUND", 404, message);
}

function methodNotAllowed(method: string): never {
  throw new RenderApiError("METHOD_NOT_ALLOWED", 405, `method ${method} is not allowed here.`);
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buffer.byteLength;
    if (total > maxBytes) {
      throw new RenderApiError(
        "PAYLOAD_TOO_LARGE",
        413,
        `request body exceeds the ${maxBytes} byte limit.`,
      );
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function readIdempotencyKey(req: IncomingMessage): string | null {
  const raw = req.headers["idempotency-key"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > 256) {
    badRequest('"Idempotency-Key" must be at most 256 characters.');
  }
  return trimmed;
}

function assertJsonContentType(req: IncomingMessage): void {
  const raw = req.headers["content-type"];
  if (typeof raw !== "string" || raw.length === 0) return;
  const mediaType = raw.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new RenderApiError(
      "UNSUPPORTED_MEDIA_TYPE",
      415,
      `expected Content-Type application/json, received ${JSON.stringify(raw)}.`,
    );
  }
}

function contentTypeForArtifact(name: string): string {
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".mp4")) return "video/mp4";
  if (name.endsWith(".json")) return "application/json; charset=utf-8";
  if (name.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

function urlHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/**
 * Build the HTTP server. Host/token policy is validated immediately, so a
 * misconfigured remote bind fails at construction rather than at listen time.
 */
export function createRenderApiServer(options: RenderApiServerOptions): RenderApiServer {
  const store = options.store;
  const host = options.host ?? DEFAULT_RENDER_API_HOST;
  const configuredPort = options.port ?? 0;
  const bearerToken = (options.bearerToken ?? "").trim();
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const workers =
    options.workers ?? ((): WorkerPoolStats => ({ concurrency: 0, busy: 0, idle: 0 }));
  const health =
    options.health ??
    createHealthProbe({
      store,
      workers,
      diskDir: options.diskDir ?? store.dataDir,
      minFreeBytes: options.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES,
      ...(options.now === undefined ? {} : { now: options.now }),
    });

  if (!isLoopbackHost(host)) {
    if (options.allowRemoteBind !== true) {
      throw new RenderApiError(
        "INVALID_HOST",
        400,
        `refusing to bind non-loopback host ${JSON.stringify(host)} without allowRemoteBind: true.`,
      );
    }
    if (bearerToken.length === 0) {
      throw new RenderApiError(
        "INVALID_HOST",
        400,
        `refusing to bind non-loopback host ${JSON.stringify(host)} without a non-empty bearerToken.`,
      );
    }
  }

  function authorized(req: IncomingMessage): boolean {
    if (bearerToken.length === 0) return true;
    const header = req.headers.authorization;
    if (typeof header !== "string") return false;
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    const provided = match?.[1]?.trim();
    if (provided === undefined || provided.length === 0) return false;
    return timingSafeEqualString(provided, bearerToken);
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;

    if (path === "/v1/health") {
      if (method !== "GET") methodNotAllowed(method);
      sendJson(res, 200, await health());
      return;
    }

    if (path === "/v1/jobs") {
      if (method === "GET") {
        const rawStatus = url.searchParams.get("status");
        if (rawStatus !== null && !isRenderJobStatus(rawStatus)) {
          badRequest(`unknown job status ${JSON.stringify(rawStatus)}.`);
        }
        const batchId = url.searchParams.get("batchId");
        if (batchId !== null && !BATCH_ID_PATTERN.test(batchId)) {
          badRequest('"batchId" is not a valid batch identifier.');
        }
        const rawLimit = url.searchParams.get("limit");
        let limit = 100;
        if (rawLimit !== null) {
          const parsed = Number(rawLimit);
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
            badRequest('"limit" must be an integer between 1 and 500.');
          }
          limit = parsed;
        }
        const status: RenderJobStatus | undefined = isRenderJobStatus(rawStatus)
          ? rawStatus
          : undefined;
        const jobs = store.listJobs({
          ...(status === undefined ? {} : { status }),
          ...(batchId === null ? {} : { batchId }),
          limit,
        });
        sendJson(res, 200, {
          jobs,
          batch: batchId === null ? null : store.getBatch(batchId),
        });
        return;
      }
      if (method === "POST") {
        assertJsonContentType(req);
        const body = await readBody(req, maxBodyBytes);
        if (body.byteLength === 0) badRequest("the request body is empty.");
        let parsed: unknown;
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {
          badRequest("the request body is not valid JSON.");
        }
        const normalized = parseRenderJobRequest(parsed);
        // Fail closed before a job exists: every audio input must be an absolute
        // regular file (never a symlink). The worker re-checks before encoding.
        assertAudioInputFiles(normalized.audio);
        const result = store.createBatch({
          specs: buildJobSpecs(normalized),
          idempotencyKey: readIdempotencyKey(req),
          requestFingerprint: computeRequestFingerprint(normalized),
        });
        const batch = store.getBatch(result.batchId);
        if (batch === null) {
          throw new RenderApiError("INTERNAL", 500, "the created batch vanished.");
        }
        sendJson(res, result.idempotentHit ? 200 : 201, {
          batchId: result.batchId,
          batch,
          idempotentHit: result.idempotentHit,
          jobs: result.jobs,
        });
        return;
      }
      methodNotAllowed(method);
    }

    const jobMatch = /^\/v1\/jobs\/([^/]+)$/.exec(path);
    if (jobMatch !== null) {
      if (method !== "GET") methodNotAllowed(method);
      const jobId = jobMatch[1] as string;
      if (!JOB_ID_PATTERN.test(jobId)) notFound(`no render job ${JSON.stringify(jobId)} exists.`);
      const job = store.getJob(jobId);
      if (job === null) notFound(`no render job ${JSON.stringify(jobId)} exists.`);
      sendJson(res, 200, { job, batch: store.getBatch(job.batchId) });
      return;
    }

    const cancelMatch = /^\/v1\/jobs\/([^/]+)\/cancel$/.exec(path);
    if (cancelMatch !== null) {
      if (method !== "POST") methodNotAllowed(method);
      const jobId = cancelMatch[1] as string;
      if (!JOB_ID_PATTERN.test(jobId)) notFound(`no render job ${JSON.stringify(jobId)} exists.`);
      req.resume();
      sendJson(res, 200, { job: store.cancelJob(jobId) });
      return;
    }

    const retryMatch = /^\/v1\/jobs\/([^/]+)\/retry$/.exec(path);
    if (retryMatch !== null) {
      if (method !== "POST") methodNotAllowed(method);
      const jobId = retryMatch[1] as string;
      if (!JOB_ID_PATTERN.test(jobId)) notFound(`no render job ${JSON.stringify(jobId)} exists.`);
      req.resume();
      sendJson(res, 200, { job: store.retryJob(jobId) });
      return;
    }

    const artifactsMatch = /^\/v1\/jobs\/([^/]+)\/artifacts$/.exec(path);
    if (artifactsMatch !== null) {
      if (method !== "GET") methodNotAllowed(method);
      const jobId = artifactsMatch[1] as string;
      if (!JOB_ID_PATTERN.test(jobId)) notFound(`no render job ${JSON.stringify(jobId)} exists.`);
      const job = store.getJob(jobId);
      if (job === null) notFound(`no render job ${JSON.stringify(jobId)} exists.`);
      sendJson(res, 200, { jobId, artifacts: job.artifacts });
      return;
    }

    const artifactMatch = /^\/v1\/jobs\/([^/]+)\/artifacts\/([^/]+)$/.exec(path);
    if (artifactMatch !== null) {
      if (method !== "GET") methodNotAllowed(method);
      const jobId = artifactMatch[1] as string;
      const name = artifactMatch[2] as string;
      if (!JOB_ID_PATTERN.test(jobId) || !ARTIFACT_NAME_PATTERN.test(name) || name.includes("..")) {
        notFound("no such artifact.");
      }
      // The database lookup is by exact (jobId, name); the CAS path is derived
      // from the stored content hash, so a caller-supplied name can never
      // traverse the filesystem.
      const artifact = store.readArtifact(jobId, name);
      if (artifact === null) notFound("no such artifact.");
      const payload = Buffer.from(artifact.bytes);
      res.writeHead(200, {
        "Content-Type": contentTypeForArtifact(artifact.record.name),
        "Content-Length": String(payload.byteLength),
        "Cache-Control": "public, max-age=31536000, immutable",
        ETag: `"${artifact.record.contentHash}"`,
        "X-Content-Type-Options": "nosniff",
      });
      res.end(payload);
      return;
    }

    notFound(`no route for ${method} ${path}.`);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (!authorized(req)) {
        res.setHeader("WWW-Authenticate", 'Bearer realm="render-api"');
        sendJson(res, 401, {
          error: {
            code: "UNAUTHORIZED" satisfies RenderApiErrorCode,
            message: "missing or invalid bearer token.",
          },
        });
        return;
      }
      await route(req, res);
    } catch (error) {
      sendError(res, error);
    }
  }

  const server = createServer((req, res) => {
    void handle(req, res).catch((error: unknown) => {
      sendError(res, error);
    });
  });

  let started = false;
  let stopped = false;

  return {
    server,
    start: async () => {
      if (started) throw new Error("the render API server is already started.");
      if (stopped) throw new Error("the render API server has been stopped.");
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = (): void => {
          server.off("error", onError);
          resolve();
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(configuredPort, host);
      });
      started = true;
      const address = server.address() as AddressInfo | string | null;
      if (address === null || typeof address === "string") {
        throw new Error("the render API server did not expose a TCP address.");
      }
      return {
        host,
        port: address.port,
        url: `http://${urlHost(host)}:${address.port}`,
      };
    },
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) reject(error);
          else resolve();
        });
        server.closeIdleConnections();
        server.closeAllConnections();
      });
    },
  };
}
