// FP28-asset-schema-media-cas — verified-copy materializer (ACR-FACTORY-FP28-001
// §6.6; node document §6 item 6).
//
// `materializeAsset(assetRef, workspace)` places an ALREADY admitted asset into a
// render workspace by a VERIFIED COPY: it re-reads the CAS bytes (re-hashing on
// read, so on-disk tampering fails closed), re-hashes again before and after the
// copy, and writes the target ATOMICALLY inside the workspace only. A renderer
// therefore never reads the CAS tree directly and never receives a network URL
// (I-7). A ref that is not an admitted asset of the project is refused.
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";

import type { ProjectStoreConnection } from "../connection.js";
import {
  CasByteStoreError,
  computeContentHash,
  createCasByteStore,
} from "../cas/byte-store.js";
import { isCasHash } from "../cas/hash.js";
import { MediaAssetError } from "./errors.js";
import { readAsset } from "./store.js";

/** MIME to file extension for a materialized copy's default name. */
const MIME_EXTENSION: Readonly<Record<string, string>> = Object.freeze({
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "video/mp4": ".mp4",
  "audio/mpeg": ".mp3",
  "audio/ogg": ".ogg",
  "audio/wav": ".wav",
  "font/woff": ".woff",
  "font/woff2": ".woff2",
  "font/ttf": ".ttf",
  "font/otf": ".otf",
  "application/x-blender": ".blend",
  "application/vnd.lottie+json": ".json",
  "application/json": ".json",
  "application/xml": ".xml",
  "text/csv": ".csv",
});

/** Request of {@link materializeAsset}. */
export interface MaterializeAssetRequest {
  readonly projectId: string;
  /** The `sha256:` ref of an admitted asset of `projectId`. */
  readonly assetRef: string;
  /** An existing, real directory the copy is written into. */
  readonly workspace: string;
  /** Optional flat filename; defaults to `<digest><ext-from-mime>`. */
  readonly fileName?: string;
}

/** Options of {@link materializeAsset}. */
export interface MaterializeAssetOptions {
  /** Host-supplied allowed workspace roots; when given, the workspace must sit under one. */
  readonly allowedWorkspaceRoots?: readonly string[];
}

/** The materialized copy: a path INSIDE the workspace, plus its verified ref. */
export interface MaterializedAsset {
  readonly path: string;
  readonly ref: string;
  readonly sizeBytes: number;
  readonly mediaType: string | null;
}

function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function isWithin(child: string, root: string): boolean {
  const c = process.platform === "win32" ? child.toLowerCase() : child;
  const r = process.platform === "win32" ? root.toLowerCase() : root;
  return c === r || c.startsWith(r + sep);
}

function extensionFor(mediaType: string | null): string {
  return mediaType === null ? ".bin" : (MIME_EXTENSION[mediaType] ?? ".bin");
}

function assertFlatFileName(name: string): void {
  if (
    name.length === 0 ||
    name.length > 255 ||
    name === "." ||
    name === ".." ||
    /[\\/]/.test(name) ||
    isAbsolute(name)
  ) {
    throw new MediaAssetError(
      "MATERIALIZE_PATH_DENIED",
      `fileName ${JSON.stringify(name)} must be a flat filename (no separators, not "." or "..").`,
    );
  }
}

function mapReadError(error: unknown): MediaAssetError | null {
  if (!(error instanceof CasByteStoreError)) return null;
  switch (error.code) {
    case "hash-mismatch":
      return new MediaAssetError("MATERIALIZE_HASH_MISMATCH", error.message);
    case "unsafe":
      return new MediaAssetError("MATERIALIZE_PATH_DENIED", error.message);
    case "not-found":
    case "invalid-hash":
      return new MediaAssetError("MATERIALIZE_NOT_ADMITTED", error.message);
  }
}

/**
 * Resolves the workspace to a canonical real directory or throws
 * `MATERIALIZE_PATH_DENIED`. No symlink or junction is followed.
 */
function resolveWorkspace(
  workspace: string,
  allowedWorkspaceRoots: readonly string[] | undefined,
): string {
  if (typeof workspace !== "string" || workspace.length === 0) {
    throw new MediaAssetError("MATERIALIZE_PATH_DENIED", "workspace must be a non-empty path.");
  }
  let stats: ReturnType<typeof lstatSync>;
  try {
    stats = lstatSync(workspace);
  } catch {
    throw new MediaAssetError(
      "MATERIALIZE_PATH_DENIED",
      `workspace ${JSON.stringify(workspace)} does not exist.`,
    );
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new MediaAssetError(
      "MATERIALIZE_PATH_DENIED",
      `workspace ${JSON.stringify(workspace)} is a symlink or not a directory.`,
    );
  }
  const lexical = resolve(workspace);
  let real: string;
  try {
    real = realpathSync(lexical);
  } catch {
    throw new MediaAssetError(
      "MATERIALIZE_PATH_DENIED",
      `workspace ${JSON.stringify(workspace)} cannot be resolved.`,
    );
  }
  if (!samePath(real, lexical)) {
    throw new MediaAssetError(
      "MATERIALIZE_PATH_DENIED",
      `workspace ${JSON.stringify(workspace)} traverses a symlink or junction.`,
    );
  }
  if (Array.isArray(allowedWorkspaceRoots) && allowedWorkspaceRoots.length > 0) {
    let allowed = false;
    for (const root of allowedWorkspaceRoots) {
      try {
        if (isWithin(real, realpathSync(resolve(root)))) {
          allowed = true;
          break;
        }
      } catch {
        continue;
      }
    }
    if (!allowed) {
      throw new MediaAssetError(
        "MATERIALIZE_PATH_DENIED",
        `workspace ${JSON.stringify(workspace)} is outside every allowed workspace root.`,
      );
    }
  }
  return real;
}

/**
 * Copies an admitted asset's verified bytes into `workspace`. The bytes are
 * re-read and re-hashed (tamper -> `MATERIALIZE_HASH_MISMATCH`), the target stays
 * inside the workspace, and the written copy is re-hashed before it is returned.
 */
export function materializeAsset(
  connection: ProjectStoreConnection,
  casRoot: string,
  request: MaterializeAssetRequest,
  options: MaterializeAssetOptions = {},
): MaterializedAsset {
  if (!isCasHash(request.assetRef)) {
    throw new MediaAssetError(
      "MATERIALIZE_NOT_ADMITTED",
      `${JSON.stringify(request.assetRef)} is not a "sha256:" content handle.`,
    );
  }
  const descriptor = readAsset(connection, request.projectId, request.assetRef);
  if (descriptor === null || descriptor.mediaType === null) {
    throw new MediaAssetError(
      "MATERIALIZE_NOT_ADMITTED",
      `no ingested asset ${request.assetRef} for project ${JSON.stringify(request.projectId)}.`,
    );
  }

  const workspace = resolveWorkspace(request.workspace, options.allowedWorkspaceRoots);

  const byteStore = createCasByteStore(connection, casRoot);
  let bytes: Uint8Array;
  try {
    bytes = byteStore.readObject(request.assetRef);
  } catch (error) {
    const mapped = mapReadError(error);
    if (mapped !== null) throw mapped;
    throw error;
  }
  // Defense in depth: the byte store already re-hashed; check again so a future
  // change to its read path cannot silently hand out unverified bytes (I-10).
  if (computeContentHash(bytes) !== request.assetRef) {
    throw new MediaAssetError(
      "MATERIALIZE_HASH_MISMATCH",
      `${request.assetRef} did not hash to its content address on materialization (I-10).`,
    );
  }

  const name =
    request.fileName ?? `${request.assetRef.slice("sha256:".length)}${extensionFor(descriptor.mediaType)}`;
  assertFlatFileName(name);
  const targetPath = resolve(workspace, name);
  if (!isWithin(targetPath, workspace) || samePath(targetPath, workspace)) {
    throw new MediaAssetError(
      "MATERIALIZE_PATH_DENIED",
      `the target ${JSON.stringify(targetPath)} escapes the workspace.`,
    );
  }
  if (existsSync(targetPath) && lstatSync(targetPath).isSymbolicLink()) {
    throw new MediaAssetError(
      "MATERIALIZE_PATH_DENIED",
      `the target ${JSON.stringify(targetPath)} is a symlink; refusing to write through it.`,
    );
  }

  const tempPath = join(workspace, `.tmp-${process.pid}-${randomBytes(8).toString("hex")}`);
  try {
    writeFileSync(tempPath, bytes);
    if (existsSync(targetPath)) rmSync(targetPath, { force: true });
    renameSync(tempPath, targetPath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw new MediaAssetError(
      "MATERIALIZE_STORAGE_FAILURE",
      `failed to write the materialized copy: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const written = readFileSync(targetPath);
  if (computeContentHash(written) !== request.assetRef) {
    rmSync(targetPath, { force: true });
    throw new MediaAssetError(
      "MATERIALIZE_HASH_MISMATCH",
      `the materialized copy at ${JSON.stringify(targetPath)} does not hash to ${request.assetRef}.`,
    );
  }

  return {
    path: targetPath,
    ref: request.assetRef,
    sizeBytes: written.byteLength,
    mediaType: descriptor.mediaType,
  };
}
