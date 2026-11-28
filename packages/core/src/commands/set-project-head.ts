// ACR-001 / N02-EXT-01 `setProjectHeadIfHead` — compare-and-swap head rollback.
//
// Extended onto the N02-06 §9 command surface (see ./index.ts). AI-16's
// `rollback` invariant ("把项目指针指回旧修订，无需反向重放"; 14-repair-safety.md R3)
// is a single move of the canonical `project_heads` pointer — no reverse replay
// and no re-insertion of an old snapshot (which content addressing makes
// impossible). The move is itself CAS-guarded: it only applies when the current
// head still equals `expectedHeadRevisionId`, so a rollback can never clobber a
// head that a concurrent command advanced in the meantime.
import type { ProjectHeadRecord, ProjectStoreConnection } from "@motion/project-store";
import { getProjectHead, getRevision, upsertProjectHead } from "@motion/project-store";

import { ProjectNotFoundError, RevisionNotFoundError, StaleRevisionError } from "./errors.js";
import { readProjectEntity } from "./read-model.js";
import type { SerializeLock } from "../serialize-lock.js";
import type { SetProjectHeadIfHeadInput } from "./types.js";

export async function setProjectHeadIfHeadCommand(
  connection: ProjectStoreConnection,
  lock: SerializeLock,
  input: SetProjectHeadIfHeadInput,
): Promise<ProjectHeadRecord> {
  return lock.runExclusive(() => {
    const project = readProjectEntity(connection, input.projectId);
    if (project === null) {
      throw new ProjectNotFoundError("setProjectHeadIfHead", input.projectId);
    }

    const head = getProjectHead(connection, input.projectId);
    const actualHeadRevisionId = head === null ? null : head.revisionId;
    if (actualHeadRevisionId !== input.expectedHeadRevisionId) {
      throw new StaleRevisionError(
        "setProjectHeadIfHead",
        input.projectId,
        input.expectedHeadRevisionId,
        actualHeadRevisionId,
      );
    }

    // The target must be a revision of *this* project (a revision id is globally
    // unique, so existence plus ownership fully validates the pointer target).
    const target = getRevision(connection, input.targetRevisionId);
    if (target === null || target.projectId !== input.projectId) {
      throw new RevisionNotFoundError("setProjectHeadIfHead", input.targetRevisionId);
    }

    // Single pointer UPDATE under the serialize lock; already atomic.
    return upsertProjectHead(connection, {
      projectId: input.projectId,
      revisionId: input.targetRevisionId,
    });
  });
}
