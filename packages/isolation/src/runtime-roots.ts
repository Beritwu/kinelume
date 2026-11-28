// FP30-FIX-01-runtime-roots — host-configured decoder runtime roots.
//
// A corrective extension of FP30 (ACR-FACTORY-FP29-002 §6 option A). FP30's
// helper granted the AppContainer read+execute only on the payload's own
// directory and read on the staged input; an interpreted decoder (kinocut's
// Python venv plus its base interpreter) lives outside that directory and so
// could not start. `runtimeRoots` is a HOST-supplied list of absolute
// directories the sandbox additionally grants the container read+execute on —
// NEVER write. It is never caller-, job- or model-supplied: it is bound at
// `createIsolationHost` time from host configuration and is not part of any job,
// params, or `runIsolated` argument (I-1/I-2/I-14).
//
// The list is validated fail-closed before anything runs:
//   * the list is empty by default (empty reproduces the exact pre-fix behavior);
//   * each entry must be an absolute path;
//   * each entry must exist and be a real directory;
//   * the canonical path must equal the declared path: a symbolic link or
//     directory junction anywhere in the chain (an escape) is refused;
//   * a drive root (`C:\`) or a system directory (`%SystemRoot%`,
//     `%ProgramFiles%`, `%ProgramData%`, …) is refused;
//   * an entry may not overlap (be, contain, or live inside) the sandbox staging
//     tree;
//   * the count and the total on-disk size are capped.
// Any violation throws `ISOLATION_RUNTIME_ROOT_INVALID`; nothing is granted and
// nothing executes.
import { readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, parse, relative, resolve, sep } from "node:path";

import { IsolationError } from "./errors.js";

/** Default maximum number of decoder runtime roots (host-configurable). */
export const DEFAULT_MAX_RUNTIME_ROOTS = 16;
/** Default total on-disk size cap across all runtime roots (8 GiB). */
export const DEFAULT_MAX_RUNTIME_ROOTS_BYTES = 8 * 1024 * 1024 * 1024;

/** Options for {@link validateRuntimeRoots}. */
export interface ValidateRuntimeRootsOptions {
  /** The sandbox staging root; runtime roots may not overlap it. */
  readonly stagingRoot: string;
  readonly maxRoots?: number;
  readonly maxTotalBytes?: number;
}

function invariant(message: string): never {
  throw new IsolationError("ISOLATION_RUNTIME_ROOT_INVALID", message);
}

/** The Windows system directories a runtime root may not be or live inside. */
function systemDirectories(): string[] {
  const env = process.env;
  const names = ["SystemRoot", "windir", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "ProgramW6432"];
  const dirs: string[] = [];
  for (const name of names) {
    const value = env[name];
    if (typeof value === "string" && value.length > 0) dirs.push(resolve(value));
  }
  return dirs;
}

/** Case-insensitive comparison helper (Windows paths). */
function normalizePath(value: string): string {
  const absolute = resolve(value);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

/** True when `inner` is `outer` or is contained by it. */
function isWithin(inner: string, outer: string): boolean {
  const a = normalizePath(inner);
  const b = normalizePath(outer);
  if (a === b) return true;
  return a.startsWith(b.endsWith(sep) ? b : b + sep);
}

/** Bounded recursive size; throws once `cap` is exceeded (so huge trees do not hang). */
function boundedSize(path: string, cap: number): number {
  let total = 0;
  const walk = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = resolve(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        try {
          total += statSync(full).size;
        } catch {
          // a file that vanished mid-walk does not count
        }
      }
      if (total > cap) return;
    }
  };
  walk(path);
  return total;
}

/**
 * Validate and canonicalize the host-configured decoder runtime roots.
 *
 * @returns the accepted roots as absolute paths, in input order.
 * @throws IsolationError(`ISOLATION_RUNTIME_ROOT_INVALID`) on any violation.
 */
export function validateRuntimeRoots(
  roots: readonly string[] | undefined,
  options: ValidateRuntimeRootsOptions,
): readonly string[] {
  const list = roots ?? [];
  if (!Array.isArray(list)) {
    invariant("runtimeRoots must be an array of absolute directory paths.");
  }
  const maxRoots = options.maxRoots ?? DEFAULT_MAX_RUNTIME_ROOTS;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_RUNTIME_ROOTS_BYTES;
  if (list.length > maxRoots) {
    invariant(`runtimeRoots declares ${list.length} roots, over the ${maxRoots} ceiling.`);
  }

  const stagingRoot = resolve(options.stagingRoot);
  const system = systemDirectories();
  const accepted: string[] = [];
  let totalBytes = 0;

  for (const entry of list) {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      invariant("a runtimeRoot must be a non-empty string path.");
    }
    const declared = resolve(entry);
    if (!isAbsolute(entry)) {
      invariant(`runtimeRoot ${JSON.stringify(entry)} is not an absolute path.`);
    }
    let stats;
    try {
      stats = statSync(declared);
    } catch {
      invariant(`runtimeRoot ${JSON.stringify(declared)} does not exist.`);
    }
    if (!stats.isDirectory()) {
      invariant(`runtimeRoot ${JSON.stringify(declared)} is not a directory.`);
    }
    // Canonicalization: a symbolic link or junction in the chain would make the
    // canonical path differ from the declared one ("escape").
    let canonical: string;
    try {
      canonical = realpathSync.native(declared);
    } catch {
      invariant(`runtimeRoot ${JSON.stringify(declared)} could not be canonicalized.`);
    }
    if (normalizePath(canonical) !== normalizePath(declared)) {
      invariant(
        `runtimeRoot ${JSON.stringify(declared)} resolves through a symbolic link or junction to ` +
          `${JSON.stringify(canonical)}; refusing a link-escaped runtime root.`,
      );
    }
    // A drive root (`C:\`) or a UNC share root is refused.
    if (normalizePath(declared) === normalizePath(parse(declared).root)) {
      invariant(`runtimeRoot ${JSON.stringify(declared)} is a volume root, which is never granted.`);
    }
    for (const sys of system) {
      if (isWithin(declared, sys)) {
        invariant(
          `runtimeRoot ${JSON.stringify(declared)} is inside the system directory ` +
            `${JSON.stringify(sys)}, which is never granted.`,
        );
      }
    }
    if (isWithin(declared, stagingRoot) || isWithin(stagingRoot, declared)) {
      invariant(
        `runtimeRoot ${JSON.stringify(declared)} overlaps the sandbox staging tree ` +
          `${JSON.stringify(stagingRoot)}.`,
      );
    }
    totalBytes += boundedSize(declared, maxTotalBytes - totalBytes + 1);
    if (totalBytes > maxTotalBytes) {
      invariant(
        `runtimeRoots exceed the ${maxTotalBytes}-byte total size ceiling ` +
          `(at least ${totalBytes} bytes).`,
      );
    }
    accepted.push(declared);
  }
  return accepted;
}

/**
 * Assert a run's concrete sandbox directories do not overlap any accepted
 * runtime root (defense in depth; the roots are host-fixed, but the per-run
 * directories are freshly created).
 */
export function assertRuntimeRootsClear(
  roots: readonly string[],
  sandboxDirs: readonly string[],
): void {
  for (const root of roots) {
    for (const dir of sandboxDirs) {
      if (isWithin(root, dir) || isWithin(dir, root)) {
        invariant(
          `runtimeRoot ${JSON.stringify(root)} overlaps the per-run sandbox directory ` +
            `${JSON.stringify(dir)}.`,
        );
      }
    }
  }
}

/** True when `child` is inside `parent` (used by tests/diagnostics). */
export function isPathWithin(child: string, parent: string): boolean {
  return isWithin(child, parent);
}

/** Relative path helper re-exported for diagnostics. */
export function relativeToRoot(root: string, target: string): string {
  return relative(root, target);
}
