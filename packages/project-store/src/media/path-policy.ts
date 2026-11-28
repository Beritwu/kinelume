// FP28-asset-schema-media-cas — I-3 source path policy (ACR-FACTORY-FP28-001 §6.4;
// node document §6 item 4).
//
// A local filesystem source is untrusted input. Before a single byte is read:
//   * the raw path must not contain a `..` segment;
//   * it must not be a URL / scheme (no network fetch — FP32/FP47 territory, I-7);
//   * the source node itself must be a regular file, not a symlink;
//   * `realpath` must equal the lexical path, so a symlink or Windows junction
//     anywhere in the ancestor chain is refused (not merely the leaf);
//   * the realpath must sit under one of the host-supplied allowed roots
//     (prefix lock); with no roots configured, every source is denied;
//   * no path segment may be a sensitive directory (`.ssh`, `.aws`, `.git`, …).
//
// Only the file's basename is surfaced as the recorded `sourceRef`, so a host
// directory layout is never persisted as asset metadata.
import { lstatSync, realpathSync } from "node:fs";
import { basename, isAbsolute, resolve, sep } from "node:path";

import { MediaAssetError } from "./errors.js";

/** Directory names that may never appear in a media source path (I-3). */
export const SENSITIVE_DIRECTORY_NAMES: readonly string[] = Object.freeze([
  ".ssh",
  ".aws",
  ".gnupg",
  ".gpg",
  ".kube",
  ".docker",
  ".azure",
  ".config",
  ".netrc",
  ".git",
]);

/** True when every path segment is a flat token (no separators, not `.` / `..`). */
function hasDotDotSegment(path: string): boolean {
  return path.split(/[\\/]/).some((segment) => segment === "..");
}

/** Case-insensitive path equality on Windows, exact elsewhere. */
function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** True when `child` is `root` itself or sits below it. */
function isWithin(child: string, root: string): boolean {
  const normalizedChild = process.platform === "win32" ? child.toLowerCase() : child;
  const normalizedRoot = process.platform === "win32" ? root.toLowerCase() : root;
  return normalizedChild === normalizedRoot || normalizedChild.startsWith(normalizedRoot + sep);
}

/** The result of resolving a source path against the I-3 policy. */
export interface ResolvedMediaSource {
  /** The canonical absolute path the bytes may be read from. */
  readonly realPath: string;
  /** The recorded source token: the file basename only, never a full path. */
  readonly sourceRef: string;
  readonly sourceType: "local-file";
}

/** Options of {@link resolveMediaSource}. */
export interface SourcePathPolicyOptions {
  /** Host-supplied allowed roots; a source outside all of them is denied. */
  readonly allowedSourceRoots: readonly string[];
  /** Deny sensitive directory names in the path (I-3). Default `true`. */
  readonly denySensitiveDirectories?: boolean;
}

function deny(reason: string, source: string): never {
  throw new MediaAssetError(
    "INGEST_PATH_DENIED",
    `refusing media source ${JSON.stringify(source)}: ${reason} (I-3).`,
  );
}

/**
 * Resolves an untrusted local source path to a canonical, allowed read path or
 * throws `INGEST_PATH_DENIED` / `INGEST_SOURCE_MISSING`. It follows NO symlink:
 * `realpath` equality is required, so a leaf or ancestor link is refused.
 */
export function resolveMediaSource(
  source: string,
  options: SourcePathPolicyOptions,
): ResolvedMediaSource {
  if (typeof source !== "string" || source.length === 0) {
    throw new MediaAssetError("INGEST_INVALID_INPUT", "source must be a non-empty path string.");
  }
  if (source.includes("\u0000")) deny("the path contains a NUL byte", source);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    deny("a URL / scheme is not a local file (no network fetch, I-7)", source);
  }
  if (hasDotDotSegment(source)) deny('the path contains a ".." segment', source);
  if (!isAbsolute(source)) deny("the path is not absolute", source);

  let stats: ReturnType<typeof lstatSync>;
  try {
    stats = lstatSync(source);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new MediaAssetError(
        "INGEST_SOURCE_MISSING",
        `media source ${JSON.stringify(source)} does not exist.`,
      );
    }
    throw error;
  }
  if (stats.isSymbolicLink()) deny("the source is a symbolic link", source);
  if (!stats.isFile()) deny("the source is not a regular file", source);

  const lexical = resolve(source);
  let real: string;
  try {
    real = realpathSync(lexical);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new MediaAssetError(
        "INGEST_SOURCE_MISSING",
        `media source ${JSON.stringify(source)} does not exist.`,
      );
    }
    throw error;
  }
  if (!samePath(real, lexical)) {
    deny("the path traverses a symbolic link or junction (realpath differs)", source);
  }

  const roots = options.allowedSourceRoots;
  if (!Array.isArray(roots) || roots.length === 0) {
    deny("no allowed source roots are configured", source);
  }
  let allowed = false;
  for (const root of roots) {
    let realRoot: string;
    try {
      realRoot = realpathSync(resolve(root));
    } catch {
      continue;
    }
    if (isWithin(real, realRoot)) {
      allowed = true;
      break;
    }
  }
  if (!allowed) deny("the path is outside every allowed source root", source);

  if (options.denySensitiveDirectories !== false) {
    const segments = real.split(/[\\/]/).map((segment) => segment.toLowerCase());
    for (const sensitive of SENSITIVE_DIRECTORY_NAMES) {
      if (segments.includes(sensitive.toLowerCase())) {
        deny(`the path contains the sensitive directory ${sensitive}`, source);
      }
    }
  }

  const sourceRef = basename(real);
  if (sourceRef.length === 0 || sourceRef.length > 255) {
    deny("the file basename is empty or too long", source);
  }
  return { realPath: real, sourceRef, sourceType: "local-file" };
}
