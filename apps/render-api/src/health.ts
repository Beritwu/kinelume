// M2-01 Headless Render API — `GET /v1/health` probe.
//
// Reports the four facts an operator needs before submitting work: whether the
// local render binary exists, whether the optional media binaries exist,
// whether the data volume has headroom, and how deep the live queue/worker pool
// is. Probes are read-only and never spawn a process.

import { accessSync, constants as fsConstants } from "node:fs";
import { statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { resolveChromeBinary } from "@motion/renderer-native/cdp-client";
import { checkDiskHeadroom } from "@motion/renderer-native/temp-cleanup";

import type { BinaryProbe, HealthReport, WorkerPoolStats } from "./contracts.js";
import type { RenderQueueStore } from "./queue-store.js";

/** Version string advertised by the health endpoint. */
export const RENDER_API_VERSION = "0.0.0";

/** Default minimum free space required before a job may run (64 MiB). */
export const DEFAULT_MIN_FREE_BYTES = 64 * 1024 * 1024;

/** Options for {@link createHealthProbe}. */
export interface HealthProbeOptions {
  readonly store: RenderQueueStore;
  /** Live worker-pool counters. */
  readonly workers: () => WorkerPoolStats;
  /** Directory whose filesystem hosts the CAS/renders. */
  readonly diskDir: string;
  /** Minimum free bytes considered healthy. */
  readonly minFreeBytes: number;
  /** Clock seam. */
  readonly now?: () => number;
  /** Explicit Chrome binary (otherwise resolved from the environment). */
  readonly chromeBinary?: string;
  /** PATH seam for binary discovery. */
  readonly pathEnv?: string;
  /** Home directory seam (Blender's per-user install lives under it). */
  readonly homeDir?: string;
}

/** A health probe function. */
export type HealthProbe = () => Promise<HealthReport>;

function isExecutable(path: string): boolean {
  try {
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(
  name: string,
  pathEnv: string,
  extraCandidates: readonly string[],
): BinaryProbe {
  for (const candidate of extraCandidates) {
    if (candidate.length > 0 && isExecutable(candidate)) {
      return { available: true, path: candidate };
    }
  }
  for (const directory of pathEnv.split(delimiter)) {
    if (directory.length === 0) continue;
    const candidate = join(directory, name);
    if (isExecutable(candidate)) return { available: true, path: candidate };
  }
  return { available: false, path: null };
}

/**
 * Build a read-only health probe bound to one store and worker pool.
 * The returned function is safe to call on every request.
 */
export function createHealthProbe(options: HealthProbeOptions): HealthProbe {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const pathEnv = options.pathEnv ?? process.env["PATH"] ?? "";
  const homeDir = options.homeDir ?? homedir();

  return async (): Promise<HealthReport> => {
    const chromePath = resolveChromeBinary(options.chromeBinary);
    const chrome: BinaryProbe =
      chromePath === null
        ? { available: false, path: null }
        : { available: true, path: chromePath };
    const blender = findOnPath("blender", pathEnv, [join(homeDir, ".local", "bin", "blender")]);
    const ffmpeg = findOnPath("ffmpeg", pathEnv, []);
    const kinocut = findOnPath("kinocut", pathEnv, []);

    let freeBytes = 0;
    try {
      const stats = await statfs(options.diskDir);
      freeBytes = Number(stats.bavail) * Number(stats.bsize);
    } catch {
      freeBytes = 0;
    }
    const diskOk = await checkDiskHeadroom(options.diskDir, options.minFreeBytes);

    return {
      status: chrome.available && diskOk ? "ok" : "degraded",
      service: "render-api",
      version: RENDER_API_VERSION,
      generatedAt: new Date(now()).toISOString(),
      uptimeMs: Math.max(0, now() - startedAt),
      queue: options.store.queueStats(),
      workers: options.workers(),
      binaries: { chrome, blender, ffmpeg, kinocut },
      disk: {
        directory: options.diskDir,
        freeBytes,
        minFreeBytes: options.minFreeBytes,
        ok: diskOk,
      },
    };
  };
}
