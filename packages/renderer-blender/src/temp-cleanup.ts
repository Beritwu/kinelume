// M3-01 Blender Cycles Renderer — temp/cache lifecycle helpers.
//
// Every Blender invocation creates short-lived state (a frozen job JSON and any
// Blender scratch files). None of it may survive a render, including a render
// that throws: that is acceptance criterion A03/A06. This module provides the
// `try/finally` wrapper (always cleaned) plus a stale-directory sweep for crash
// leftovers.

import type { Dirent } from "node:fs";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BlenderTempCleanupReport } from "./contracts.js";

/** Prefix every temp directory this package creates, so sweeps never touch strangers. */
export const BLENDER_TEMP_PREFIX = "motion-blender-";

/**
 * Recursively remove `path` and return a structured cleanup report.
 *
 * Never throws: removal failure is reported (a crashed render must not be
 * masked by a cleanup error), but the path is no longer considered present.
 */
export async function removeTempDir(path: string): Promise<BlenderTempCleanupReport> {
  try {
    await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return { removed: [path], failed: [], complete: true };
  } catch (error) {
    return {
      removed: [],
      failed: [{ path, message: error instanceof Error ? error.message : String(error) }],
      complete: false,
    };
  }
}

/** Options for {@link withTempRenderDir}. */
export interface WithTempRenderDirOptions {
  /** Parent directory for the new temp dir; defaults to `os.tmpdir()`. */
  readonly baseDir?: string;
  /** Called with the cleanup report after `fn` settles (success or failure). */
  readonly onCleanup?: (report: BlenderTempCleanupReport) => void;
}

/**
 * Create a unique temp directory, run `fn`, and ALWAYS remove it.
 *
 * The removal runs in `finally`, so it happens on success, on a thrown error,
 * and on an async rejection. The original error (if any) is re-thrown unchanged
 * after cleanup.
 */
export async function withTempRenderDir<T>(
  prefix: string,
  fn: (dir: string) => Promise<T>,
  options: WithTempRenderDirOptions = {},
): Promise<T> {
  const parent = options.baseDir ?? tmpdir();
  const dir = await mkdtemp(join(parent, prefix));
  try {
    return await fn(dir);
  } finally {
    const report = await removeTempDir(dir);
    options.onCleanup?.(report);
  }
}

/** Options for {@link sweepStaleRenderTempDirs}. */
export interface SweepStaleTempOptions {
  /** Only directories whose basename starts with this prefix are considered. */
  readonly prefix?: string;
  /** Clock seam for deterministic tests. */
  readonly now?: () => number;
}

/**
 * Remove stale temp directories left behind by a crashed process.
 *
 * Only directories under `rootDir` whose basename starts with
 * {@link BLENDER_TEMP_PREFIX} (or `options.prefix`) and whose mtime is older than
 * `maxAgeMs` are removed. Regular files and fresh directories are untouched.
 */
export async function sweepStaleRenderTempDirs(
  rootDir: string,
  maxAgeMs: number,
  options: SweepStaleTempOptions = {},
): Promise<BlenderTempCleanupReport> {
  const prefix = options.prefix ?? BLENDER_TEMP_PREFIX;
  const now = options.now ?? Date.now;
  const removed: string[] = [];
  const failed: { path: string; message: string }[] = [];

  let entries: Dirent[];
  try {
    entries = await readdir(rootDir, { withFileTypes: true });
  } catch (error) {
    return {
      removed,
      failed: [{ path: rootDir, message: error instanceof Error ? error.message : String(error) }],
      complete: false,
    };
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const path = join(rootDir, entry.name);
    try {
      const info = await stat(path);
      if (now() - info.mtimeMs <= maxAgeMs) continue;
      const report = await removeTempDir(path);
      removed.push(...report.removed);
      failed.push(...report.failed);
    } catch (error) {
      failed.push({ path, message: error instanceof Error ? error.message : String(error) });
    }
  }

  return { removed, failed, complete: failed.length === 0 };
}
