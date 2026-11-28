// S4 (VM-REQ-RUNTIME-ASSET-SEPARATION-001 A06/A07) — the single Core atomic
// library-application entry.
//
// `applyLibraryPlanIfHead` is the ONLY writer that turns a pure
// `materializeLibraryItem` plan into project truth. Both the Workbench operation
// router and the model-visible `update_shot.patch.libraryItem` path call it, so
// there is exactly one ordering:
//
//   1. validate caller scope; when an `applicationToken` is supplied, read the
//      durable `library_applications` row FIRST and compare the request
//      fingerprint (same token + same request => original result even after the
//      head moved; same token + different request => fail closed);
//   2. materialize the plan with S2's PURE planner (zero DB/CAS writes);
//   3. CAS-first: write and read back the canonical binding document BEFORE the
//      SQLite write transaction;
//   4. run inside the existing project serialize lock and ONE `BEGIN IMMEDIATE`;
//      never call a public command API that would open a nested transaction;
//   5. inside the transaction authoritatively re-check the head, the target shot
//      and the token/fingerprint, then atomically update the shot's real
//      invocations + `libraryBindingRef`, commit the revision/head and record
//      the application row;
//   6. any failure rolls the whole transaction back: live tables, bindings,
//      revision and head are unchanged (the unreferenced CAS document is an
//      explicit staging object, never a live fact).
import { createHash } from "node:crypto";

import {
  computeContentHash,
  computeRevisionId,
  createCasByteStore,
  getAudioDocumentRef,
  getCaptionTrackRef,
  getProjectHead,
  getRevision,
  insertRevision,
  upsertProjectHead,
  type ProjectSnapshot,
  type ProjectStoreConnection,
} from "@motion/project-store";

import { CommandValidationError, StaleRevisionError } from "../commands/errors.js";
import { readProjectEntity, readShotEntity } from "../commands/read-model.js";
import { executeUpdateShotBody } from "../commands/update-shot.js";
import type { CapabilityInvocationEntity } from "../commands/types.js";
import { getCommandLock } from "../serialize-lock.js";
import {
  LibraryError,
  type ApplyLibraryPlanInput,
  type LibraryApplicationSummary,
  type LibraryBindingDocument,
  type LibraryBindingGroup,
  type LibraryMaterializeMode,
  type MaterializedLibraryPlan,
} from "./contract.js";
import { canonicalLibraryJson } from "./digest.js";
import type { LocalAssetLibrary } from "./store.js";

/** Host seams the atomic entry needs (no model-visible surface). */
export interface ApplyLibraryPlanDeps {
  readonly connection: ProjectStoreConnection;
  readonly assetLibrary: LocalAssetLibrary;
  /** Trusted host CAS root that holds the immutable binding documents. */
  readonly casRoot: string;
  /** Overridable clock for deterministic tests. */
  readonly now?: () => number;
}

interface ApplicationRow {
  readonly request_fingerprint: string;
  readonly shot_id: string;
  readonly group_id: string;
  readonly revision_id: string;
  readonly result_json: string;
}

function nowIso(deps: ApplyLibraryPlanDeps): string {
  return deps.now !== undefined ? new Date(deps.now()).toISOString() : new Date().toISOString();
}

function resolvedMode(input: ApplyLibraryPlanInput): LibraryMaterializeMode {
  if (input.mode !== undefined) return input.mode;
  return input.targetGroupId !== undefined ? "replace-group" : "append";
}

/**
 * The canonical request fingerprint of one logical apply operation. It
 * deliberately EXCLUDES `expectedHeadRevisionId`: a network retry after the head
 * moved must still identify the original request.
 */
export function computeLibraryRequestFingerprint(input: ApplyLibraryPlanInput): string {
  const canonical = canonicalLibraryJson({
    projectId: input.projectId,
    targetShotId: input.targetShotId,
    itemPin: {
      id: input.itemPin.id,
      version: input.itemPin.version,
      digest: input.itemPin.digest,
    },
    parameters: input.parameters ?? {},
    mode: resolvedMode(input),
    targetGroupId: input.targetGroupId ?? null,
    template: input.template ?? "starter",
  });
  return `sha256:${createHash("sha256").update(canonical, "utf8").digest("hex")}`;
}

function readApplication(
  connection: ProjectStoreConnection,
  projectId: string,
  token: string,
): ApplicationRow | null {
  const row = connection.db
    .prepare(
      "SELECT request_fingerprint, shot_id, group_id, revision_id, result_json " +
        "FROM library_applications WHERE project_id = ? AND application_token = ?",
    )
    .get(projectId, token) as unknown as ApplicationRow | undefined;
  return row ?? null;
}

function replay(row: ApplicationRow, token: string): LibraryApplicationSummary {
  const parsed = JSON.parse(row.result_json) as LibraryApplicationSummary;
  return { ...parsed, applicationToken: token, idempotent: true };
}

function assertProjectExists(connection: ProjectStoreConnection, projectId: string): void {
  const row = connection.db.prepare("SELECT 1 AS ok FROM projects WHERE id = ?").get(projectId);
  if (row === undefined) {
    throw new LibraryError(
      "LIBRARY_SCOPE_VIOLATION",
      `project ${JSON.stringify(projectId)} does not exist; a library item cannot be applied to it.`,
    );
  }
}

function readBindingDocument(
  connection: ProjectStoreConnection,
  casRoot: string,
  ref: string,
): LibraryBindingDocument {
  let bytes: Uint8Array;
  try {
    bytes = createCasByteStore(connection, casRoot).readObject(ref);
  } catch (error) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      `shot library binding ${ref} is not readable from CAS: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<LibraryBindingDocument>;
  if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.groups)) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      `shot library binding ${ref} is not a schemaVersion 1 binding document.`,
    );
  }
  return { schemaVersion: 1, groups: parsed.groups as readonly LibraryBindingGroup[] };
}

function groupFromPlan(plan: MaterializedLibraryPlan): LibraryBindingGroup {
  return {
    groupId: plan.groupId,
    pin: plan.sourceBinding.pin,
    kind: plan.kind,
    provenance: plan.sourceBinding.provenance,
    dependencyLock: plan.dependencyLock,
    parameterOverrides: plan.sourceBinding.parameterOverrides,
    instanceIds: plan.instanceIds,
  };
}

function mergeGroups(
  existing: readonly LibraryBindingGroup[],
  added: LibraryBindingGroup,
  mode: LibraryMaterializeMode,
  targetGroupId: string | undefined,
): readonly LibraryBindingGroup[] {
  if (mode === "replace-shot") return [added];
  if (mode === "append") return [...existing, added];
  if (targetGroupId === undefined) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      'mode "replace-group" requires a targetGroupId.',
    );
  }
  if (!existing.some((group) => group.groupId === targetGroupId)) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      `replace-group target ${JSON.stringify(targetGroupId)} is not an active group on this shot.`,
    );
  }
  return existing.map((group) => (group.groupId === targetGroupId ? added : group));
}

function mergeCapabilities(
  existing: readonly CapabilityInvocationEntity[],
  plan: MaterializedLibraryPlan,
  mode: LibraryMaterializeMode,
  targetGroupId: string | undefined,
): readonly CapabilityInvocationEntity[] {
  if (mode === "replace-shot") return [...plan.invocations];
  if (mode === "append") return [...existing, ...plan.invocations];
  // replace-group: drop ONLY the target group's invocations; every other
  // instance (including legacy invocations with no groupId) is preserved.
  return [
    ...existing.filter((invocation) => invocation.groupId !== targetGroupId),
    ...plan.invocations,
  ];
}

/** Authoritative commit of the applied snapshot into the revision chain. */
function commitAppliedRevision(
  connection: ProjectStoreConnection,
  projectId: string,
  baseRevisionId: string,
  updatedProject: unknown,
): string {
  let audioRef: string | null = null;
  let captionRef: string | null = null;
  try {
    audioRef = getAudioDocumentRef(connection, projectId, baseRevisionId);
    captionRef = getCaptionTrackRef(connection, projectId, baseRevisionId);
  } catch {
    audioRef = null;
    captionRef = null;
  }
  // The revision identity computation is identical to every other Core write
  // path: the canonical snapshot (which now carries `libraryBindingRef`).
  const candidate = computeRevisionId(updatedProject, audioRef, captionRef);
  if (candidate === baseRevisionId) {
    return baseRevisionId;
  }
  if (getRevision(connection, candidate) !== null) {
    upsertProjectHead(connection, { projectId, revisionId: candidate });
    return candidate;
  }
  const record = insertRevision(connection, {
    projectId,
    snapshot: updatedProject as ProjectSnapshot,
    parentRevisionId: baseRevisionId,
    audioDocumentRef: audioRef,
    captionTrackRef: captionRef,
  });
  return record.revisionId;
}

/**
 * Apply one materialized library plan to a shot atomically.
 *
 * The materializer is called with the shot's CURRENT invocations so the
 * existing single-instance rules (`camera.move` / `transition` / `motion.scene`)
 * are enforced before any write. Failures at every stage leave the live shot,
 * capability rows, binding ref, revision and head untouched.
 */
export async function applyLibraryPlanIfHead(
  deps: ApplyLibraryPlanDeps,
  input: ApplyLibraryPlanInput,
): Promise<LibraryApplicationSummary> {
  const { connection, assetLibrary } = deps;
  if (typeof deps.casRoot !== "string" || deps.casRoot.length === 0) {
    throw new LibraryError(
      "LIBRARY_UNSUPPORTED_OPERATION",
      "this runtime has no host CAS root configured; a library binding document cannot be stored.",
    );
  }
  if (!input.projectId || !input.targetShotId || !input.expectedHeadRevisionId) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      "projectId, targetShotId and expectedHeadRevisionId are required.",
    );
  }
  const token =
    typeof input.applicationToken === "string" && input.applicationToken.length > 0
      ? input.applicationToken
      : undefined;
  const fingerprint = input.requestFingerprint ?? computeLibraryRequestFingerprint(input);

  // 1. Caller scope + durable idempotency BEFORE any expensive work.
  assertProjectExists(connection, input.projectId);
  if (token !== undefined) {
    const existing = readApplication(connection, input.projectId, token);
    if (existing !== null) {
      if (existing.request_fingerprint !== fingerprint) {
        throw new LibraryError(
          "LIBRARY_APPLICATION_CONFLICT",
          `applicationToken ${JSON.stringify(token)} was already used for a different request.`,
        );
      }
      return replay(existing, token);
    }
  }
  // 2..5. Enter the existing project serialize lock: precheck the head, then
  // materialize (PURE), prepare + write the CAS binding document, and finally
  // open ONE `BEGIN IMMEDIATE`. A stale head therefore never even stages a CAS
  // object; a failure inside the transaction rolls back every live fact.
  return getCommandLock(connection).runExclusive(() => {
    const head = getProjectHead(connection, input.projectId);
    const actualHeadRevisionId = head === null ? null : head.revisionId;
    if (actualHeadRevisionId !== input.expectedHeadRevisionId) {
      throw new StaleRevisionError(
        "updateShot",
        input.projectId,
        input.expectedHeadRevisionId,
        actualHeadRevisionId,
      );
    }

    const preShot = readShotEntity(connection, input.targetShotId);
    if (preShot === null) {
      throw new LibraryError(
        "LIBRARY_NOT_FOUND",
        `shot ${JSON.stringify(input.targetShotId)} does not exist.`,
      );
    }
    const ownerRow = connection.db
      .prepare("SELECT project_id FROM shots WHERE id = ?")
      .get(input.targetShotId) as unknown as { project_id: string } | undefined;
    if (ownerRow?.project_id !== input.projectId) {
      throw new LibraryError(
        "LIBRARY_SCOPE_VIOLATION",
        `shot ${JSON.stringify(input.targetShotId)} does not belong to project ${JSON.stringify(
          input.projectId,
        )}.`,
      );
    }

    // PURE materialization — no DB/CAS write on failure.
    const viewerScope = input.viewerScope ?? { projectId: input.projectId };
    const plan = assetLibrary.materializeLibraryItem(
      {
        projectId: input.projectId,
        targetShotId: input.targetShotId,
        itemPin: input.itemPin,
        expectedHeadRevisionId: input.expectedHeadRevisionId,
        ...(input.parameters !== undefined ? { parameters: input.parameters } : {}),
        ...(input.mode !== undefined ? { mode: input.mode } : {}),
        ...(input.targetGroupId !== undefined ? { targetGroupId: input.targetGroupId } : {}),
        ...(input.template !== undefined ? { template: input.template } : {}),
        ...(input.hostBuild !== undefined ? { hostBuild: input.hostBuild } : {}),
        existingCapabilities: preShot.capability ?? [],
      },
      viewerScope,
    );

    const mode = plan.mode;
    const existingGroups =
      preShot.libraryBindingRef !== undefined
        ? readBindingDocument(connection, deps.casRoot, preShot.libraryBindingRef).groups
        : [];
    const nextGroups = mergeGroups(existingGroups, groupFromPlan(plan), mode, input.targetGroupId);
    const bindingDocument: LibraryBindingDocument = {
      schemaVersion: 1,
      groups: nextGroups,
    };
    const nextCapabilities = mergeCapabilities(
      preShot.capability ?? [],
      plan,
      mode,
      input.targetGroupId,
    );

    // CAS-first: write + read back the binding document BEFORE the transaction.
    const store = createCasByteStore(connection, deps.casRoot);
    const bindingBytes = new TextEncoder().encode(canonicalLibraryJson(bindingDocument));
    const expectedRef = computeContentHash(bindingBytes);
    const bindingRecord = store.putObject(bindingBytes);
    const verifiedBytes = store.readObject(bindingRecord.contentHash);
    if (computeContentHash(verifiedBytes) !== expectedRef) {
      throw new LibraryError(
        "LIBRARY_INVALID_INPUT",
        `binding document ${bindingRecord.contentHash} did not verify after write.`,
      );
    }
    const libraryBindingRef = bindingRecord.contentHash;
    const preCapabilityJson = JSON.stringify(preShot.capability ?? []);

    connection.db.exec("BEGIN IMMEDIATE");
    try {
      // Authoritative re-check #1: the token may have been recorded by a racing
      // writer between the pre-check and this transaction.
      if (token !== undefined) {
        const existing = readApplication(connection, input.projectId, token);
        if (existing !== null) {
          connection.db.exec("ROLLBACK");
          if (existing.request_fingerprint !== fingerprint) {
            throw new LibraryError(
              "LIBRARY_APPLICATION_CONFLICT",
              `applicationToken ${JSON.stringify(token)} was already used for a different request.`,
            );
          }
          return replay(existing, token);
        }
      }

      // Authoritative re-check #2: target shot still exists, still belongs to
      // the project and was not changed underneath the plan.
      const current = readShotEntity(connection, input.targetShotId);
      const owner = connection.db
        .prepare("SELECT project_id FROM shots WHERE id = ?")
        .get(input.targetShotId) as unknown as { project_id: string } | undefined;
      if (current === null || owner?.project_id !== input.projectId) {
        throw new LibraryError(
          "LIBRARY_NOT_FOUND",
          `shot ${JSON.stringify(input.targetShotId)} no longer exists in project ${JSON.stringify(
            input.projectId,
          )}.`,
        );
      }
      if (
        current.libraryBindingRef !== preShot.libraryBindingRef ||
        JSON.stringify(current.capability ?? []) !== preCapabilityJson
      ) {
        throw new StaleRevisionError(
          "updateShot",
          input.projectId,
          input.expectedHeadRevisionId,
          actualHeadRevisionId,
        );
      }

      // Authoritative re-check #3: head still the caller's expected head.
      const headNow = getProjectHead(connection, input.projectId);
      const headNowId = headNow === null ? null : headNow.revisionId;
      if (headNowId !== input.expectedHeadRevisionId) {
        throw new StaleRevisionError(
          "updateShot",
          input.projectId,
          input.expectedHeadRevisionId,
          headNowId,
        );
      }

      // The real write: the full merged invocation list (never a
      // `filter(capabilityId !== ...)` overwrite) plus the binding ref.
      executeUpdateShotBody(
        connection,
        {
          shotId: input.targetShotId,
          patch: {
            capability: nextCapabilities,
            libraryBindingRef,
          },
          expectedHeadRevisionId: input.expectedHeadRevisionId,
        },
        { manageTransaction: false },
      );

      const updatedProject = readProjectEntity(connection, input.projectId);
      if (updatedProject === null) {
        throw new CommandValidationError("updateShot", [
          `/projectId: project ${JSON.stringify(input.projectId)} disappeared during apply`,
        ]);
      }
      const revisionId = commitAppliedRevision(
        connection,
        input.projectId,
        input.expectedHeadRevisionId,
        updatedProject,
      );

      const summary: LibraryApplicationSummary = {
        projectId: input.projectId,
        shotId: input.targetShotId,
        groupId: plan.groupId,
        instanceIds: plan.instanceIds,
        appliedPin: plan.sourceBinding.pin,
        kind: plan.kind,
        mode,
        revisionId,
        headRevisionId: revisionId,
        libraryBindingRef,
        ...(token !== undefined ? { applicationToken: token } : {}),
        idempotent: false,
      };

      if (token !== undefined) {
        connection.db
          .prepare(
            "INSERT INTO library_applications " +
              "(project_id, application_token, request_fingerprint, shot_id, group_id, revision_id, result_json, created_at) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            input.projectId,
            token,
            fingerprint,
            input.targetShotId,
            plan.groupId,
            revisionId,
            canonicalLibraryJson(summary),
            nowIso(deps),
          );
      }

      connection.db.exec("COMMIT");
      return summary;
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
  });
}
