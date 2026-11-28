// FP30-untrusted-ingest-isolation — the gate API (ACR-FACTORY-FP30-001 §6 item 1;
// node document §9).
//
// `createIsolationHost(config)` binds a closed launcher registry to the FP28
// store (materialize/ingest) and the sandbox helper; `runIsolated(job, inputs,
// limits)` is the only way to execute externally sourced content. Isolation is
// default-on and cannot be disabled: the config exposes no opt-out, and a run
// whose helper cannot be launched fails closed with `ISOLATION_REQUIRED` (there
// is no unisolated fallback, I-14). Outputs re-enter the project only as CAS
// refs through `ingestAsset`; no path, code or shell handle is returned.
import { isCasHash, type ProjectStoreConnection } from "@motion/project-store";

import { mintCallContext, type CallContext } from "./call-context.js";
import { IsolationError, type IsolationReasonCode } from "./errors.js";
import { assertSandboxOutcome } from "./outcome.js";
import { renderArgv, type IsolationRegistry, type LauncherDefinition } from "./registry.js";
import { assertRuntimeRootsClear, validateRuntimeRoots } from "./runtime-roots.js";
import { assertJobParams } from "./schema.js";
import {
  ACL_DISPOSE_BUDGET_MS,
  ACL_GRANT_BUDGET_MS,
  ACL_SWEEP_BUDGET_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  assertPhaseBudget,
  createSandboxDirs,
  grantRecoveryPathFor,
  ingestSandboxOutputs,
  removeSandboxDirs,
  revokeRuntimeRootGrants,
  runSandbox,
  stageInputs,
  type GrantLifetime,
  type SandboxRunResult,
} from "./sandbox.js";

/** Per-run resource limits (I-4). No value may be zero or negative. */
export interface IsolationLimits {
  readonly maxMemoryBytes: number;
  /**
   * FP30-FIX-02: the WHOLE-JOB committed-memory cap in bytes (host-only). Defaults
   * to `maxMemoryBytes` and may never be smaller than it; a job counts committed
   * memory summed over every process in the job, unlike the per-process cap.
   */
  readonly maxJobMemoryBytes?: number;
  readonly maxProcessCount: number;
  readonly maxWallClockMs: number;
  readonly maxOutputBytes: number;
  readonly maxOutputFiles: number;
}

/** A job: a `kind` from the closed registry plus bounded, schema-validated params. */
export interface IsolationJob {
  readonly kind: string;
  readonly params: unknown;
}

/** Host configuration (all values are host-supplied; none come from a caller). */
export interface IsolationHostConfig {
  readonly registry: IsolationRegistry;
  readonly projectId: string;
  readonly connection: ProjectStoreConnection;
  readonly casRoot: string;
  /** Host-configured sandbox helper executable (like KINOCUT_BIN). */
  readonly sandboxHelperPath: string;
  readonly appContainerName: string;
  /** An existing directory under which fresh sandbox trees are created. */
  readonly stagingRoot: string;
  /**
   * FP30-FIX-01: host-configured decoder RUNTIME ROOTS. Directories the sandbox
   * additionally grants the container read+execute on (never write) so an
   * interpreted decoder (kinocut's Python venv plus its base interpreter) can
   * start. HOST-supplied only — never from a caller, job, params or model; and
   * absent/empty reproduces the exact pre-fix behavior. Validated fail-closed by
   * {@link validateRuntimeRoots}. See §14 of the corrective node document.
   */
  readonly runtimeRoots?: readonly string[];
  /**
   * FP29-FIX-01 (ACR-FACTORY-FP29-FIX-01-001 section 6 items 10 and 12): the
   * independent per-phase ACL budgets in ms. Each defaults to, and may be LOWERED
   * but never raised above, 90 s: the grant phase of a run, the startup sweep and
   * the `dispose()` revoke. They are phase caps, not an extension of the 120 s
   * sandboxed-child limit (`limits.maxWallClockMs`), which is unchanged.
   */
  readonly grantBudgetMs?: number;
  readonly sweepBudgetMs?: number;
  readonly disposeBudgetMs?: number;
  /**
   * FP29-FIX-01 (item 12): the lifetime tag of this host's runtime-root grants.
   * `temporary` (the default) is released by `dispose()` and the startup sweep. A
   * `persistent` grant (designed under ACR-FACTORY-FP29-FIX-02-001, not implemented
   * here) is never revoked by an ordinary task's `dispose()` or by the sweep.
   */
  readonly runtimeRootLifetime?: GrantLifetime;
  /**
   * FP29-FIX-01 (item 9): the host-owned write-ahead record of runtime-root grants
   * (a file under the staging root by default). A grant that is killed or times out
   * stays recorded so the next sweep can release it.
   */
  readonly grantRecoveryPath?: string;
  readonly maxInputBytes?: number;
  readonly maxParamsBytes?: number;
  readonly maxManifestBytes?: number;
  readonly now?: () => number;
}

/** A successful gated run: outputs as CAS refs plus the unforgeable call context. */
export interface IsolatedResult {
  readonly callContext: CallContext;
  readonly outputs: readonly string[];
  readonly jobId: string;
}

/** The gate: a bound host whose `runIsolated` is the only execution entry. */
export interface IsolationHost {
  readonly hostId: string;
  runIsolated(
    job: IsolationJob,
    inputs: readonly string[],
    limits: IsolationLimits,
  ): IsolatedResult;
  /**
   * FP30-FIX-02 §6 item 6: release the cached runtime-root grants this host's
   * container SID holds. Runtime-root grants are cached across jobs (spike S1
   * measured a recursive revoke at ~149 s on the real venv, far outside budget);
   * the host lifecycle owns them, and creation sweeps a stale SID.
   *
   * FP29-FIX-01: idempotent after a SUCCESSFUL revoke; a revoke that times out or
   * fails throws a typed `ISOLATION_REQUIRED` (reason `ACL_DISPOSE_TIMEOUT` /
   * `ACL_OPERATION_FAILED`) and the next call tries again, so a failed dispose is
   * never a silent success. A `persistent` lifetime is never revoked here.
   */
  dispose(): void;
}

/**
 * Startup sweep bookkeeping: one sweep per (helper, container) per process. The
 * sweep is cheap when the SID is absent (the helper checks the root's ACL first)
 * and removes grants left by a host that crashed before `dispose()`.
 */
const sweptHosts = new Set<string>();

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new IsolationError("ISOLATION_INVALID_JOB", `${name} must be a positive safe integer.`);
  }
}

/**
 * FP29-FIX-01 (ACR item 2, 3, 10): classify an ACL-lifecycle failure of a `run`
 * from the raw helper facts. The whole accept/reject decision stays in the pure
 * `assertSandboxOutcome`; this only attaches the typed reason to its
 * `ISOLATION_REQUIRED` error and keeps the helper's own message for diagnosis.
 */
function reasonOf(result: SandboxRunResult): IsolationReasonCode | null {
  if (result.spawnErrorCode === "ETIMEDOUT") return "HELPER_BACKSTOP_TIMEOUT";
  const mechanism = result.mechanismError ?? "";
  if (mechanism.startsWith("ACL_GRANT_TIMEOUT")) return "ACL_GRANT_TIMEOUT";
  if (mechanism.startsWith("GRANT_RECORD_UNWRITABLE")) return "GRANT_RECORD_UNWRITABLE";
  if (/^icacls /.test(mechanism)) return "ACL_OPERATION_FAILED";
  return null;
}

function assertOutcomeWithReason(result: SandboxRunResult, limits: IsolationLimits): void {
  try {
    assertSandboxOutcome(result, limits);
  } catch (error) {
    if (error instanceof IsolationError && error.code === "ISOLATION_REQUIRED") {
      const reason = reasonOf(result);
      if (reason !== null) {
        const detail = result.mechanismError === null ? "" : ` [${result.mechanismError}]`;
        throw new IsolationError(error.code, `${error.message}${detail}`, reason);
      }
    }
    throw error;
  }
}

function assertLimits(limits: IsolationLimits): void {
  assertPositiveInteger("maxMemoryBytes", limits.maxMemoryBytes);
  if (limits.maxJobMemoryBytes !== undefined) {
    assertPositiveInteger("maxJobMemoryBytes", limits.maxJobMemoryBytes);
    if (limits.maxJobMemoryBytes < limits.maxMemoryBytes) {
      throw new IsolationError(
        "ISOLATION_INVALID_JOB",
        `maxJobMemoryBytes (${limits.maxJobMemoryBytes}) must be >= maxMemoryBytes (${limits.maxMemoryBytes}); a job cap smaller than the per-process cap would be unsound.`,
      );
    }
  }
  assertPositiveInteger("maxProcessCount", limits.maxProcessCount);
  assertPositiveInteger("maxWallClockMs", limits.maxWallClockMs);
  assertPositiveInteger("maxOutputBytes", limits.maxOutputBytes);
  assertPositiveInteger("maxOutputFiles", limits.maxOutputFiles);
}

/**
 * Build the isolation gate. The returned host is the only caller-visible entry;
 * {@link assertIsolated} (exported separately) is what dependents call with the
 * {@link IsolatedResult.callContext} they receive here.
 */
export function createIsolationHost(config: IsolationHostConfig): IsolationHost {
  if (typeof config.projectId !== "string" || config.projectId.length === 0) {
    throw new IsolationError("ISOLATION_INVALID_JOB", "projectId must be a non-empty string.");
  }
  if (typeof config.sandboxHelperPath !== "string" || config.sandboxHelperPath.length === 0) {
    throw new IsolationError(
      "ISOLATION_INVALID_JOB",
      "sandboxHelperPath must be a non-empty string.",
    );
  }
  if (typeof config.stagingRoot !== "string" || config.stagingRoot.length === 0) {
    throw new IsolationError("ISOLATION_INVALID_JOB", "stagingRoot must be a non-empty path.");
  }
  const maxInputBytes = config.maxInputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const maxParamsBytes = config.maxParamsBytes;
  const maxManifestBytes = config.maxManifestBytes;
  // Host-configured decoder runtime roots, validated once, fail-closed (I-14).
  const runtimeRoots = validateRuntimeRoots(config.runtimeRoots, {
    stagingRoot: config.stagingRoot,
  });
  const hostId = `${config.projectId}:isolation`;
  // FP29-FIX-01: the independent phase budgets (lowerable, never raisable), the
  // grant lifetime tag and the write-ahead grant record.
  const grantBudgetMs = config.grantBudgetMs ?? ACL_GRANT_BUDGET_MS;
  const sweepBudgetMs = config.sweepBudgetMs ?? ACL_SWEEP_BUDGET_MS;
  const disposeBudgetMs = config.disposeBudgetMs ?? ACL_DISPOSE_BUDGET_MS;
  assertPhaseBudget("grantBudgetMs", grantBudgetMs, ACL_GRANT_BUDGET_MS);
  assertPhaseBudget("sweepBudgetMs", sweepBudgetMs, ACL_SWEEP_BUDGET_MS);
  assertPhaseBudget("disposeBudgetMs", disposeBudgetMs, ACL_DISPOSE_BUDGET_MS);
  const lifetime: GrantLifetime = config.runtimeRootLifetime ?? "temporary";
  if (lifetime !== "temporary" && lifetime !== "persistent") {
    throw new IsolationError(
      "ISOLATION_INVALID_JOB",
      "runtimeRootLifetime must be 'temporary' or 'persistent'.",
    );
  }
  const recoveryRecordPath =
    config.grantRecoveryPath ?? grantRecoveryPathFor(config.stagingRoot, config.appContainerName);

  // FP30-FIX-02 §6 item 6: sweep the container SID a crashed previous host may
  // have left on the runtime roots. One sweep per (helper, container) per process;
  // the helper checks each root's ACL first, so a clean start is cheap.
  const sweepKey = `${config.sandboxHelperPath}\u0000${config.appContainerName}`;
  if (runtimeRoots.length > 0 && !sweptHosts.has(sweepKey)) {
    revokeRuntimeRootGrants({
      helperPath: config.sandboxHelperPath,
      appContainerName: config.appContainerName,
      runtimeRoots,
      phase: "sweep",
      budgetMs: sweepBudgetMs,
      recoveryRecordPath,
    });
    sweptHosts.add(sweepKey);
  }

  let disposed = false;
  function dispose(): void {
    if (disposed) return;
    // A persistent grant is never released by an ordinary task's dispose().
    if (lifetime === "persistent") {
      disposed = true;
      return;
    }
    // `disposed` flips only AFTER a successful revoke: a revoke that timed out or
    // failed may have left grants behind, so the next call must try again.
    revokeRuntimeRootGrants({
      helperPath: config.sandboxHelperPath,
      appContainerName: config.appContainerName,
      runtimeRoots,
      phase: "dispose",
      budgetMs: disposeBudgetMs,
      recoveryRecordPath,
    });
    disposed = true;
  }

  function resolveLauncher(kind: string): LauncherDefinition {
    const launcher = config.registry.get(kind);
    if (launcher === undefined) {
      throw new IsolationError(
        "ISOLATION_UNKNOWN_KIND",
        `job kind ${JSON.stringify(kind)} is not in the closed launcher registry.`,
      );
    }
    return launcher;
  }

  function runIsolated(
    job: IsolationJob,
    inputs: readonly string[],
    limits: IsolationLimits,
  ): IsolatedResult {
    assertLimits(limits);
    const launcher = resolveLauncher(job.kind);
    assertJobParams(job.params, launcher.validateParams, maxParamsBytes);
    for (const ref of inputs) {
      if (!isCasHash(ref)) {
        throw new IsolationError(
          "ISOLATION_INVALID_JOB",
          `input ${JSON.stringify(ref)} is not a "sha256:" content handle.`,
        );
      }
    }

    const dirs = createSandboxDirs(config.stagingRoot);
    try {
      assertRuntimeRootsClear(runtimeRoots, [dirs.root, dirs.inputDir, dirs.outputDir]);
      stageInputs(
        config.connection,
        config.casRoot,
        config.projectId,
        inputs,
        dirs.inputDir,
        maxInputBytes,
      );

      const argv = renderArgv(launcher.argTemplate, dirs.inputDir, dirs.outputDir);
      const result = runSandbox({
        helperPath: config.sandboxHelperPath,
        appContainerName: config.appContainerName,
        command: launcher.command,
        argv,
        inputDir: dirs.inputDir,
        outputDir: dirs.outputDir,
        runtimeRoots,
        maxMemoryBytes: limits.maxMemoryBytes,
        maxJobMemoryBytes: limits.maxJobMemoryBytes ?? limits.maxMemoryBytes,
        maxProcessCount: limits.maxProcessCount,
        maxWallClockMs: limits.maxWallClockMs,
        maxManifestBytes: maxManifestBytes ?? 8 * 1024,
        grantBudgetMs,
        recoveryRecordPath,
        runtimeRootLifetime: lifetime,
      });

      // Fail closed when the mechanism cannot be launched or enforced (I-14): the
      // whole post-spawn decision lives in the pure, unit-tested `assertSandboxOutcome`
      // (FP30-FIX-02 §6 item 1). There is deliberately no unisolated fallback path.
      assertOutcomeWithReason(result, limits);

      const outputs = ingestSandboxOutputs(
        config.connection,
        config.casRoot,
        config.projectId,
        dirs.outputDir,
        launcher.outputKinds[0]!,
        limits.maxOutputBytes,
        limits.maxOutputFiles,
      );

      const jobId = job.kind;
      return { callContext: mintCallContext(hostId, jobId), outputs, jobId };
    } finally {
      removeSandboxDirs(dirs);
    }
  }

  return { hostId, runIsolated, dispose };
}
