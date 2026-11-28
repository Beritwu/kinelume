// M2 + S5 (VM-REQ-PRODUCTION-ASSETS-001 P1/P2; VM-REQ-RUNTIME-ASSET-SEPARATION-001
// A13/A14/A15) — Core unified production lifecycle coordinator shared by
// single-shot export, multi-shot sequence export and standalone media generation.
//
// Guarantees:
//   - Persistent run created BEFORE prepare / TTS / render (AC-01 / RA-13);
//   - Internal InvocationContext (`callerScope` + optional requestToken, AC-02)
//     never alters the 9 frozen model-visible MCP tool schemas;
//   - Four separately persisted stages: requested -> resolved -> executed ->
//     result (RA-13/RA-14). `execute` receives the exact frozen `resolved` plan
//     that was written to CAS, never a re-resolution against the live head;
//   - Idempotent replay is resolved by request token before the current head is
//     interpreted; the fingerprint conflict fails closed (RA-15);
//   - Every retry appends a fresh attempt + worker lease; older attempts can no
//     longer complete the run (RA-15);
//   - The archive verifies the whole required closure against real CAS bytes and
//     is an independent axis: a succeeded execution whose archive faults stays
//     succeeded + pending-recovery and can be finished without re-executing
//     (RA-16/RA-17).

import {
  createProductionStore,
  ProductionStoreError,
  type ProductionAttemptRecord,
  type ProductionOperation,
  type ProductionRetentionEntry,
  type ProductionRunRecord,
  type ProductionStore,
  type ProjectStoreConnection,
} from "@motion/project-store";

/** Internal host invocation context (never exposed as a model-visible tool param). */
export interface InvocationContext {
  readonly callerScope: string;
  readonly requestToken?: string;
}

export interface ManagedProductionHooks<TResult> {
  /**
   * Prepare/resolve inputs (TTS, media, baked cues) and return the COMPLETE
   * frozen execution plan. The returned object is written to CAS and handed
   * back to `execute` unchanged.
   */
  readonly prepare: () => Promise<{
    readonly resolvedSnapshot: Readonly<Record<string, unknown>>;
    readonly requiredDependencies?: readonly ProductionRetentionEntry[];
  }>;
  /** Execute render/export using the frozen resolved plan — never the live head. */
  readonly execute: (resolvedSnapshot: Readonly<Record<string, unknown>>) => Promise<{
    readonly value: TResult;
    readonly executedIdentity: Readonly<Record<string, unknown>>;
    readonly resultManifest: Readonly<Record<string, unknown>>;
    readonly receipt: Readonly<Record<string, unknown>>;
    readonly retentionEntries: readonly ProductionRetentionEntry[];
  }>;
}

export interface ManagedProductionOutcome<TResult> {
  readonly run: ProductionRunRecord;
  readonly attempt: ProductionAttemptRecord;
  readonly idempotentHit: boolean;
  readonly value?: TResult;
  readonly error?: Error;
  /**
   * Set when execution succeeded but the archive could not be completed. The
   * run is then `executionStatus: "succeeded"` + `archiveStatus:
   * "pending-recovery"`; `recoverManagedProductionArchive` finishes it without
   * re-running `execute` (RA-17).
   */
  readonly archiveError?: Error;
}

export interface ManagedProductionDeps {
  readonly connection: ProjectStoreConnection;
  readonly casRoot: string;
  readonly store?: ProductionStore;
}

function asError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

async function runAttempt<TResult>(
  store: ProductionStore,
  runId: string,
  attempt: ProductionAttemptRecord,
  hooks: ManagedProductionHooks<TResult>,
): Promise<ManagedProductionOutcome<TResult>> {
  const workerLeaseId = attempt.workerLeaseId ?? undefined;
  const fence = workerLeaseId !== undefined ? { workerLeaseId } : {};

  let prepared: Awaited<ReturnType<ManagedProductionHooks<TResult>["prepare"]>> | undefined;
  let resolvedRun: ProductionRunRecord;
  try {
    prepared = await hooks.prepare();
    resolvedRun = store.recordResolvedStage({
      runId,
      attemptId: attempt.attemptId,
      resolvedSnapshot: prepared.resolvedSnapshot,
      ...(prepared.requiredDependencies !== undefined
        ? { requiredDependencies: prepared.requiredDependencies }
        : {}),
      ...fence,
    });
  } catch (err) {
    const error = asError(err);
    const failedRun = store.recordResultStage({
      runId,
      attemptId: attempt.attemptId,
      executionStatus: "failed",
      failureReason: `prepare-failed: ${error.message}`,
      retentionEntries: prepared?.requiredDependencies ?? [],
      ...fence,
    });
    try {
      const archived = store.archiveRun({ runId, attemptId: attempt.attemptId, ...fence });
      return {
        run: archived,
        attempt: store.getAttemptById(attempt.attemptId) ?? attempt,
        idempotentHit: false,
        error,
      };
    } catch (archiveErr) {
      return {
        run: store.getRunById(failedRun.runId) ?? failedRun,
        attempt: store.getAttemptById(attempt.attemptId) ?? attempt,
        idempotentHit: false,
        error,
        archiveError: asError(archiveErr),
      };
    }
  }

  // The executor consumes the exact frozen object handed to it here. Mutating
  // the live project head after `prepare` cannot change this call.
  let exec: Awaited<ReturnType<ManagedProductionHooks<TResult>["execute"]>>;
  try {
    exec = await hooks.execute(prepared.resolvedSnapshot);
  } catch (err) {
    const error = asError(err);
    const failedRun = store.recordResultStage({
      runId,
      attemptId: attempt.attemptId,
      executionStatus: "failed",
      failureReason: `execute-failed: ${error.message}`,
      retentionEntries: prepared.requiredDependencies ?? [],
      ...fence,
    });
    try {
      const archived = store.archiveRun({ runId, attemptId: attempt.attemptId, ...fence });
      return {
        run: archived,
        attempt: store.getAttemptById(attempt.attemptId) ?? attempt,
        idempotentHit: false,
        error,
      };
    } catch (archiveErr) {
      return {
        run: store.getRunById(failedRun.runId) ?? failedRun,
        attempt: store.getAttemptById(attempt.attemptId) ?? attempt,
        idempotentHit: false,
        error,
        archiveError: asError(archiveErr),
      };
    }
  }

  // Execution succeeded. Persist the executed stage + result stage, then archive
  // on its own axis.
  store.recordExecutedStage({
    runId,
    attemptId: attempt.attemptId,
    executedIdentity: exec.executedIdentity,
    consumedResolvedRef: resolvedRun.resolvedSnapshotRef,
    ...fence,
  });
  const resultRun = store.recordResultStage({
    runId,
    attemptId: attempt.attemptId,
    executionStatus: "succeeded",
    executedIdentity: exec.executedIdentity,
    resultManifest: exec.resultManifest,
    receipt: exec.receipt,
    retentionEntries: exec.retentionEntries,
    ...fence,
  });
  try {
    const archived = store.archiveRun({ runId, attemptId: attempt.attemptId, ...fence });
    return {
      run: archived,
      attempt: store.getAttemptById(attempt.attemptId) ?? attempt,
      idempotentHit: false,
      value: exec.value,
    };
  } catch (archiveErr) {
    // A succeeded render is NEVER reported as a render failure. The archive axis
    // is pending-recovery; recovery completes it without re-running execute.
    return {
      run: store.getRunById(resultRun.runId) ?? resultRun,
      attempt: store.getAttemptById(attempt.attemptId) ?? attempt,
      idempotentHit: false,
      value: exec.value,
      archiveError: asError(archiveErr),
    };
  }
}

/**
 * Execute a single-shot, sequence or media-generation production under the
 * mandatory persistent lifecycle. Failures during prepare or execute are durably
 * archived rather than silently dropped.
 */
export async function runManagedProduction<TResult>(
  deps: ManagedProductionDeps,
  input: {
    readonly projectId: string;
    readonly operation: ProductionOperation;
    readonly context: InvocationContext;
    readonly requestPayload: Readonly<Record<string, unknown>>;
    readonly baseRevisionId?: string | null;
    readonly workerLeaseId?: string | null;
  },
  hooks: ManagedProductionHooks<TResult>,
): Promise<ManagedProductionOutcome<TResult>> {
  const store = deps.store ?? createProductionStore(deps.connection, deps.casRoot);
  const begun = store.beginRun({
    projectId: input.projectId,
    operation: input.operation,
    callerScope: input.context.callerScope,
    ...(input.context.requestToken !== undefined
      ? { requestToken: input.context.requestToken }
      : {}),
    requestPayload: input.requestPayload,
    baseRevisionId: input.baseRevisionId ?? null,
    ...(input.workerLeaseId !== undefined ? { workerLeaseId: input.workerLeaseId } : {}),
  });

  if (begun.idempotentHit) {
    return { run: begun.run, attempt: begun.attempt, idempotentHit: true };
  }

  return runAttempt(store, begun.run.runId, begun.attempt, hooks);
}

/**
 * Start a NEW attempt on an existing run (RA-15). The previous attempt's stage
 * refs and receipt are preserved verbatim; the new attempt receives its own
 * requested ref and worker lease and becomes the run's active attempt.
 */
export async function retryManagedProduction<TResult>(
  deps: ManagedProductionDeps,
  input: {
    readonly runId: string;
    readonly workerLeaseId?: string | null;
  },
  hooks: ManagedProductionHooks<TResult>,
): Promise<ManagedProductionOutcome<TResult>> {
  const store = deps.store ?? createProductionStore(deps.connection, deps.casRoot);
  const run = store.getRunById(input.runId);
  if (run === null) {
    throw new ProductionStoreError(
      "RUN_NOT_FOUND",
      `Production run ${input.runId} does not exist.`,
    );
  }
  const attempt = store.startRetryAttempt(run.runId, input.workerLeaseId ?? null);
  return runAttempt(store, run.runId, attempt, hooks);
}

/**
 * Finish the archive of a run whose execution already succeeded but whose
 * archive faulted (RA-17). Re-reads the persisted stage refs and the full
 * required closure; `execute` is never called again.
 */
export function recoverManagedProductionArchive(
  deps: ManagedProductionDeps,
  runId: string,
): ProductionRunRecord {
  const store = deps.store ?? createProductionStore(deps.connection, deps.casRoot);
  return store.recoverPendingArchive(runId);
}
