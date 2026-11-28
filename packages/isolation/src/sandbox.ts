// FP30-untrusted-ingest-isolation — the sandbox runtime: stage inputs into a
// fresh host-created directory, launch the helper (Job Object + AppContainer),
// parse its manifest, and collect outputs through the FP28 `ingestAsset` writer.
//
// The helper is a host-configured executable (like KINOCUT_BIN); this module
// never constructs a shell line (structured argv, `shell: false`) and never
// returns a filesystem path, code or shell handle to a caller (I-1/I-2, I-13).
import { spawnSync } from "node:child_process";
import {
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  rmSync,
  type Stats,
} from "node:fs";
import { join } from "node:path";

import {
  MediaAssetError,
  assertDecodeBombLimits,
  detectMedia,
  ingestAsset,
  materializeAsset,
  MAX_INGEST_BYTES,
  type AssetKind,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { IsolationError, type IsolationReasonCode } from "./errors.js";
import { parseSandboxManifest, type SandboxManifest } from "./schema.js";
import type { LauncherDefinition } from "./registry.js";

// FP29-FIX-01 (ACR-FACTORY-FP29-FIX-01-001 §6 item 10): the initial per-phase
// budgets of the ACL lifecycle, owner-set on 2026-10-24. They are independent
// phase caps and not an extension of the overall timeout; a host may LOWER them
// but never raise them, and the existing 120 s sandboxed-child limit is unchanged.
export const ACL_GRANT_BUDGET_MS = 90_000;
export const ACL_SWEEP_BUDGET_MS = 90_000;
export const ACL_DISPOSE_BUDGET_MS = 90_000;
/**
 * Slack the host adds around the helper after the grant phase and the child: the
 * per-job revoke and the manifest. The grant phase is accounted separately by its
 * own budget (it is no longer squeezed into this slack), and the sandboxed child's
 * `maxWallClockMs` is not raised.
 */
export const HELPER_CLEANUP_SLACK_MS = 60_000;
/** Slack the host adds around a `revoke` for the helper's own start and exit. */
export const HELPER_START_SLACK_MS = 15_000;

/**
 * FP29-FIX-01 (ACR section 6 item 12): the lifetime of a runtime-root grant.
 * `temporary` (the default) is released by `dispose()` and the startup sweep; a
 * `persistent` grant, designed under ACR-FACTORY-FP29-FIX-02-001, is never revoked
 * by either.
 */
export type GrantLifetime = "temporary" | "persistent";

/** A phase budget may be lowered by the host but never raised above its ceiling. */
export function assertPhaseBudget(name: string, value: number, ceiling: number): void {
  if (!Number.isSafeInteger(value) || value <= 0 || value > ceiling) {
    throw new IsolationError(
      "ISOLATION_INVALID_JOB",
      `${name} must be a positive safe integer of at most ${ceiling} ms (a budget may be lowered, never raised).`,
    );
  }
}

/** The write-ahead record of grants (ACR §6 items 9 and 12). */
export function grantRecoveryPathFor(stagingRoot: string, appContainerName: string): string {
  const safe = appContainerName.replace(/[^A-Za-z0-9._-]/g, "_");
  return join(stagingRoot, `.grant-recovery.${safe}.log`);
}

/** A fresh host-created sandbox directory tree. */
export interface SandboxDirs {
  readonly root: string;
  readonly inputDir: string;
  readonly outputDir: string;
}

/** Creates a fresh sandbox root with a read-only input and write-only output directory. */
export function createSandboxDirs(stagingRoot: string): SandboxDirs {
  const root = mkdtempSync(join(stagingRoot, "fp30-"));
  const inputDir = join(root, "input");
  const outputDir = join(root, "output");
  mkdirSync(inputDir);
  mkdirSync(outputDir);
  return { root, inputDir, outputDir };
}

/** Removes the sandbox tree (best-effort). */
export function removeSandboxDirs(dirs: SandboxDirs): void {
  try {
    rmSync(dirs.root, { recursive: true, force: true });
  } catch {
    // transient staging cleanup is best-effort
  }
}

/**
 * FP30-FIX-02 §6 item 10: open a sandbox-produced or materialized file without
 * following a reparse point and read it from the opened descriptor. Node exposes
 * no `OPEN_REPARSE_POINT`, so the guard is `lstat` (refuse a link/junction) then
 * `open` + `fstat` the descriptor (refuse a non-regular target) and read from the
 * descriptor — never a path-based re-read after a separate check. The residual
 * same-user swap between `lstat` and `open` is a recorded limitation, not hidden.
 */
function readRegularFileNoFollow(
  path: string,
  label: string,
  code: "ISOLATION_INVALID_JOB" | "ISOLATION_OUTPUT_INVALID" = "ISOLATION_INVALID_JOB",
): Buffer {
  try {
    if (lstatSync(path).isSymbolicLink()) {
      throw new IsolationError(code, `${label} is a symbolic link/junction; refused.`);
    }
  } catch (error) {
    if (error instanceof IsolationError) throw error;
    throw new IsolationError(
      code,
      `cannot stat ${label}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (error) {
    throw new IsolationError(
      code,
      `cannot open ${label}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    let stats: Stats;
    try {
      stats = fstatSync(fd);
    } catch (error) {
      throw new IsolationError(
        code,
        `cannot fstat ${label}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!stats.isFile()) {
      throw new IsolationError(code, `${label} is not a regular file; refused.`);
    }
    const size = stats.size;
    const buffer = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      const read = readSync(fd, buffer, offset, size - offset, offset);
      if (read <= 0) break;
      offset += read;
    }
    return offset === size ? buffer : buffer.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

/**
 * Re-validate an admitted input at the boundary (ACR §6 item 4): size, header and
 * MIME and decode limits, independent of hash equality. The bytes were already
 * re-hashed by the materializer; this re-runs the I-10 admission checks on the
 * materialized copy, read through the descriptor (FP30-FIX-02 §6 item 10).
 */
export function revalidateInput(path: string, maxBytes: number): void {
  const bytes = readRegularFileNoFollow(path, "the materialized input");
  if (bytes.byteLength > maxBytes) {
    throw new IsolationError("SANDBOX_LIMIT", `input exceeds the ${maxBytes}-byte ceiling (I-10).`);
  }
  const detected = detectMedia(bytes.subarray(0, 4096));
  if (detected === null) {
    throw new IsolationError(
      "ISOLATION_INVALID_JOB",
      "the input header matches no admitted media signature (I-10).",
    );
  }
  if (detected.family === null) {
    throw new IsolationError(
      "ISOLATION_INVALID_JOB",
      `the input is an executable/script payload (${detected.mimeType}), never an asset (I-10).`,
    );
  }
  assertDecodeBombLimits(bytes, detected.mimeType);
}

/** Stage every input CAS ref into `inputDir` and re-validate each (I-3, I-10). */
export function stageInputs(
  connection: ProjectStoreConnection,
  casRoot: string,
  projectId: string,
  inputRefs: readonly string[],
  inputDir: string,
  maxInputBytes: number,
): void {
  inputRefs.forEach((ref, index) => {
    try {
      const materialized = materializeAsset(connection, casRoot, {
        projectId,
        assetRef: ref,
        workspace: inputDir,
        fileName: `${index}-input`,
      });
      revalidateInput(materialized.path, maxInputBytes);
    } catch (error) {
      if (error instanceof MediaAssetError) {
        throw new IsolationError(
          "ISOLATION_INVALID_JOB",
          `input ${ref} was not admitted or failed re-validation: ${error.message}`,
        );
      }
      throw error;
    }
  });
}

/** Arguments passed to the sandbox helper. */
export interface RunSandboxRequest {
  readonly helperPath: string;
  readonly appContainerName: string;
  readonly command: string;
  readonly argv: readonly string[];
  readonly inputDir: string;
  readonly outputDir: string;
  /** FP30-FIX-01: host-validated decoder runtime roots granted read+execute (never write). */
  readonly runtimeRoots?: readonly string[];
  readonly maxMemoryBytes: number;
  /** FP30-FIX-02: the whole-job committed-memory cap (>= maxMemoryBytes). */
  readonly maxJobMemoryBytes: number;
  readonly maxProcessCount: number;
  readonly maxWallClockMs: number;
  readonly maxManifestBytes: number;
  /**
   * FP29-FIX-01: the budget of the ACL grant phase, separate from `maxWallClockMs`.
   * Defaults to, and never exceeds, {@link ACL_GRANT_BUDGET_MS}.
   */
  readonly grantBudgetMs?: number;
  /** FP29-FIX-01: the host-owned write-ahead record of runtime-root grants. */
  readonly recoveryRecordPath?: string;
  /** FP29-FIX-01: the lifetime tag of the runtime-root grants (default `temporary`). */
  readonly runtimeRootLifetime?: GrantLifetime;
}

/** The helper's exit code and parsed manifest. */
export interface SandboxRunResult {
  readonly status: number | null;
  /** The parsed manifest, or `null` when stdout did not parse (see `manifestError`). */
  readonly manifest: SandboxManifest | null;
  /** FP30-FIX-02: why the manifest failed to parse, or `null`. */
  readonly manifestError: string | null;
  readonly spawnError: string | null;
  /** FP29-FIX-01: the spawn error code (for example `ETIMEDOUT`), or `null`. */
  readonly spawnErrorCode: string | null;
  /** FP29-FIX-01: the helper's `MECHANISM_ERROR=` line from raw stdout, or `null`. */
  readonly mechanismError: string | null;
}

function mechanismErrorOf(stdout: string): string | null {
  const match = /^MECHANISM_ERROR=(.*)$/m.exec(stdout);
  return match?.[1]?.trim() ?? null;
}

/**
 * Spawn the sandbox helper (structured argv, `shell: false`) and parse its
 * manifest. The helper enforces the wall clock itself; `spawnSync`'s `timeout`
 * is a backstop that, if it fires, kills the helper — closing the Job Object
 * handle and so killing the whole sandbox process tree (KILL_ON_JOB_CLOSE).
 *
 * A manifest that does not parse is recorded as `manifestError` (not thrown), so
 * {@link assertSandboxOutcome} can classify it against the helper's exit status.
 */
export function runSandbox(request: RunSandboxRequest): SandboxRunResult {
  const grantBudgetMs = request.grantBudgetMs ?? ACL_GRANT_BUDGET_MS;
  assertPhaseBudget("grantBudgetMs", grantBudgetMs, ACL_GRANT_BUDGET_MS);
  const memMb = Math.max(1, Math.ceil(request.maxMemoryBytes / (1024 * 1024)));
  const jobMemMb = Math.max(memMb, Math.ceil(request.maxJobMemoryBytes / (1024 * 1024)));
  // FP30-FIX-01: host-validated runtime roots are passed as repeated `--root`
  // options; the helper grants read+execute on each (never write).
  const rootArgs: string[] = [];
  for (const root of request.runtimeRoots ?? []) {
    rootArgs.push("--root", root);
  }
  const args = [
    "run",
    request.appContainerName,
    String(memMb),
    String(request.maxProcessCount),
    String(request.maxWallClockMs),
    request.inputDir,
    request.outputDir,
    // FP30-FIX-02: the whole-job committed-memory cap (host-only, additive).
    "--job-mem",
    String(jobMemMb),
    // FP29-FIX-01: the grant phase has its own budget and the grants carry a lifetime
    // tag and (when the host keeps one) a write-ahead record.
    "--grant-budget",
    String(grantBudgetMs),
    "--lifetime",
    request.runtimeRootLifetime ?? "temporary",
    ...(request.recoveryRecordPath !== undefined ? ["--recovery", request.recoveryRecordPath] : []),
    ...rootArgs,
    request.command,
    ...request.argv,
  ];
  const result = spawnSync(request.helperPath, args, {
    encoding: "utf8",
    shell: false,
    windowsHide: true,
    // Phases are accounted separately (ACR section 6 item 3): the grant phase has its
    // own budget, the child keeps its own `maxWallClockMs`, and the slack only covers
    // the per-job revoke and the manifest. The helper enforces each phase itself; this
    // backstop only fires when the helper cannot.
    timeout: grantBudgetMs + request.maxWallClockMs + HELPER_CLEANUP_SLACK_MS,
    maxBuffer: request.maxManifestBytes + 64 * 1024,
  });
  if (result.error !== undefined) {
    return {
      status: null,
      spawnError: result.error.message,
      spawnErrorCode: (result.error as NodeJS.ErrnoException).code ?? null,
      mechanismError: null,
      manifest: null,
      manifestError: null,
    };
  }
  const mechanismError = mechanismErrorOf(result.stdout ?? "");
  try {
    const manifest = parseSandboxManifest(result.stdout ?? "", request.maxManifestBytes);
    return {
      status: result.status,
      spawnError: null,
      spawnErrorCode: null,
      mechanismError,
      manifest,
      manifestError: null,
    };
  } catch (error) {
    return {
      status: result.status,
      spawnError: null,
      spawnErrorCode: null,
      mechanismError,
      manifest: null,
      manifestError: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface RevokeRuntimeRootGrantsRequest {
  readonly helperPath: string;
  readonly appContainerName: string;
  readonly runtimeRoots: readonly string[];
  /** FP29-FIX-01: which lifecycle phase this is; selects the budget and the reason. */
  readonly phase?: "sweep" | "dispose";
  /** FP29-FIX-01: the phase budget; defaults to, and never exceeds, 90 s. */
  readonly budgetMs?: number;
  /** FP29-FIX-01: the host-owned write-ahead record of runtime-root grants. */
  readonly recoveryRecordPath?: string;
}

/**
 * FP30-FIX-02 section 6 item 6 / spike S1: the runtime-root grants are cached across
 * jobs (per-job recursive revoke measured ~149 s on the real venv, far outside
 * budget). The host lifecycle owns them: this runs the helper's `revoke` command,
 * which removes the container SID from each recorded runtime root. The helper skips
 * a root that does not carry the SID, so a clean startup sweep is cheap.
 *
 * FP29-FIX-01 (ACR items 2, 9, 10, 12): the revoke is one phase with its own budget
 * (90 s for the startup sweep, 90 s for `dispose()`), every `icacls` it runs is in
 * the helper's killable job, and a phase that expires or is cancelled is a typed
 * `ISOLATION_REQUIRED` failure (`ACL_SWEEP_TIMEOUT` / `ACL_DISPOSE_TIMEOUT`), never
 * a success. A grant recorded `persistent` is never revoked here.
 */
export function revokeRuntimeRootGrants(request: RevokeRuntimeRootGrantsRequest): void {
  if (request.runtimeRoots.length === 0) return;
  const phase = request.phase ?? "sweep";
  const ceiling = phase === "dispose" ? ACL_DISPOSE_BUDGET_MS : ACL_SWEEP_BUDGET_MS;
  const budgetMs = request.budgetMs ?? ceiling;
  assertPhaseBudget("budgetMs", budgetMs, ceiling);
  const timeoutReason: IsolationReasonCode =
    phase === "dispose" ? "ACL_DISPOSE_TIMEOUT" : "ACL_SWEEP_TIMEOUT";
  const result = spawnSync(
    request.helperPath,
    [
      "revoke",
      request.appContainerName,
      "--budget",
      String(budgetMs),
      ...(request.recoveryRecordPath !== undefined ? ["--recovery", request.recoveryRecordPath] : []),
      ...request.runtimeRoots,
    ],
    {
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 1024 * 1024,
      // Backstop for a helper that cannot enforce its own budget; killing the helper
      // closes its ACL job and so kills any running icacls.
      timeout: budgetMs + HELPER_START_SLACK_MS,
    },
  );
  if (result.error !== undefined) {
    const timedOut = (result.error as NodeJS.ErrnoException).code === "ETIMEDOUT";
    throw new IsolationError(
      "ISOLATION_REQUIRED",
      `the isolation mechanism could not revoke its cached grants (${result.error.message}).`,
      timedOut ? timeoutReason : "ACL_OPERATION_FAILED",
    );
  }
  if (result.status !== 0) {
    const stdout = (result.stdout ?? "").trim();
    const helperTimedOut = /MECHANISM_ERROR=ACL_REVOKE_TIMEOUT/.test(stdout);
    throw new IsolationError(
      "ISOLATION_REQUIRED",
      `the isolation mechanism could not revoke its cached grants (helper exit ${String(result.status)}: ` +
        `${stdout}).`,
      helperTimedOut ? timeoutReason : "ACL_OPERATION_FAILED",
    );
  }
}

/** Collect the sandbox's output directory back into CAS through the FP28 writer. */ export function ingestSandboxOutputs(
  connection: ProjectStoreConnection,
  casRoot: string,
  projectId: string,
  outputDir: string,
  outputKind: AssetKind,
  maxOutputBytes: number,
  maxOutputFiles: number,
): string[] {
  let names: string[];
  try {
    // FP30-FIX-02 §6 item 10: enumerate with dirent types so a symlink/junction is
    // refused without being followed (a path-based re-read after a check is a TOCTOU).
    names = readdirSync(outputDir, { withFileTypes: true })
      .filter((entry) => {
        if (entry.isSymbolicLink()) {
          throw new IsolationError(
            "ISOLATION_OUTPUT_INVALID",
            `sandbox output ${entry.name} is a symbolic link/junction; refused.`,
          );
        }
        return true;
      })
      .map((entry) => entry.name);
  } catch (error) {
    if (error instanceof IsolationError) throw error;
    throw new IsolationError(
      "ISOLATION_OUTPUT_INVALID",
      `cannot enumerate the output directory: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const files: string[] = [];
  for (const name of names) {
    const path = join(outputDir, name);
    // readdir names never contain a separator, so `path` stays inside outputDir;
    // open the descriptor and refuse a non-regular file before ingestAsset re-reads
    // it under its own I-3 policy.
    const bytes = readRegularFileNoFollow(
      path,
      `sandbox output ${name}`,
      "ISOLATION_OUTPUT_INVALID",
    );
    void bytes;
    files.push(path);
  }
  if (files.length > maxOutputFiles) {
    throw new IsolationError(
      "SANDBOX_LIMIT",
      `the sandbox produced ${files.length} output files, over the ${maxOutputFiles} ceiling.`,
    );
  }
  const refs: string[] = [];
  for (const file of files) {
    try {
      const admitted = ingestAsset(
        connection,
        casRoot,
        { projectId, source: file, declaredKind: outputKind },
        { allowedSourceRoots: [outputDir], maxBytes: maxOutputBytes },
      );
      refs.push(admitted.ref);
    } catch (error) {
      if (error instanceof MediaAssetError) {
        throw new IsolationError(
          "ISOLATION_OUTPUT_INVALID",
          `sandbox output ${file} failed ingest (I-3/I-10): ${error.message}`,
        );
      }
      throw error;
    }
  }
  return refs;
}

/** Default per-output byte ceiling (mirrors the shared CAS object ceiling). */
export const DEFAULT_MAX_OUTPUT_BYTES = MAX_INGEST_BYTES;
/** Default maximum number of output files per job. */
export const DEFAULT_MAX_OUTPUT_FILES = 64;

/** The subset of launcher fields the sandbox runtime needs. */
export type SandboxLauncher = Pick<
  LauncherDefinition,
  "kind" | "command" | "argTemplate" | "outputKinds"
>;
