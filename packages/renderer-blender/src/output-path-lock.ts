// M3-01 Blender Cycles Renderer — output path lock.
//
// ARCHITECTURE.md §3 I-7 requires the render filesystem to be limited to a
// dedicated output directory. Every path the Blender adapter asks the engine to
// write is derived here from a canonical output root plus a single, validated
// base name, so a relative path, a literal `..` segment, a symlinked root or an
// absolute escape can never reach Blender's `render.filepath`.

import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { BlenderRendererError } from "./errors.js";

/** A canonical output root every produced path must stay inside. */
export interface LockedOutputDirectory {
  /** `realpath()`-canonicalized absolute root. */
  readonly root: string;
}

function reject(message: string): BlenderRendererError {
  return new BlenderRendererError("BLENDER_OUTPUT_PATH_REJECTED", message);
}

/** True when `candidate` resolves inside `root` (or equals it). */
function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Canonicalize and lock an existing output directory.
 *
 * @throws {BlenderRendererError} code `BLENDER_OUTPUT_PATH_REJECTED` when the
 *   root is relative, missing, not a directory, or a symbolic link.
 */
export function createLockedOutputDirectory(outputRoot: string): LockedOutputDirectory {
  if (outputRoot.includes("\0")) {
    throw reject(`output root must not contain a null byte: ${JSON.stringify(outputRoot)}`);
  }
  if (outputRoot.length === 0 || !isAbsolute(outputRoot)) {
    throw reject(`output root must be a non-empty absolute path: ${JSON.stringify(outputRoot)}`);
  }
  if (outputRoot.split(/[\\/]+/).includes("..")) {
    throw reject(`output root contains a literal ".." segment: ${outputRoot}`);
  }
  if (!existsSync(outputRoot)) {
    throw reject(`output root does not exist: ${outputRoot}`);
  }
  if (lstatSync(outputRoot).isSymbolicLink()) {
    throw reject(`output root is a symbolic link: ${outputRoot}`);
  }
  if (!statSync(outputRoot).isDirectory()) {
    throw reject(`output root is not a directory: ${outputRoot}`);
  }
  return { root: realpathSync(outputRoot) };
}

/** Assert a caller-supplied base name cannot traverse directories. */
function assertSimpleName(name: string): void {
  if (name.includes("\0")) {
    throw reject(`output name must not contain a null byte: ${JSON.stringify(name)}`);
  }
  if (
    name.length === 0 ||
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes(sep)
  ) {
    throw reject(`output name must be a single path segment: ${JSON.stringify(name)}`);
  }
}

/** Resolve a file directly inside the locked root. */
export function resolveLockedFilePath(locked: LockedOutputDirectory, name: string): string {
  assertSimpleName(name);
  const candidate = join(locked.root, name);
  if (!isWithin(locked.root, candidate)) {
    throw reject(`resolved file escapes the output root: ${candidate}`);
  }
  return resolve(candidate);
}

/**
 * Resolve a subdirectory directly inside the locked root.
 *
 * The directory need not exist yet; the caller creates it and can then call
 * {@link assertLockedDirectory} to canonicalize it before writing.
 */
export function resolveLockedSubdirectory(locked: LockedOutputDirectory, name: string): string {
  assertSimpleName(name);
  const candidate = join(locked.root, name);
  if (!isWithin(locked.root, candidate)) {
    throw reject(`resolved directory escapes the output root: ${candidate}`);
  }
  return resolve(candidate);
}

/** Canonicalize an already-created subdirectory and re-check containment. */
export function assertLockedDirectory(locked: LockedOutputDirectory, directory: string): string {
  if (!existsSync(directory)) {
    throw reject(`output directory does not exist: ${directory}`);
  }
  if (lstatSync(directory).isSymbolicLink()) {
    throw reject(`output directory is a symbolic link: ${directory}`);
  }
  const real = realpathSync(directory);
  if (!isWithin(locked.root, real)) {
    throw reject(`output directory escapes the output root: ${real}`);
  }
  return real;
}

/**
 * Reject a pre-existing symbolic link at a file path we are about to write.
 *
 * A missing file is fine (it is created by the render); an existing symlink is
 * never fine, even when it points back inside the locked root, because the link
 * target can be swapped between this check and Blender's write. Uses `lstat` so
 * the link itself is inspected instead of its target.
 *
 * @throws {BlenderRendererError} code `BLENDER_OUTPUT_PATH_REJECTED` when the
 *   path is a symbolic link or cannot be inspected for a reason other than ENOENT.
 */
export async function assertNotSymlinkTarget(path: string): Promise<void> {
  let stats;
  try {
    stats = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw reject(
      `cannot inspect output file ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (stats.isSymbolicLink()) {
    throw reject(`output file is a symbolic link: ${path}`);
  }
}
