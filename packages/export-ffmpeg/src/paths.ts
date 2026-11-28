// N05-04 FFmpeg On-Demand Export — client-side path policy (I-3 defense layer).
//
// ARCHITECTURE.md §3 I-3 and this node's §6.3 require the client to validate
// every path BEFORE handing it to kinocut: realpath() + prefix lock + literal
// ".." segment rejection + symlink refusal + sensitive-directory blacklist.
// This is a defense layer that does not assume kinocut validates each input;
// kinocut's own FF-3 protections remain the second layer.
import { existsSync, lstatSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";

import { ExportError } from "./errors.js";

/** Allowed path roots a policy permits. */
export interface PathPolicy {
  readonly allowedRoots: readonly string[];
  /**
   * Explicit output file-type whitelist (lowercase extensions, no leading dot).
   *
   * I-3 requires writes to be default-deny: an output is only accepted when its
   * type also matches an explicit whitelist entry. An empty list therefore
   * rejects every output, so omission of a type whitelist fails closed.
   */
  readonly allowedOutputExtensions: readonly string[];
}

/** Absolute directory prefixes this client refuses to read from or write into. */
const SENSITIVE_ROOTS: readonly string[] =
  process.platform === "win32"
    ? ["C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)", "C:\\ProgramData"]
    : [
        "/etc",
        "/sys",
        "/proc",
        "/dev",
        "/root",
        "/boot",
        "/bin",
        "/sbin",
        "/usr/bin",
        "/usr/sbin",
        "/var/run",
      ];

function pathError(message: string): ExportError {
  return new ExportError("PATH_REJECTED", message);
}

function normalizeForCompare(value: string): string {
  const normalized = resolve(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function assertAbsolute(candidate: unknown, label: string): asserts candidate is string {
  if (typeof candidate !== "string" || candidate.length === 0) {
    throw pathError(`${label} must be a non-empty absolute path string`);
  }
  if (!isAbsolute(candidate)) {
    throw pathError(`${label} must be absolute, got ${JSON.stringify(candidate)}`);
  }
}

function assertNoParentSegment(candidate: string, label: string): void {
  const segments = candidate.split(/[\\/]+/);
  if (segments.some((segment) => segment === "..")) {
    throw pathError(`${label} contains a literal ".." segment and is rejected: ${candidate}`);
  }
}

function isWithinRoot(child: string, root: string): boolean {
  const rel = relative(normalizeForCompare(root), normalizeForCompare(child));
  if (rel === "") return true;
  return !rel.startsWith("..") && !isAbsolute(rel);
}

function assertWithinAllowedRoots(real: string, policy: PathPolicy, label: string): void {
  if (policy.allowedRoots.length === 0) {
    throw pathError(`${label} has no allowed roots to lock against`);
  }
  const permitted = policy.allowedRoots.some((root) => isWithinRoot(real, root));
  if (!permitted) {
    throw pathError(
      `${label} resolves outside every allowed root: ${real} (roots: ${policy.allowedRoots.join(", ")})`,
    );
  }
}

function assertNotSensitive(real: string, label: string): void {
  const blocked = SENSITIVE_ROOTS.find((root) => isWithinRoot(real, root));
  if (blocked) {
    throw pathError(`${label} resolves into a sensitive directory (${blocked}): ${real}`);
  }
}

/**
 * Refuse a path that is itself a symlink/junction, INCLUDING a dangling one.
 *
 * `existsSync` follows a link and returns false for a dangling target, so the
 * pre-change `assertNotSymlink` accepted a dangling link (audit finding C6). This
 * inspects the path with `lstat` (which never follows) in a `try`/`catch`: `ENOENT`
 * means the path is absent (fine for a not-yet-written output); any other error
 * fails closed. A present link is rejected whether or not its target exists.
 */
function assertNotSymlink(candidate: string, label: string): void {
  let stats;
  try {
    stats = lstatSync(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw pathError(
      `${label} could not be inspected: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (stats.isSymbolicLink()) {
    throw pathError(`${label} is a symbolic link and is rejected: ${candidate}`);
  }
}

/**
 * Refuse a symlink/junction anywhere in `directory`'s ancestry up to (and
 * excluding) the nearest allowed root (FP30-FIX-02 §6 item 9). A junction planted
 * in an intermediate directory would let `icacls`/a write traverse out of the
 * locked tree even when the leaf is a regular name; the locked root itself is
 * already canonicalized by {@link createPathPolicy}, so the walk stops there.
 */
function assertNoSymlinkAncestors(directory: string, policy: PathPolicy, label: string): void {
  const root = policy.allowedRoots.find((candidate) => isWithinRoot(directory, candidate));
  if (root === undefined) return; // the within-root lock reports the escape
  const rootNormalized = normalizeForCompare(root);
  let current = resolve(directory);
  for (;;) {
    if (normalizeForCompare(current) === rootNormalized) return;
    assertNotSymlink(current, `${label} ancestor`);
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

/** Normalize one whitelist entry to a bare lowercase extension. */
function normalizeExtension(extension: string): string {
  const cleaned = extension.trim().toLowerCase().replace(/^\./, "");
  if (cleaned.length === 0 || !/^[a-z0-9]+$/.test(cleaned)) {
    throw pathError(
      `output type whitelist entry is not a bare extension: ${JSON.stringify(extension)}`,
    );
  }
  return cleaned;
}

/**
 * Enforce the explicit output type whitelist (I-3 default-deny writes).
 *
 * A path with no extension, or an extension absent from the policy's whitelist,
 * is rejected. An empty whitelist rejects every output.
 */
function assertAllowedOutputType(real: string, policy: PathPolicy, label: string): void {
  const extension = extname(real).replace(/^\./, "").toLowerCase();
  if (extension.length === 0) {
    throw pathError(`${label} must have an explicit, whitelisted file type, got none: ${real}`);
  }
  if (!policy.allowedOutputExtensions.includes(extension)) {
    throw pathError(
      `${label} type "${extension}" is not in the explicit output type whitelist (${policy.allowedOutputExtensions.join(", ") || "empty"}): ${real}`,
    );
  }
}

/**
 * Build a {@link PathPolicy} from allowed roots and an output type whitelist.
 *
 * Every root must be absolute and already exist; roots are canonicalized with
 * `realpath()` so a symlinked root cannot smuggle an escape past the prefix
 * lock. `allowedOutputExtensions` defaults to empty, which makes every output
 * write fail closed until a caller declares the types it may produce (I-3).
 */
export function createPathPolicy(
  allowedRoots: readonly string[],
  allowedOutputExtensions: readonly string[] = [],
): PathPolicy {
  if (allowedRoots.length === 0) {
    throw pathError("createPathPolicy requires at least one allowed root");
  }
  const canonicalRoots = allowedRoots.map((root) => {
    assertAbsolute(root, "allowed root");
    assertNoParentSegment(root, "allowed root");
    if (!existsSync(root)) {
      throw pathError(`allowed root does not exist: ${root}`);
    }
    return realpathSync(root);
  });
  return {
    allowedRoots: canonicalRoots,
    allowedOutputExtensions: Object.freeze([
      ...new Set(allowedOutputExtensions.map(normalizeExtension)),
    ]),
  };
}

/**
 * Validate an existing input path and return its canonical real path.
 *
 * Rejects: relative paths, literal `..` segments, missing files, symlinks,
 * paths outside the policy roots, and sensitive directories.
 */
export function validateInputPath(policy: PathPolicy, candidate: string): string {
  const label = "input path";
  assertAbsolute(candidate, label);
  assertNoParentSegment(candidate, label);
  if (!existsSync(candidate)) {
    throw pathError(`${label} does not exist: ${candidate}`);
  }
  assertNotSymlink(candidate, label);
  assertNoSymlinkAncestors(dirname(candidate), policy, label);
  const real = realpathSync(candidate);
  assertWithinAllowedRoots(real, policy, label);
  assertNotSensitive(real, label);
  return real;
}

/**
 * Validate an output path and return the canonical path the write will target.
 *
 * The output file may not exist yet, so its nearest existing ancestor (the
 * parent directory) is canonicalized and used for the prefix lock. Refuses
 * symlinked outputs, sensitive destinations, and any file type absent from the
 * policy's explicit output type whitelist (default-deny writes, I-3).
 */
export function validateOutputPath(policy: PathPolicy, candidate: string): string {
  const label = "output path";
  assertAbsolute(candidate, label);
  assertNoParentSegment(candidate, label);

  const parent = dirname(candidate);
  if (!existsSync(parent)) {
    throw pathError(`${label} parent directory does not exist: ${parent}`);
  }
  assertNotSymlink(parent, `${label} parent`);
  assertNoSymlinkAncestors(parent, policy, `${label} parent`);
  const realParent = realpathSync(parent);

  // Inspects the leaf with `lstat` (never follows), so a dangling output link is
  // rejected before it is ever written through (audit finding C6).
  assertNotSymlink(candidate, label);
  const real = existsSync(candidate)
    ? realpathSync(candidate)
    : join(realParent, basename(candidate));

  assertWithinAllowedRoots(real, policy, label);
  assertNotSensitive(real, label);
  assertAllowedOutputType(real, policy, label);
  return real;
}

/**
 * Refuse an output that would overwrite one of its own inputs.
 *
 * Mirrors kinocut's `_reject_self_overwrite` as a client-side check so a
 * mis-wired export cannot destroy its source before kinocut even starts.
 */
export function assertNoSelfOverwrite(outputReal: string, inputReals: readonly string[]): void {
  const target = normalizeForCompare(outputReal);
  for (const input of inputReals) {
    if (normalizeForCompare(input) === target) {
      throw pathError(`output path would overwrite an input: ${outputReal}`);
    }
  }
}

/**
 * Post-write verification of a produced artifact (FP30-FIX-02 §6 item 9(b)).
 *
 * Writes happen inside kinocut (I-13), so this client cannot make the create
 * exclusive; it can only re-check the result. This asserts the produced path is a
 * REGULAR file (not a symlink/junction) whose canonical path is still inside an
 * allowed root and outside every sensitive directory, and REMOVES the artifact on
 * any violation so a linked escape is not ingested. A same-user racer that swaps
 * the path between kinocut's write and this check is a recorded residual (§14).
 */
export function assertProducedArtifact(policy: PathPolicy, producedPath: string): void {
  const label = "produced output";
  const remove = (): void => {
    try {
      rmSync(producedPath, { force: true });
    } catch {
      // best-effort removal; the rejection below is what fails closed
    }
  };
  let stats;
  try {
    stats = lstatSync(producedPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw pathError(`${label} was not written: ${producedPath}`);
    }
    throw pathError(
      `${label} could not be inspected: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (stats.isSymbolicLink()) {
    remove();
    throw pathError(`${label} is a symbolic link and was removed: ${producedPath}`);
  }
  if (!stats.isFile()) {
    remove();
    throw pathError(`${label} is not a regular file and was removed: ${producedPath}`);
  }
  try {
    const real = realpathSync(producedPath);
    assertWithinAllowedRoots(real, policy, label);
    assertNotSensitive(real, label);
  } catch (error) {
    remove();
    throw error;
  }
}

/** Exposed for the path-policy test suite only. */
export const __SENSITIVE_ROOTS = SENSITIVE_ROOTS;
