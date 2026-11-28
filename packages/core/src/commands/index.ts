// N02-06 Project Command API — public surface (node document §6/§9), extended by
// ACR-001 / N02-EXT-01.
//
// `createProjectCommandApi(connection)` binds the commands to one store
// connection and one serialization lock, making this API the single physical
// write channel for canonical Project state (ARCHITECTURE.md §2.1 AI-02 and §9).
// Downstream nodes (N03 capability records, N05 renderer selection, N07 repair
// rollback, N08 gateway command translation) must extend this command set rather
// than write `@motion/project-store` directly (node §9).
//
// N02-06 §9 extension declaration: `commitRevisionIfHead` and
// `setProjectHeadIfHead` are new commands added by ACR-001 / N02-EXT-01. The four
// frozen commands keep their behavior; these two are declared here as the
// extension N02-06 §9 anticipates rather than a bypass of the single writer.
// N02-06 §9 extension declaration: `commitRevisionIfHead` and
// `setProjectHeadIfHead` are new commands added by ACR-001 / N02-EXT-01.
// `listShots` and `removeShot` are the additive read/delete primitives declared
// by ACR-002 / CORE-AGENT-FACADE-01; the original four frozen commands keep
// their behavior and every extension is declared here rather than bypassing the
// single writer.
import type { ProjectStoreConnection } from "@motion/project-store";

import { commitRevisionCommand } from "./commit-revision.js";
import { commitRevisionIfHeadCommand } from "./commit-revision-if-head.js";
import { createProjectCommand } from "./create-project.js";
import { createShotCommand } from "./create-shot.js";
import { listShotsCommand } from "./list-shots.js";
import { removeShotCommand } from "./remove-shot.js";
import { setProjectHeadIfHeadCommand } from "./set-project-head.js";
import { updateShotCommand } from "./update-shot.js";
import { getCommandLock } from "../serialize-lock.js";
import type { ProjectCommandApi } from "./types.js";

export function createProjectCommandApi(connection: ProjectStoreConnection): ProjectCommandApi {
  const lock = getCommandLock(connection);
  return {
    createProject: (input) => createProjectCommand(connection, lock, input),
    createShot: (input) => createShotCommand(connection, lock, input),
    updateShot: (input) => updateShotCommand(connection, lock, input),
    commitRevision: (input) => commitRevisionCommand(connection, lock, input),
    commitRevisionIfHead: (input) => commitRevisionIfHeadCommand(connection, lock, input),
    setProjectHeadIfHead: (input) => setProjectHeadIfHeadCommand(connection, lock, input),
    listShots: (input) => listShotsCommand(connection, lock, input),
    removeShot: (input) => removeShotCommand(connection, lock, input),
  };
}

export { commitRevisionCommand } from "./commit-revision.js";
export { commitRevisionIfHeadCommand } from "./commit-revision-if-head.js";
export { createProjectCommand } from "./create-project.js";
export { createShotCommand } from "./create-shot.js";
export { listShotsCommand } from "./list-shots.js";
export { removeShotCommand } from "./remove-shot.js";
export { setProjectHeadIfHeadCommand } from "./set-project-head.js";
export { updateShotCommand } from "./update-shot.js";
