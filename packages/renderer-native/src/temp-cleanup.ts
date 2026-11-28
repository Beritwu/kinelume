// M1-01 Native Chrome CDP Renderer — temp/cache lifecycle helpers.
//
// Every capture creates short-lived state (a Chrome `--user-data-dir`, and any
// caller-owned staging directory). None of it may survive a render, including a
// render that throws: that is acceptance criterion A06. This module provides
// the `try/finally` wrapper, a stale-directory sweep for crash leftovers, and a
// disk-headroom guard so a full disk fails before Chrome does.

import type { Dirent } from "node:fs";
import { mkdtemp, readdir, rm, stat, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { NativeTempCleanupReport } from "./contracts.js";

/** Prefix every temp directory this package creates, so sweeps never touch strangers. */
export const NATIVE_TEMP_PREFIX = "motion-native-";

/**
 * Recursively remove `path` and return a structured cleanup report.
 *
 * Never throws: removal failure is reported (a crashed render must not be
 * masked by a cleanup error), but the path is no longer considered present.
 */
export async function removeTempDir(path: string): Promise<NativeTempCleanupReport> {
  try {
    // Chrome can still be flushing its profile as the parent process exits, so
    // a recursive delete can race a just-recreated file. Node retries these
    // transient ENOTEMPTY/EBUSY cases when maxRetries is set.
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
  readonly onCleanup?: (report: NativeTempCleanupReport) => void;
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
 * {@link NATIVE_TEMP_PREFIX} (or `options.prefix`) and whose mtime is older than
 * `maxAgeMs` are removed. Regular files and fresh directories are untouched.
 */
export async function sweepStaleRenderTempDirs(
  rootDir: string,
  maxAgeMs: number,
  options: SweepStaleTempOptions = {},
): Promise<NativeTempCleanupReport> {
  const prefix = options.prefix ?? NATIVE_TEMP_PREFIX;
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

/**
 * Return true when `dir` has at least `minFreeBytes` of unprivileged free space.
 *
 * Uses `statfs` (Node 22) so the answer reflects the filesystem hosting the
 * render output, not an unrelated volume. A stat failure is a `false` (fail
 * closed): a render must not start when free space cannot even be measured.
 */
export async function checkDiskHeadroom(dir: string, minFreeBytes: number): Promise<boolean> {
  try {
    const stats = await statfs(dir);
    const freeBytes = stats.bavail * stats.bsize;
    return freeBytes >= minFreeBytes;
  } catch {
    return false;
  }
}
