// M2-01 Headless Render API — CLI entry point.
//
// Configuration is environment-only (no secrets on the command line):
//   RENDER_API_DATA_DIR           data dir (default ./data/render-api)
//   RENDER_API_HOST               bind host (default 127.0.0.1)
//   RENDER_API_PORT               bind port (default 7331)
//   RENDER_API_TOKEN              bearer token (required for remote bind)
//   RENDER_API_ALLOW_REMOTE_BIND  "1"/"true" opt-in for non-loopback binds
//   RENDER_API_CONCURRENCY        worker pool size (default 2)
//   RENDER_API_MIN_FREE_BYTES     per-job disk headroom (default 64 MiB)
//   RENDER_API_WEBHOOK_SECRET     HMAC secret for completion webhooks
//   RENDER_API_TEMP_DIR           staging-dir parent (default os.tmpdir())
//
// Startup order matters: interrupted jobs are requeued BEFORE the worker pool
// starts, so a crash-restarted process resumes work instead of leaving `running`
// rows behind, and already-durable `succeeded` jobs are never re-rendered.

import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { sweepStaleRenderTempDirs } from "@motion/renderer-native/temp-cleanup";

import { DEFAULT_MIN_FREE_BYTES } from "./health.js";
import { openRenderQueueStore } from "./queue-store.js";
import { createRenderApiServer } from "./server.js";
import { createWebhookNotifier } from "./webhook.js";
import { createRenderWorkerPool, RENDER_API_TEMP_PREFIX } from "./worker-pool.js";

/** Crash leftovers older than this are removed at startup (24 h). */
const STALE_TEMP_AGE_MS = 24 * 60 * 60 * 1000;

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer, got ${JSON.stringify(raw)}.`);
  }
  return value;
}

function envFlag(name: string): boolean {
  const raw = process.env[name];
  if (raw === undefined) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

async function main(): Promise<void> {
  const dataDir = resolve(
    process.env["RENDER_API_DATA_DIR"] ?? join(process.cwd(), "data", "render-api"),
  );
  const host = process.env["RENDER_API_HOST"] ?? "127.0.0.1";
  const port = envInt("RENDER_API_PORT", 7331);
  const concurrency = envInt("RENDER_API_CONCURRENCY", 2);
  const minFreeBytes = envInt("RENDER_API_MIN_FREE_BYTES", DEFAULT_MIN_FREE_BYTES);
  const bearerToken = process.env["RENDER_API_TOKEN"] ?? "";
  const allowRemoteBind = envFlag("RENDER_API_ALLOW_REMOTE_BIND");
  const webhookSecret = process.env["RENDER_API_WEBHOOK_SECRET"] ?? "";
  const tempBaseDir = process.env["RENDER_API_TEMP_DIR"] ?? tmpdir();

  const store = openRenderQueueStore({ dataDir });
  const recovered = store.requeueInterruptedJobs();
  // Remove staging directories a previous crashed process could not clean up.
  const swept = await sweepStaleRenderTempDirs(tempBaseDir, STALE_TEMP_AGE_MS, {
    prefix: RENDER_API_TEMP_PREFIX,
  });
  const webhookNotifier = createWebhookNotifier({ secret: webhookSecret });
  const pool = createRenderWorkerPool({
    store,
    concurrency,
    diskDir: dataDir,
    minFreeBytes,
    webhookNotifier,
    native: { tempBaseDir },
    blender: { tempBaseDir },
    onError: (error: unknown) => {
      console.error("[render-api] worker error:", error);
    },
  });
  const server = createRenderApiServer({
    store,
    host,
    port,
    bearerToken,
    allowRemoteBind,
    minFreeBytes,
    diskDir: dataDir,
    workers: () => pool.stats(),
  });

  const address = await server.start();
  pool.start();
  console.log(
    `[render-api] listening on ${address.url} (data: ${dataDir}, concurrency: ${concurrency}, ` +
      `recovered: ${recovered}, swept: ${swept.removed.length})`,
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[render-api] received ${signal}; draining...`);
    await server.stop();
    await pool.stop();
    await webhookNotifier.drain();
    store.close();
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error("[render-api] fatal:", error);
  process.exitCode = 1;
});
