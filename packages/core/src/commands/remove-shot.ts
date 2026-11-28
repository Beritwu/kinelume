// N02-06 extension `removeShot` (ACR-002 / CORE-AGENT-FACADE-01).
//
// The frozen N02-06 command set had no delete semantics, so the `update_shot
// op="remove"` tool could not be translated without inventing Gateway-side
// behavior. ACR-002 (§"裁定要点" item 4 and §6.1) authorizes additive Core
// commands; this is the real delete primitive.
//
// It deletes the Shot and every dependent row that names it
// (`renderer_bindings`, `capability_invocations`, `escape_hatches`,
// `acceptance_refs`, the migration-005 acceptance links
// `shot_acceptance_refs` and the migration-017 media bindings
// `shot_media_bindings`) plus the N02-05 provenance edges whose endpoint is the
// Shot and every provenance edge whose `acceptance_ref` endpoint names one of
// the Shot's own (now deleted) acceptance entities, inside one transaction under
// the shared single-writer lock. ACR-FACTORY-FP50-001 (owner "批准a", Option A):
// removing a Shot hard-deletes the whole subgraph that exists only because of
// that Shot; the migration-005 identity guarantee is preserved by the
// `AUTOINCREMENT` ids (untouched `sqlite_sequence`) and by deleting every edge
// that names a deleted entity, so a freed id is never reallocated and no edge is
// left dangling. The optional `expectedHeadRevisionId` is the ACR-001/ACR-002 CAS
// guard: when it does not match the canonical head the command rejects with
// `stale-revision` before deleting anything.
import type { ProjectStoreConnection } from "@motion/project-store";
import { getProjectHead } from "@motion/project-store";

import { ShotNotFoundError, StaleRevisionError } from "./errors.js";
import type { SerializeLock } from "../serialize-lock.js";
import type { RemoveShotInput, RemovedShot } from "./types.js";

interface ShotProjectRow {
  readonly project_id: string;
}

export async function removeShotCommand(
  connection: ProjectStoreConnection,
  lock: SerializeLock,
  input: RemoveShotInput,
): Promise<RemovedShot> {
  return lock.runExclusive(() => {
    const row = connection.db
      .prepare("SELECT project_id FROM shots WHERE id = ?")
      .get(input.shotId) as unknown as ShotProjectRow | undefined;
    if (row === undefined || row.project_id !== input.projectId) {
      throw new ShotNotFoundError("removeShot", input.shotId);
    }

    const head = getProjectHead(connection, input.projectId);
    const actualHeadRevisionId = head === null ? null : head.revisionId;
    if (
      input.expectedHeadRevisionId !== undefined &&
      actualHeadRevisionId !== input.expectedHeadRevisionId
    ) {
      throw new StaleRevisionError(
        "removeShot",
        input.projectId,
        input.expectedHeadRevisionId,
        actualHeadRevisionId,
      );
    }

    connection.db.exec("BEGIN");
    try {
      // (a) Provenance edges are polymorphic (no FK); remove the ones whose
      // endpoint is this Shot so no dangling edge survives the delete.
      connection.db
        .prepare(
          "DELETE FROM provenance_edges WHERE " +
            "(from_node_kind = 'shot' AND from_node_id = ?) OR " +
            "(to_node_kind = 'shot' AND to_node_id = ?)",
        )
        .run(input.shotId, input.shotId);

      // (b) ACR-FACTORY-FP50-001 §6 item 1(b): also remove every provenance edge
      // whose `acceptance_ref` endpoint names an `acceptance_refs` entity owned by
      // this Shot (ids are stored as decimal text by recordEdge), so the entity
      // rows deleted in (e) leave no dangling historical acceptance edge.
      connection.db
        .prepare(
          "DELETE FROM provenance_edges WHERE " +
            "(from_node_kind = 'acceptance_ref' AND from_node_id IN " +
            "(SELECT CAST(id AS TEXT) FROM acceptance_refs WHERE shot_id = ?)) OR " +
            "(to_node_kind = 'acceptance_ref' AND to_node_id IN " +
            "(SELECT CAST(id AS TEXT) FROM acceptance_refs WHERE shot_id = ?))",
        )
        .run(input.shotId, input.shotId);

      // (c)/(d) ACR-FACTORY-FP50-001 §6 item 1(c)-(d): the migration-005
      // acceptance links and the migration-017 media bindings each carry a
      // non-cascading FK to shots(id), so they must go before the Shot row.
      connection.db.prepare("DELETE FROM shot_acceptance_refs WHERE shot_id = ?").run(input.shotId);
      connection.db.prepare("DELETE FROM shot_media_bindings WHERE shot_id = ?").run(input.shotId);
      // FP52 §6 item 4 (Q13) + ACR-SCENE-STUDIO-001: migration-018/019 shot-scoped
      // scene bindings and Scene Studio journal/base/state rows carry non-cascading
      // FKs to shots(id) and are hard-deleted in the same transaction. CAS bytes
      // remain in place until FP53 reachability GC runs.
      connection.db.prepare("DELETE FROM shot_scene_bindings WHERE shot_id = ?").run(input.shotId);
      connection.db.prepare("DELETE FROM scene_edit_journal WHERE shot_id = ?").run(input.shotId);
      connection.db.prepare("DELETE FROM scene_ai_bases WHERE shot_id = ?").run(input.shotId);
      connection.db.prepare("DELETE FROM scene_shot_state WHERE shot_id = ?").run(input.shotId);

      // (e) the Shot's own rows; (f) the Shot. Nothing of any OTHER Shot (and no
      // `sqlite_sequence` row) is touched, so a deleted acceptance id is never
      // reallocated.
      connection.db
        .prepare("DELETE FROM capability_invocations WHERE shot_id = ?")
        .run(input.shotId);
      connection.db.prepare("DELETE FROM acceptance_refs WHERE shot_id = ?").run(input.shotId);
      connection.db.prepare("DELETE FROM escape_hatches WHERE shot_id = ?").run(input.shotId);
      connection.db.prepare("DELETE FROM renderer_bindings WHERE shot_id = ?").run(input.shotId);
      connection.db.prepare("DELETE FROM shots WHERE id = ?").run(input.shotId);

      connection.db.exec("COMMIT");
      return { projectId: input.projectId, shotId: input.shotId };
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
  });
}
