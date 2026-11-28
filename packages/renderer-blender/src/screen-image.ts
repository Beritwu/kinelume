// M3-01 Blender Cycles Renderer — `slots.screenImagePath` validation.
//
// `screenImagePath` names an image the Python bridge loads with
// `bpy.data.images.load(...)`, i.e. an arbitrary-file read inside the renderer.
// Both the adapter (fail fast at document construction) and the engine (defence
// in depth for directly-constructed requests) validate it here, so a relative
// path, literal `..` traversal, null byte, symlink, non-regular file or
// non-image extension can never reach Blender. The bridge repeats the same
// checks fail-closed before it touches the filesystem.

import { lstatSync, realpathSync, statSync, type Stats } from "node:fs";
import { extname, isAbsolute, resolve } from "node:path";

import { BlenderRendererError } from "./errors.js";

/** Image extensions the Blender bridge is allowed to load. */
export const SCREEN_IMAGE_EXTENSIONS = [
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".exr",
  ".hdr",
  ".tif",
  ".tiff",
  ".bmp",
] as const;

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function reject(label: string, detail: string): never {
  throw new BlenderRendererError("BLENDER_OUTPUT_PATH_REJECTED", `${label} ${detail}`);
}

/**
 * Validate an image path supplied through `slots.screenImagePath`.
 *
 * The caller keeps the original string; every failure is fail-closed with
 * `BLENDER_OUTPUT_PATH_REJECTED`.
 */
export function assertValidScreenImagePath(value: string, label = "slots.screenImagePath"): void {
  if (value.includes("\0")) {
    reject(label, `must not contain a null byte: ${JSON.stringify(value)}`);
  }
  if (value.length === 0 || !isAbsolute(value)) {
    reject(label, `must be a non-empty absolute path: ${JSON.stringify(value)}`);
  }
  if (value.split(/[\\/]+/).includes("..")) {
    reject(label, `contains a literal ".." segment: ${value}`);
  }

  const extension = extname(value).toLowerCase();
  if (!(SCREEN_IMAGE_EXTENSIONS as readonly string[]).includes(extension)) {
    reject(
      label,
      `must use one of ${SCREEN_IMAGE_EXTENSIONS.join(", ")}, received ${JSON.stringify(extension)}`,
    );
  }

  let linkStats: Stats;
  try {
    linkStats = lstatSync(value);
  } catch (error) {
    return reject(label, `does not exist or cannot be inspected: ${describeError(error)}`);
  }
  if (linkStats.isSymbolicLink()) {
    reject(label, `must not be a symbolic link: ${value}`);
  }

  let real: string;
  try {
    real = realpathSync(value);
  } catch (error) {
    return reject(label, `cannot be resolved: ${describeError(error)}`);
  }
  if (real !== resolve(value)) {
    reject(label, `must not traverse symbolic links: ${value}`);
  }

  let stats: Stats;
  try {
    stats = statSync(real);
  } catch (error) {
    return reject(label, `cannot be inspected: ${describeError(error)}`);
  }
  if (!stats.isFile()) {
    reject(label, `must be a regular file: ${value}`);
  }
}
