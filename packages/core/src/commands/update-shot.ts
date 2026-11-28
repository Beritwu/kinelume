// N02-06 `updateShot` — node document §6 command table.
//
// Updates an existing Shot in place. Deliberately does NOT create a revision:
// revision creation is decoupled and only happens through the explicit
// `commitRevision` command (node §6/§11.3). `id`/`projectId` are immutable, and
// unknown patch keys are rejected.
//
// The merged document is validated against `shot.schema.json` before any write,
// so an illegal patch (or an unknown key) cannot corrupt the stored Shot.
import type { ProjectStoreConnection } from "@motion/project-store";
import {
  assertEscapeHatchDocumentAdmitted,
  assertRendererBindingWritable,
  assertRendererDocumentAdmitted,
  getLatestRevision,
  getProjectHead,
  getShotBindingEdges,
  recordEdge,
  registerBrandKit,
} from "@motion/project-store";

import { CommandValidationError, ShotNotFoundError, StaleRevisionError } from "./errors.js";
import {
  clearShotAcceptanceLinks,
  insertAcceptanceRows,
  insertCapabilityRows,
  insertEscapeHatchRow,
  insertRendererBindingRow,
} from "./persist-shot.js";
import { readShotEntity } from "./read-model.js";
import { formatIssues, shotSchemaIssues } from "./schema-validation.js";
import type { SerializeLock } from "../serialize-lock.js";
import type { ShotEntity, UpdateShotInput } from "./types.js";

const ALLOWED_PATCH_KEYS: ReadonlySet<string> = new Set([
  "order",
  "time",
  "renderer",
  "capability",
  "escapeHatch",
  "acceptance",
  "provenance",
  "transitionOut",
  "styleBinding",
  "libraryBindingRef",
]);

const IMMUTABLE_PATCH_KEYS: ReadonlySet<string> = new Set(["id", "projectId"]);

export function assertPatchKeys(patch: UpdateShotInput["patch"]): void {
  const issues: string[] = [];
  for (const key of Object.keys(patch)) {
    if (IMMUTABLE_PATCH_KEYS.has(key)) {
      issues.push(`/${key}: is immutable and cannot be patched`);
    } else if (!ALLOWED_PATCH_KEYS.has(key)) {
      issues.push(`/${key}: unknown field`);
    }
  }
  if (issues.length > 0) {
    throw new CommandValidationError("updateShot", issues);
  }
}

// Finding AF-N02-06-002: `??` treated an explicit `null` as "not provided" and
// substituted the current value before validation could see it, so an illegal
// patch validated as legal and then drove the acceptance-link replacement / edge
// recording. Default on `undefined` only — an absent *or* explicitly-undefined
// key means "keep current", while an explicit `null` is carried into the merged
// document so `shot.schema.json` (order: non-negative integer, acceptance: array)
// rejects it before any write. The return is intentionally `unknown`-valued: it
// must pass schema validation before it can be trusted as a `ShotEntity`.
function mergeShotDocument(
  current: ShotEntity,
  patch: UpdateShotInput["patch"],
): Record<string, unknown> {
  const document: Record<string, unknown> = {
    id: current.id,
    order: patch.order === undefined ? current.order : patch.order,
    time: patch.time === undefined ? current.time : patch.time,
    renderer: patch.renderer === undefined ? current.renderer : patch.renderer,
    acceptance: patch.acceptance === undefined ? current.acceptance : patch.acceptance,
  };
  for (const key of [
    "capability",
    "escapeHatch",
    "provenance",
    "transitionOut",
    "styleBinding",
    "libraryBindingRef",
  ] as const) {
    const patched = patch[key];
    if (patched !== undefined) {
      document[key] = patched;
    } else if (current[key] !== undefined) {
      document[key] = current[key];
    }
  }
  return document;
}

export function executeUpdateShotBody(
  connection: ProjectStoreConnection,
  input: UpdateShotInput,
  options: { readonly manageTransaction?: boolean } = {},
): ShotEntity {
  const manageTransaction = options.manageTransaction !== false;
  const current = readShotEntity(connection, input.shotId);
  if (current === null) {
    throw new ShotNotFoundError("updateShot", input.shotId);
  }
  // ACR-001/ACR-002 CAS guard: the owning project is resolved from the Shot,
  // and a stale expected head rejects before any write.
  if (input.expectedHeadRevisionId !== undefined) {
    const row = connection.db
      .prepare("SELECT project_id FROM shots WHERE id = ?")
      .get(input.shotId) as unknown as { project_id: string } | undefined;
    const projectId = row?.project_id;
    if (projectId !== undefined) {
      const head = getProjectHead(connection, projectId);
      const actualHeadRevisionId = head === null ? null : head.revisionId;
      if (actualHeadRevisionId !== input.expectedHeadRevisionId) {
        throw new StaleRevisionError(
          "updateShot",
          projectId,
          input.expectedHeadRevisionId,
          actualHeadRevisionId,
        );
      }
    }
  }

  const document = mergeShotDocument(current, input.patch);

  const issues = shotSchemaIssues(document);
  if (issues.length > 0) {
    throw new CommandValidationError("updateShot", formatIssues(issues));
  }
  const merged = document as unknown as ShotEntity;

  // ACR-FACTORY-FP03-001 §6.4: a rebind derives `provenance.parentShotRev` in
  // Core from the previous binding edge. A caller-supplied value is refused
  // (the history anchor is Core's, never the caller's).
  const isRebind = input.patch.renderer !== undefined;
  if (isRebind && input.patch.provenance?.parentShotRev !== undefined) {
    throw new CommandValidationError("updateShot", [
      "/provenance/parentShotRev: is derived by Core on a rebind and must not be supplied by the caller",
    ]);
  }

  const owner = connection.db
    .prepare("SELECT project_id FROM shots WHERE id = ?")
    .get(merged.id) as unknown as { project_id: string } | undefined;
  const ownerProjectId = owner?.project_id;

  // FP02-document-cas-resolver-registry (ACR-FACTORY-FP02-001 §6.9; node
  // document §6 item 7): a patch that sets or replaces `renderer`, a binding
  // or the document ref must reference a document already admitted for the
  // owning project. DB-only and before the write transaction; patches that do
  // not touch `renderer` and Shots still bound to a legacy synthetic ref stay
  // exactly as before (reads and non-renderer updates keep working).
  if (input.patch.renderer !== undefined && ownerProjectId !== undefined) {
    // FP09 (ACR-FACTORY-C-HOST-001 §6 item 3): a rebind may not persist a
    // read-only legacy renderer id (`canvas`); refuse fail-closed.
    assertRendererBindingWritable(merged.renderer.rendererId);
    assertRendererDocumentAdmitted(connection, {
      projectId: ownerProjectId,
      rendererId: merged.renderer.rendererId,
      kind: merged.renderer.document.kind,
      ref: merged.renderer.document.ref,
    });
  }

  // FP50 (ACR-FACTORY-FP50-001 §6 item 3): a patched `escapeHatch` is admitted
  // by the same rule as a renderer rebind, taking the document kind from the
  // admission (the EscapeHatch entity has no kind). A Shot that already stores
  // an escape hatch and is updated in another field is NOT re-checked.
  if (input.patch.escapeHatch !== undefined && ownerProjectId !== undefined) {
    if (merged.escapeHatch !== undefined) {
      assertEscapeHatchDocumentAdmitted(connection, {
        projectId: ownerProjectId,
        rendererId: merged.escapeHatch.rendererId,
        ref: merged.escapeHatch.documentRef,
      });
    }
  }

  // ACR-FACTORY-FP03-001 §6.3/§6.4: a rebind records an append-only
  // `asset -> shot` declared-lineage edge and persists the Core-derived
  // `parent_shot_rev` (the string form of the id of the previous binding edge).
  // Unlike the acceptance branch, a rebind with no revision to anchor its edge
  // FAILS CLOSED rather than silently skipping.
  let rebindRevisionId: string | null = null;
  let derivedParentShotRev: string | null = null;
  if (isRebind) {
    const revision =
      ownerProjectId !== undefined ? getLatestRevision(connection, ownerProjectId) : null;
    if (revision === null) {
      throw new CommandValidationError("updateShot", [
        "/renderer: cannot rebind the Shot's renderer document because no project revision " +
          "exists to anchor the declared binding edge",
      ]);
    }
    rebindRevisionId = revision.revisionId;
    const priorBindings = getShotBindingEdges(connection, merged.id);
    const previous = priorBindings[priorBindings.length - 1];
    derivedParentShotRev = previous === undefined ? null : String(previous.id);
  }

  if (manageTransaction) {
    connection.db.exec("BEGIN");
  }
  try {
    if (input.patch.order !== undefined || input.patch.time !== undefined) {
      connection.db
        .prepare(
          "UPDATE shots SET order_index = ?, start_frame = ?, duration_frames = ? WHERE id = ?",
        )
        .run(merged.order, merged.time.startFrame, merged.time.durationInFrames, merged.id);
    }

    if (input.patch.transitionOut !== undefined) {
      // FP26 (migration 015): the boundary transition is stored as JSON on the
      // outgoing shot; the schema validation above already enforced its shape.
      connection.db
        .prepare("UPDATE shots SET transition_out_json = ? WHERE id = ?")
        .run(
          merged.transitionOut !== undefined ? JSON.stringify(merged.transitionOut) : null,
          merged.id,
        );
    }

    if (input.patch.styleBinding !== undefined) {
      const binding = input.patch.styleBinding;
      if (binding.brand && ownerProjectId)
        registerBrandKit(connection, ownerProjectId, binding.brand);
      connection.db
        .prepare("UPDATE shots SET style_binding_json = ? WHERE id = ?")
        .run(JSON.stringify(binding), merged.id);
    }

    // S4 (migration 025): only the atomic library-application entry sets a new
    // binding document. A normal edit does not pass this key and therefore
    // inherits the stored `library_binding_ref` unchanged.
    if (input.patch.libraryBindingRef !== undefined) {
      connection.db
        .prepare("UPDATE shots SET library_binding_ref = ? WHERE id = ?")
        .run(input.patch.libraryBindingRef, merged.id);
    }

    if (input.patch.renderer !== undefined) {
      connection.db.prepare("DELETE FROM renderer_bindings WHERE shot_id = ?").run(merged.id);
      insertRendererBindingRow(connection, merged.id, merged.renderer);
      if (rebindRevisionId === null) {
        // Guarded above; unreachable, but never write an edge without an anchor.
        throw new CommandValidationError("updateShot", [
          "/renderer: rebind has no revision anchor",
        ]);
      }
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "asset",
        fromNodeId: merged.renderer.document.ref,
        toNodeKind: "shot",
        toNodeId: merged.id,
        revisionId: rebindRevisionId,
      });
      connection.db
        .prepare("UPDATE shots SET parent_shot_rev = ? WHERE id = ?")
        .run(derivedParentShotRev, merged.id);
    }

    // FP52 §6 item 5.1: the optional same-connection binding writer runs in
    // this transaction, before the capability rows are replaced. Its throw
    // rolls back the binding row with every other change.
    if (input.sceneBindingWriter !== undefined) {
      input.sceneBindingWriter(connection);
    }

    if (input.patch.capability !== undefined) {
      connection.db.prepare("DELETE FROM capability_invocations WHERE shot_id = ?").run(merged.id);
      if (merged.capability !== undefined) {
        insertCapabilityRows(connection, merged.id, merged.capability);
      }
    }

    if (input.patch.escapeHatch !== undefined) {
      connection.db.prepare("DELETE FROM escape_hatches WHERE shot_id = ?").run(merged.id);
      if (merged.escapeHatch !== undefined) {
        insertEscapeHatchRow(connection, merged.id, merged.escapeHatch);
      }
    }

    if (input.patch.acceptance !== undefined) {
      // Finding AF-N02-06-001: only the Shot's *current* acceptance membership
      // is replaced. `acceptance_refs` is append-only — the previous entities
      // (and therefore every historical acceptance provenance edge) survive, so
      // ids are never freed for reuse. See persist-shot.ts / migration 005.
      clearShotAcceptanceLinks(connection, merged.id);
      const acceptanceRowIds = insertAcceptanceRows(connection, merged.id, merged.acceptance);
      const shotRow = connection.db
        .prepare("SELECT project_id FROM shots WHERE id = ?")
        .get(merged.id) as unknown as { project_id: string } | undefined;
      if (shotRow !== undefined) {
        const revision = getLatestRevision(connection, shotRow.project_id);
        if (revision !== null) {
          for (const rowId of acceptanceRowIds) {
            recordEdge(connection, {
              edgeKind: "acceptance",
              fromNodeKind: "acceptance_ref",
              fromNodeId: String(rowId),
              toNodeKind: "shot",
              toNodeId: merged.id,
              revisionId: revision.revisionId,
            });
          }
        }
      }
    }

    if (manageTransaction) {
      connection.db.exec("COMMIT");
    }
    return derivedParentShotRev === null
      ? merged
      : {
          ...merged,
          provenance: { ...(merged.provenance ?? {}), parentShotRev: derivedParentShotRev },
        };
  } catch (error) {
    if (manageTransaction) {
      connection.db.exec("ROLLBACK");
    }
    throw error;
  }
}

export async function updateShotCommand(
  connection: ProjectStoreConnection,
  lock: SerializeLock,
  input: UpdateShotInput,
): Promise<ShotEntity> {
  assertPatchKeys(input.patch);
  return lock.runExclusive(() => executeUpdateShotBody(connection, input));
}
