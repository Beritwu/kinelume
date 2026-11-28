// FP02-document-cas-resolver-registry — CAS byte store (ACR-FACTORY-FP02-001 §6.2).
//
// Implements the ACR-mandated byte operations over the N02-04 path convention:
// write (write-once, temp file plus atomic rename, hash computed from the
// bytes; an existing hash is an idempotent no-op after verify-on-write), read
// (re-hashes on every read, so on-disk tampering is detected) and stat. Exactly
// ONE physical canonical object exists per content hash
// (`computeCanonicalCasPath`); category never selects a physical location.
//
// I-3 posture: every on-disk path is derived from the content hash, never from
// a caller-supplied path. Metadata read back from `cas_objects` is re-validated
// against the canonical path, and an absolute / traversal / symlinked object
// path fails closed as `unsafe` rather than being followed. Beyond the final
// object node, every ancestor directory from `casRoot` down to the object is
// checked on both the read and the write path: a level that is a symlink or a
// Windows junction / reparse point (even one that redirects inside the root)
// fails closed, and the check runs before AND after the file access so a swap
// during the operation cannot serve or write bytes (the audit's junction
// bypass). I-4 posture: the read path enforces a byte ceiling before reading,
// so a tampered oversized object cannot be pulled into memory.
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { ProjectStoreConnection } from "../connection.js";
import { CAS_HASH_PATTERN } from "./hash.js";
import { computeCanonicalCasPath } from "./paths.js";

/** Byte ceiling for one CAS object on the read path (I-4, mirrors MAX_ASSET_BYTES). */
export const MAX_CAS_OBJECT_BYTES = 512 * 1024 * 1024;

/** Failure codes of the CAS byte store. */
export type CasByteStoreErrorCode = "invalid-hash" | "not-found" | "hash-mismatch" | "unsafe";

/** Raised when a byte-store operation fails closed. */
export class CasByteStoreError extends Error {
  public readonly code: CasByteStoreErrorCode;
  public readonly contentHash: string | null;

  public constructor(code: CasByteStoreErrorCode, message: string, contentHash: string | null = null) {
    super(message);
    this.name = "CasByteStoreError";
    this.code = code;
    this.contentHash = contentHash;
  }
}

/** Metadata of one canonical CAS object (the `cas_objects` row). */
export interface CasObjectRecord {
  readonly contentHash: string;
  readonly sizeBytes: number;
  readonly fsRelativePath: string;
  readonly createdAt: string;
}

/**
 * The CAS byte store: write-once canonical objects addressed solely by content
 * hash. `casRoot` is a trusted host-supplied directory; no caller ever passes a
 * relative or absolute object path.
 */
export interface CasByteStore {
  readonly casRoot: string;
  /** Writes `bytes` once and returns the canonical record (idempotent after verify-on-write). */
  putObject(bytes: Uint8Array): CasObjectRecord;
  /** Reads the metadata row for `contentHash`, or `null` when no object is registered. */
  statObject(contentHash: string): CasObjectRecord | null;
  /** Reads and re-hashes the object on every call; returns a fresh copy of the bytes. */
  readObject(contentHash: string): Uint8Array;
}

/** `sha256:<64 lowercase hex>` over the raw bytes (the only content identity). */
export function computeContentHash(bytes: Uint8Array): string {
  const digest = createHash("sha256").update(bytes).digest("hex");
  return `sha256:${digest}`;
}

interface CasObjectRow {
  readonly content_hash: string;
  readonly size_bytes: number;
  readonly fs_relative_path: string;
  readonly created_at: string;
}

function toRecord(row: CasObjectRow): CasObjectRecord {
  return {
    contentHash: row.content_hash,
    sizeBytes: row.size_bytes,
    fsRelativePath: row.fs_relative_path,
    createdAt: row.created_at,
  };
}

function assertCasHandle(value: unknown): asserts value is string {
  if (typeof value !== "string" || !CAS_HASH_PATTERN.test(value)) {
    throw new CasByteStoreError(
      "invalid-hash",
      `expected a "sha256:<64 lowercase hex>" content hash, got ${JSON.stringify(value)}.`,
    );
  }
}

/**
 * Resolves the stored relative path of a registered object to an absolute file
 * path, refusing anything that is not the canonical content-derived path:
 * absolute paths, empty / "." / ".." segments, paths that leave the CAS root,
 * or a path that disagrees with {@link computeCanonicalCasPath} (a tampered
 * `fs_relative_path`) fail closed as `unsafe` (I-3).
 */
function assertSafeObjectPath(casRoot: string, fsRelativePath: string, ref: string): string {
  const unsafe = (reason: string): never => {
    throw new CasByteStoreError(
      "unsafe",
      `refusing to read CAS object ${ref}: ${reason}`,
      ref,
    );
  };

  if (fsRelativePath.length === 0 || isAbsolute(fsRelativePath)) {
    unsafe("the stored path is empty or absolute");
  }
  const segments = fsRelativePath.split(/[\\/]/);
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    unsafe("the stored path contains an empty, \".\" or \"..\" segment");
  }
  if (fsRelativePath !== computeCanonicalCasPath(ref)) {
    unsafe("the stored path is not the canonical content-derived path");
  }

  const root = resolve(casRoot);
  const filePath = resolve(root, fsRelativePath);
  if (!filePath.startsWith(root + sep)) {
    unsafe("the stored path escapes the CAS root");
  }
  return filePath;
}

/** Case-insensitive path comparison on Windows, exact comparison elsewhere. */
function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Confirms that every directory between `casRoot` and `filePath` is a REAL
 * directory (I-3), on the read AND the write path:
 *
 *   * every ancestor must exist, be a directory and not be a symlink;
 *   * its canonical `realpath` must be the same location, relative to
 *     `realpath(casRoot)`, as its lexical location relative to `casRoot`.
 *
 * The second test is the one that matters for the audit bypass: a Windows
 * junction (or any reparse point) placed at a canonical bucket directory
 * redirects every access below it, and `lstat().isSymbolicLink()` is not a
 * reliable junction test on Windows. Comparing the canonical location catches
 * both a junction that escapes the root and one that stays inside it, without
 * being confused when `casRoot` itself sits under a symlinked parent (the
 * indirection cancels out because both sides use the same root).
 *
 * `mode` selects the failure code for a missing root or ancestor: a read of an
 * absent object is `not-found`, while a write path that cannot see its own
 * ancestors is `unsafe`. Every symlink / junction / escape is `unsafe`.
 */
function assertSafeAncestorDirectories(
  casRoot: string,
  filePath: string,
  ref: string,
  mode: "read" | "write",
): void {
  const fail = (reason: string, code: CasByteStoreErrorCode = "unsafe"): never => {
    throw new CasByteStoreError(code, `refusing to ${mode} CAS object ${ref}: ${reason}`, ref);
  };

  const root = resolve(casRoot);
  const parent = dirname(filePath);
  const relToParent = relative(root, parent);
  if (relToParent === ".." || relToParent.startsWith(`..${sep}`) || isAbsolute(relToParent)) {
    fail("the object path is not under the CAS root");
  }

  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      fail("the CAS root does not exist", mode === "read" ? "not-found" : "unsafe");
    }
    throw error;
  }

  let ancestor = root;
  for (const segment of relToParent === "" ? [] : relToParent.split(sep)) {
    ancestor = join(ancestor, segment);
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(ancestor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        fail(
          `the ancestor directory ${ancestor} is missing`,
          mode === "read" ? "not-found" : "unsafe",
        );
      }
      throw error;
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      fail(`the ancestor ${ancestor} is a symlink, junction or not a directory`);
    }
    let real: string;
    try {
      real = realpathSync(ancestor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        fail(`the ancestor directory ${ancestor} vanished during the check`);
      }
      throw error;
    }
    if (!samePath(relative(root, ancestor), relative(realRoot, real))) {
      fail(`the ancestor ${ancestor} is a reparse point (junction) resolving to ${real}`);
    }
  }
}

/** Reads a file, mapping `ENOENT` to `not-found` and any non-file node to `unsafe`. */
function readObjectFile(filePath: string, ref: string): Uint8Array {
  let stats: ReturnType<typeof lstatSync>;
  try {
    stats = lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new CasByteStoreError("not-found", `no CAS object bytes for ${ref}.`, ref);
    }
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new CasByteStoreError(
      "unsafe",
      `refusing to read CAS object ${ref}: the canonical path is a symlink or not a regular file.`,
      ref,
    );
  }
  if (stats.size > MAX_CAS_OBJECT_BYTES) {
    throw new CasByteStoreError(
      "unsafe",
      `refusing to read CAS object ${ref}: the file exceeds the byte ceiling (${stats.size} > ${MAX_CAS_OBJECT_BYTES}, I-4).`,
      ref,
    );
  }
  try {
    return readFileSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new CasByteStoreError("not-found", `no CAS object bytes for ${ref}.`, ref);
    }
    throw error;
  }
}

/**
 * Creates the byte store over `connection` (the `cas_objects` metadata table
 * from migration 007) and `casRoot` (the trusted host directory the canonical
 * objects live under). The directory is created on first write.
 */
export function createCasByteStore(
  connection: ProjectStoreConnection,
  casRoot: string,
): CasByteStore {
  if (typeof casRoot !== "string" || casRoot.length === 0) {
    throw new TypeError("createCasByteStore requires a non-empty casRoot directory.");
  }

  function statObject(contentHash: string): CasObjectRecord | null {
    assertCasHandle(contentHash);
    const row = connection.db
      .prepare(
        "SELECT content_hash, size_bytes, fs_relative_path, created_at " +
          "FROM cas_objects WHERE content_hash = ?",
      )
      .get(contentHash) as unknown as CasObjectRow | undefined;
    return row === undefined ? null : toRecord(row);
  }

  function readObject(contentHash: string): Uint8Array {
    assertCasHandle(contentHash);
    const record = statObject(contentHash);
    if (record === null) {
      throw new CasByteStoreError("not-found", `no CAS object metadata for ${contentHash}.`, contentHash);
    }
    const filePath = assertSafeObjectPath(casRoot, record.fsRelativePath, contentHash);
    assertSafeAncestorDirectories(casRoot, filePath, contentHash, "read");
    const bytes = readObjectFile(filePath, contentHash);
    assertSafeAncestorDirectories(casRoot, filePath, contentHash, "read");
    if (bytes.byteLength !== record.sizeBytes) {
      throw new CasByteStoreError(
        "unsafe",
        `CAS object ${contentHash} is ${bytes.byteLength} bytes on disk but metadata records ` +
          `${record.sizeBytes}; refusing to serve inconsistent bytes.`,
        contentHash,
      );
    }
    if (computeContentHash(bytes) !== contentHash) {
      throw new CasByteStoreError(
        "hash-mismatch",
        `CAS object ${contentHash} does not hash to its content address (bytes were tampered).`,
        contentHash,
      );
    }
    return bytes;
  }

  function putObject(bytes: Uint8Array): CasObjectRecord {
    if (!(bytes instanceof Uint8Array)) {
      throw new TypeError("putObject expects a Uint8Array of raw object bytes.");
    }
    const ref = computeContentHash(bytes);
    const existing = statObject(ref);
    if (existing !== null) {
      // Write-once + verify-on-write: the existing object must still hash to the
      // ref, and the call is then an idempotent no-op on the physical object.
      readObject(ref);
      return existing;
    }

    const root = resolve(casRoot);
    mkdirSync(root, { recursive: true });
    const fsRelativePath = computeCanonicalCasPath(ref);
    const filePath = join(root, fsRelativePath);

    if (existsSync(filePath)) {
      // An untracked file already sits at the canonical path (partial previous
      // write or an external writer). Never overwrite a write-once object: adopt
      // it only after it verifies to the same hash.
      assertSafeAncestorDirectories(casRoot, filePath, ref, "write");
      const bytesOnDisk = readObjectFile(filePath, ref);
      if (computeContentHash(bytesOnDisk) !== ref) {
        throw new CasByteStoreError(
          "hash-mismatch",
          `refusing to overwrite ${ref}: the canonical path already holds different bytes.`,
          ref,
        );
      }
      assertSafeAncestorDirectories(casRoot, filePath, ref, "write");
    } else {
      mkdirSync(dirname(filePath), { recursive: true });
      // Check after the bucket directory exists and before any byte is written:
      // a pre-existing junction at the bucket level is detected here and the
      // write is refused instead of escaping the CAS root (I-3).
      assertSafeAncestorDirectories(casRoot, filePath, ref, "write");
      const tempPath = join(root, `.tmp-${process.pid}-${randomBytes(8).toString("hex")}`);
      try {
        writeFileSync(tempPath, bytes);
        renameSync(tempPath, filePath);
      } catch (error) {
        rmSync(tempPath, { force: true });
        throw error;
      }
      // Re-check after the write so a swap during the operation is detected.
      assertSafeAncestorDirectories(casRoot, filePath, ref, "write");
    }

    connection.db
      .prepare(
        "INSERT OR IGNORE INTO cas_objects (content_hash, size_bytes, fs_relative_path, created_at) " +
          "VALUES (?, ?, ?, ?)",
      )
      .run(ref, bytes.byteLength, fsRelativePath, new Date().toISOString());

    const record = statObject(ref);
    if (record === null) {
      throw new Error(`internal error: cas_objects row for ${ref} vanished after write.`);
    }
    return record;
  }

  return { casRoot, putObject, statObject, readObject };
}
