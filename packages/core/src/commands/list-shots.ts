// N02-06 extension `listShots` (ACR-002 / CORE-AGENT-FACADE-01).
//
// A sanctioned public read query over the ordered Shot list of a project, so the
// `list_shots` tool maps onto a real Core operation instead of a Gateway-side
// deep import of the internal read-model. It performs no write and shares the
// single-writer lock only to observe a consistent snapshot.
import type { ProjectStoreConnection } from "@motion/project-store";

import { ProjectNotFoundError } from "./errors.js";
import { readProjectEntity } from "./read-model.js";
import type { SerializeLock } from "../serialize-lock.js";
import type { ListShotsInput, ShotEntity } from "./types.js";

export async function listShotsCommand(
  connection: ProjectStoreConnection,
  lock: SerializeLock,
  input: ListShotsInput,
): Promise<readonly ShotEntity[]> {
  return lock.runExclusive(() => {
    const project = readProjectEntity(connection, input.projectId);
    if (project === null) {
      throw new ProjectNotFoundError("listShots", input.projectId);
    }
    return project.shots;
  });
}
