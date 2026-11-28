// ACR-001 / N02-EXT-01 `commitRevisionIfHead` — compare-and-swap revision commit.
//
// Extended onto the N02-06 §9 command surface (see ./index.ts). It commits the
// current Project state as a new revision only when the project's canonical head
// still equals `expectedHeadRevisionId`. This is the atomic primitive AI-16's
// `base revision` invariant needs (14-repair-safety.md R1): a repair's base is
// validated with CAS and a concurrent advance yields `stale-revision` rather than
// a silent overwrite.
//
// Atomicity: the whole check + append + head move runs inside one call to the
// shared single-writer serialize lock (./serialize-lock.ts) and one SQLite
// transaction, so no other command (on this connection) can advance the head
// between the read and the write.
import type {
  ProjectSnapshot,
  ProjectStoreConnection,
  RevisionRecord,
} from "@motion/project-store";
import { getProjectHead, insertRevision } from "@motion/project-store";

import { carrySceneBindings } from "../motion-scene/carry-forward.js";
import { ProjectNotFoundError, StaleRevisionError } from "./errors.js";
import { readProjectEntity } from "./read-model.js";
import type { SerializeLock } from "../serialize-lock.js";
import type { CommitRevisionIfHeadInput } from "./types.js";

export async function commitRevisionIfHeadCommand(
  connection: ProjectStoreConnection,
  lock: SerializeLock,
  input: CommitRevisionIfHeadInput,
): Promise<RevisionRecord> {
  return lock.runExclusive(() => {
    const project = readProjectEntity(connection, input.projectId);
    if (project === null) {
      throw new ProjectNotFoundError("commitRevisionIfHead", input.projectId);
    }

    const head = getProjectHead(connection, input.projectId);
    const actualHeadRevisionId = head === null ? null : head.revisionId;
    if (actualHeadRevisionId !== input.expectedHeadRevisionId) {
      throw new StaleRevisionError(
        "commitRevisionIfHead",
        input.projectId,
        input.expectedHeadRevisionId,
        actualHeadRevisionId,
      );
    }

    connection.db.exec("BEGIN");
    try {
      // parent is the expected head (which we just proved equals the head); the
      // append also advances the head to the new revision.
      const record = insertRevision(connection, {
        projectId: input.projectId,
        snapshot: project as unknown as ProjectSnapshot,
        parentRevisionId: input.expectedHeadRevisionId,
      });
      // FP52 §6 item 6 (Q11 = B): copy the previous head's Scene bindings for
      // every marker in the new snapshot. A throw rolls back the revision, the
      // head move and every copied row together.
      carrySceneBindings(
        connection,
        input.projectId,
        input.expectedHeadRevisionId,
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
