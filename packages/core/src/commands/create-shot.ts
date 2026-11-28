// N02-06 `createShot` — node document §6 command table.
//
// Validates the input as a `shot.schema.json` document (including nested
// RendererBinding / CapabilityInvocation / EscapeHatch / AcceptanceRef), then
// writes `shots` + its dependent tables and records the implied provenance edges
// (acceptance_ref→shot always; asset→shot when the renderer document ref is a
// registered CAS asset).
import type { ProjectStoreConnection } from "@motion/project-store";
import {
  assertEscapeHatchDocumentAdmitted,
  assertRendererBindingWritable,
  getLatestRevision,
  getProjectHead,
} from "@motion/project-store";

import {
  CommandValidationError,
  ProjectCommandError,
  ProjectNotFoundError,
  StaleRevisionError,
} from "./errors.js";
import {
  insertAcceptanceRows,
  insertCapabilityRows,
  insertEscapeHatchRow,
  insertRendererBindingRow,
  insertShotsRow,
  recordShotProvenanceEdges,
} from "./persist-shot.js";
import { formatIssues, shotSchemaIssues } from "./schema-validation.js";
import type { SerializeLock } from "../serialize-lock.js";
import type { CreateShotInput, ShotEntity } from "./types.js";

export async function createShotCommand(
  connection: ProjectStoreConnection,
  lock: SerializeLock,
  input: CreateShotInput,
): Promise<ShotEntity> {
  const shot: ShotEntity = {
    id: input.id,
    order: input.order,
    time: input.time,
    renderer: input.renderer,
    acceptance: input.acceptance,
    ...(input.capability !== undefined ? { capability: input.capability } : {}),
    ...(input.escapeHatch !== undefined ? { escapeHatch: input.escapeHatch } : {}),
    ...(input.provenance !== undefined ? { provenance: input.provenance } : {}),
    ...(input.transitionOut !== undefined ? { transitionOut: input.transitionOut } : {}),
    ...(input.styleBinding !== undefined ? { styleBinding: input.styleBinding } : {}),
    ...(input.libraryBindingRef !== undefined
      ? { libraryBindingRef: input.libraryBindingRef }
      : {}),
  };

  const issues = shotSchemaIssues(shot);
  if (issues.length > 0) {
    throw new CommandValidationError("createShot", formatIssues(issues));
  }

  // FP09 (ACR-FACTORY-C-HOST-001 §6 item 3): a NEW binding may not persist a
  // read-only legacy renderer id (e.g. `canvas`); refuse fail-closed before any
  // write. Existing legacy bindings stay readable and are converted explicitly.
  assertRendererBindingWritable(shot.renderer.rendererId);

  // FP50 (ACR-FACTORY-FP50-001 §6 item 3): an `escapeHatch` is the second
  // document-carrying field and is admitted by the same rule as a renderer
  // rebind — a dangling document reference is refused before any write.
  if (input.escapeHatch !== undefined) {
    assertEscapeHatchDocumentAdmitted(connection, {
      projectId: input.projectId,
      rendererId: input.escapeHatch.rendererId,
      ref: input.escapeHatch.documentRef,
    });
  }

  return lock.runExclusive(() => {
    connection.db.exec("BEGIN");
    try {
      const project = connection.db
        .prepare("SELECT 1 FROM projects WHERE id = ?")
        .get(input.projectId);
      if (project === undefined) {
        throw new ProjectNotFoundError("createShot", input.projectId);
      }
      const revision = getLatestRevision(connection, input.projectId);
      if (revision === null) {
        throw new ProjectCommandError(
          "createShot",
          "missing_revision",
          `createShot: project ${JSON.stringify(input.projectId)} has no revision; ` +
            `run createProject first.`,
        );
      }

      // ACR-001/ACR-002 CAS guard: reject a stale write before mutating anything.
      if (input.expectedHeadRevisionId !== undefined) {
        const head = getProjectHead(connection, input.projectId);
        const actualHeadRevisionId = head === null ? null : head.revisionId;
        if (actualHeadRevisionId !== input.expectedHeadRevisionId) {
          throw new StaleRevisionError(
            "createShot",
            input.projectId,
            input.expectedHeadRevisionId,
            actualHeadRevisionId,
          );
        }
      }

      insertShotsRow(connection, input.projectId, shot);
      insertRendererBindingRow(connection, shot.id, shot.renderer);
      if (input.sceneBindingWriter !== undefined) {
        input.sceneBindingWriter(connection);
      }
      if (shot.capability !== undefined) {
        insertCapabilityRows(connection, shot.id, shot.capability);
      }
      if (shot.escapeHatch !== undefined) {
        insertEscapeHatchRow(connection, shot.id, shot.escapeHatch);
      }
      const acceptanceRowIds = insertAcceptanceRows(connection, shot.id, shot.acceptance);
      recordShotProvenanceEdges(connection, shot, acceptanceRowIds, revision.revisionId);

      connection.db.exec("COMMIT");
      return shot;
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
  });
}
