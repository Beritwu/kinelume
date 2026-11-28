// FP30-FIX-02-isolation-hardening — the pure post-spawn outcome decision
// (node document §6 item 1, §9). Extracted from `runIsolated` so the accept/reject
// table is unit-testable in isolation from any process or filesystem.
//
// The gate ingests a sandbox's outputs ONLY when every one of these holds:
//   * the helper process exited 0 (`status === 0`, not `null`);
//   * there was no spawn error;
//   * the manifest parsed as a closed, sentinel-terminated record;
//   * the helper did not report a mechanism error;
//   * `TIMED_OUT` and `MEMORY_LIMIT` are present and 0; and
//   * `CHILD_EXIT` is present and 0.
// Everything else fails closed with a typed error; there is no unisolated fallback.
import { IsolationError } from "./errors.js";
import type { IsolationLimits } from "./run-isolated.js";
import type { SandboxManifest } from "./schema.js";

/**
 * The post-spawn facts the decision needs. Structurally compatible with
 * `SandboxRunResult` (a parsed manifest, or `null` plus a `manifestError`).
 */
export interface SandboxOutcomeInput {
  readonly status: number | null;
  readonly spawnError: string | null;
  readonly manifest: SandboxManifest | null;
  readonly manifestError: string | null;
}

/**
 * Decide, purely, whether a completed helper run may be ingested (FP30-FIX-02 §6
 * item 1). Throws a typed {@link IsolationError} on every failure path; returns
 * normally only for the single accepting row (helper 0, no mechanism error,
 * `CHILD_EXIT=0`, both flags 0, sentinel present).
 */
export function assertSandboxOutcome(
  result: SandboxOutcomeInput,
  limits?: Pick<IsolationLimits, "maxWallClockMs" | "maxMemoryBytes">,
): void {
  // 1. The mechanism could not be launched at all: fail closed, run nothing.
  if (result.spawnError !== null) {
    throw new IsolationError(
      "ISOLATION_REQUIRED",
      `the isolation mechanism could not be launched (${result.spawnError}); refusing to run unisolated.`,
    );
  }
  // 2. The helper process itself must have exited 0 and must not have reported a
  //    mechanism failure. A missing status means it crashed (e.g. a CLR fault).
  if (result.status === null || result.status !== 0) {
    const mechanism = result.manifest?.mechanismError ?? result.manifestError;
    const detail = mechanism === null || mechanism === undefined ? "" : ` (${mechanism})`;
    throw new IsolationError(
      "ISOLATION_REQUIRED",
      `the isolation mechanism could not enforce the sandbox (helper exit ${String(result.status)})${detail}; refusing to run unisolated.`,
    );
  }
  // 3. The helper exited 0 but its stdout did not parse as a closed manifest.
  if (result.manifestError !== null || result.manifest === null) {
    throw new IsolationError(
      "ISOLATION_MANIFEST_INVALID",
      `the sandbox manifest is invalid: ${result.manifestError ?? "absent"}.`,
    );
  }
  const manifest = result.manifest;
  // 4. A helper that exited 0 but printed MECHANISM_ERROR is still a mechanism failure.
  if (manifest.mechanismError !== null) {
    throw new IsolationError(
      "ISOLATION_REQUIRED",
      `the isolation mechanism reported a failure (${manifest.mechanismError}); refusing to run unisolated.`,
    );
  }
  if (!manifest.complete) {
    throw new IsolationError(
      "ISOLATION_MANIFEST_INVALID",
      "the sandbox manifest is missing its terminal sentinel.",
    );
  }
  // 5. Wall-clock / memory caps.
  if (manifest.timedOut) {
    const cap =
      limits === undefined
        ? "the wall-clock cap"
        : `the ${limits.maxWallClockMs} ms wall-clock cap`;
    throw new IsolationError(
      "SANDBOX_LIMIT",
      `the sandboxed job exceeded ${cap} and its tree was terminated.`,
    );
  }
  if (manifest.memoryLimit) {
    const cap =
      limits === undefined ? "the memory cap" : `the ${limits.maxMemoryBytes}-byte memory cap`;
    throw new IsolationError("SANDBOX_LIMIT", `the sandboxed job hit ${cap} and failed closed.`);
  }
  // 6. `CHILD_EXIT` must be present and a canonical non-negative integer (the parser
  //    guarantees canonical form; a missing key leaves it null).
  if (manifest.childExit === null) {
    throw new IsolationError(
      "ISOLATION_MANIFEST_INVALID",
      "the sandbox manifest carries no CHILD_EXIT.",
    );
  }
  // 7. The sandboxed job itself must have exited 0.
  if (manifest.childExit !== 0) {
    throw new IsolationError(
      "ISOLATION_JOB_FAILED",
      `the sandboxed job exited with code ${manifest.childExit} and produced no output.`,
    );
  }
}
