// N07-03-repair-execution-rollback — rollback (CAS-guarded project-head move).
//
// Sources of truth:
//   - docs/research/motion-mcp-arch-review/14-repair-safety.md §2.3 / R3: "把项目
//     指针指回旧修订，无需反向重放".
//   - docs/construction/ARCHITECTURE.md §2.4 AI-16 (`rollback` invariant).
//   - Node doc docs/construction/N07-repair/N07-03-repair-execution-rollback.md
//     §6.5/§7.
//   - ACR-001 (APPROVED WITH AMENDMENT): rollback MUST be CAS-guarded. The
//     amendment replaced the unconditional pointer switch with
//     `setProjectHeadIfHead({ projectId, expectedHeadRevisionId, targetRevisionId })`
//     so a rollback can never clobber a head that a concurrent command advanced.
//     The amendment's worked example is binding: if a repair was based on R10 and
//     the head has since become R12, rolling back to R10 must be REFUSED. The
//     caller therefore supplies the head it believes it is rolling back from;
//     N07-03 does not silently read "whatever the head is now" and accept it.
//
// The rollback is a single move of the canonical `project_heads` pointer: no
// reverse replay and no re-insertion of an old snapshot (which content
// addressing makes impossible — see ACR-001 §2). All writes flow through the
// single-writer `@motion/project-store` Command API (AI-02).

import { getLatestRevision, getRevision } from "@motion/project-store";

import { RepairExecutionError, type RepairExecutionPorts } from "./execution.js";
import type { RollbackPoint } from "./invariants.js";

/** Options for {@link rollback} (node §9, amended by ACR-001 to require CAS). */
export interface RollbackOptions {
  readonly ports: RepairExecutionPorts;
  /**
   * The head the caller believes the project is on (normally the `new_revision`
   * of the repair being undone). The pointer move is rejected with
   * `stale-revision` unless the canonical head still equals this value, so a
   * rollback can never discard a concurrently advanced head.
   */
  readonly expectedHeadRevisionId: string;
}

/**
 * Roll the project head back to `rollbackPoint.revision_handle` (node §6.5),
 * CAS-guarded from `options.expectedHeadRevisionId` (ACR-001 amendment). The
 * target revision must exist and belong to the same project.
 */
export async function rollback(
  rollbackPoint: RollbackPoint,
  options: RollbackOptions,
): Promise<void> {
  const { connection, commands } = options.ports;
  const projectId = rollbackPoint.revision_handle.project_id;
  const targetRevisionId = rollbackPoint.revision_handle.revision_id;

  const target = getRevision(connection, targetRevisionId);
  if (target === null || target.projectId !== projectId) {
    throw new RepairExecutionError(
      "rollback-target-missing",
      `Rollback target revision ${JSON.stringify(targetRevisionId)} does not exist in project ` +
        `${JSON.stringify(projectId)}; refusing to move the head.`,
    );
  }

  const head = getLatestRevision(connection, projectId);
  if (head === null) {
    throw new RepairExecutionError(
      "invalid-rollback-point",
      `Project ${JSON.stringify(projectId)} has no current head; cannot roll back.`,
    );
  }

  // CAS: only move if the head is still the caller's expected head. If another
  // command advanced it, `setProjectHeadIfHead` rejects with `stale-revision`
  // and writes nothing.
  await commands.setProjectHeadIfHead({
    projectId,
    expectedHeadRevisionId: options.expectedHeadRevisionId,
    targetRevisionId,
  });
}
