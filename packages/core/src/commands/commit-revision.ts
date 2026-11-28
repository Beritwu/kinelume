// N02-06 `commitRevision` — node document §6 command table.
//
// Reconstructs the current Project + Shots document, then calls N02-03's
// `insertRevision` (which reuses `computeSnapshotHash`) to append a new revision
// whose parent is the current chain tip. Revision creation is the only place a
// new `project_revisions` row is appended.
//
// Finding N02-03 F-01: `project_revisions.parent_revision_id` is a global foreign
// key that does not scope the parent to the same project, and N02-03's
// `insertRevision` is a frozen low-level primitive that must not add validation
// (N02-03 node §8). Because this command layer is the sole legitimate revision
// appender, it enforces the invariant here: every non-null parent link in a
// project's chain — the one about to be appended included — must reference an
// existing revision that belongs to the same project. A cross-project parent
// would otherwise make `listRevisionHistory` silently truncate the chain.
import type {
  ProjectSnapshot,
  ProjectStoreConnection,
  RevisionRecord,
} from "@motion/project-store";
import { getLatestRevision, getRevision, insertRevision } from "@motion/project-store";

import { carrySceneBindings } from "../motion-scene/carry-forward.js";
import { CommandValidationError, ProjectNotFoundError } from "./errors.js";
import { readProjectEntity } from "./read-model.js";
import type { SerializeLock } from "../serialize-lock.js";
import type { CommitRevisionInput } from "./types.js";

interface RevisionParentRow {
  readonly revision_id: string;
  readonly parent_revision_id: string | null;
}

/**
 * Returns `parentRevisionId` when it is non-null but does not exist or belongs to
 * a different project; otherwise `null`.
 */
function invalidParentRevision(
  connection: ProjectStoreConnection,
  projectId: string,
  parentRevisionId: string | null,
): string | null {
  if (parentRevisionId === null) {
    return null;
  }
  const parent = getRevision(connection, parentRevisionId);
  if (parent === null || parent.projectId !== projectId) {
    return parentRevisionId;
  }
  return null;
}

/**
 * Fails closed when any parent link already recorded for `projectId` is missing
 * or cross-project. The link this command is about to append is the current tip
 * (a revision of the same project by construction), so validating the existing
 * rows also covers the new link.
 */
function assertProjectRevisionParentsInProject(
  connection: ProjectStoreConnection,
  projectId: string,
): void {
  const rows = connection.db
    .prepare("SELECT revision_id, parent_revision_id FROM project_revisions WHERE project_id = ?")
    .all(projectId) as unknown as RevisionParentRow[];
  for (const row of rows) {
    const invalid = invalidParentRevision(connection, projectId, row.parent_revision_id);
    if (invalid !== null) {
      throw new CommandValidationError("commitRevision", [
        `/parentRevisionId: revision ${JSON.stringify(row.revision_id)} links to ` +
          `${JSON.stringify(invalid)}, which does not exist or belongs to a different project`,
      ]);
    }
  }
}

export async function commitRevisionCommand(
  connection: ProjectStoreConnection,
  lock: SerializeLock,
  input: CommitRevisionInput,
): Promise<RevisionRecord> {
  return lock.runExclusive(() => {
    const project = readProjectEntity(connection, input.projectId);
    if (project === null) {
      throw new ProjectNotFoundError("commitRevision", input.projectId);
    }
    assertProjectRevisionParentsInProject(connection, input.projectId);
    const parent = getLatestRevision(connection, input.projectId);

    connection.db.exec("BEGIN");
    try {
      const record = insertRevision(connection, {
        projectId: input.projectId,
        snapshot: project as unknown as ProjectSnapshot,
        parentRevisionId: parent !== null ? parent.revisionId : null,
      });
      // FP52 §6 item 6 (Q11 = B): the previous head is the revision this
      // command already treats as the parent; copy its bindings for every
      // marker in the new snapshot inside the same transaction.
      carrySceneBindings(
        connection,
        input.projectId,
        parent !== null ? parent.revisionId : null,
        record.revisionId,
        project,
      );
      connection.db.exec("COMMIT");
      return record;
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
  });
}
