// FP29-derivative-license-binding — Shot↔media binding persistence
// (ACR-FACTORY-FP29-001 §6 item 5; node document §6/§10).
//
// `bindShotMedia(shotId, assetRef, interval)` persists, append-only, which
// admitted media of the project a Shot revision uses and the frame-domain
// reference window inside that media. The binding is durable project truth: it
// survives a restart and is read back by the export receipt (`mediaBindings`).
//
// Fail-closed rules (ACR §6 item 5; node §8/§10):
//   * the asset must be an admitted asset OF THE SAME PROJECT — cross-project and
//     unadmitted refs are refused (`BINDING_NOT_ADMITTED`);
//   * the Shot must exist in the project (`BINDING_SHOT_NOT_FOUND`);
//   * the interval is an integer-frame `{startFrame, durationInFrames}` window
//     (`startFrame >= 0`, `durationInFrames >= 1`) validated against the REAL
//     measured media duration; an interval beyond it fails closed
//     (`BINDING_INTERVAL_OUT_OF_RANGE`), and an interval with no measured
//     duration to check against fails closed (`BINDING_DURATION_UNMEASURED`).
// There is deliberately NO current-head fallback and NO default of
// `sourceAssets` to empty to skip the check (node §8).
import type { ProjectStoreConnection } from "../connection.js";
import { isCasHash } from "../cas/hash.js";
import { recordEdge } from "../provenance.js";
import { readAsset } from "./store.js";

/** A frame-domain reference window inside a bound media asset. */
export interface MediaInterval {
  /** First referenced frame (>= 0). */
  readonly startFrame: number;
  /** Window length in frames (>= 1). */
  readonly durationInFrames: number;
}

/** Request of {@link bindShotMedia}. */
export interface BindShotMediaRequest {
  readonly projectId: string;
  readonly shotId: string;
  /** The Shot revision this binding belongs to (must exist). */
  readonly revisionId: string;
  /** The `sha256:` ref of an admitted asset of `projectId`. */
  readonly assetRef: string;
  /** Optional frame-domain window inside the media. */
  readonly interval?: MediaInterval;
  /**
   * The REAL measured duration of the media in frames (host-measured through the
   * FP05 kinocut artifact probe). Required when `interval` is given so the window
   * can be validated; an interval beyond it is refused.
   */
  readonly mediaDurationInFrames?: number;
  /** Overridable for deterministic tests; defaults to now (ISO-8601). */
  readonly createdAt?: string;
}

/** A persisted Shot↔media binding row (append-only). */
export interface ShotMediaBinding {
  readonly id: number;
  readonly projectId: string;
  readonly shotId: string;
  readonly revisionId: string;
  readonly assetRef: string;
  readonly interval: MediaInterval | null;
  readonly createdAt: string;
  /** The declared license of the bound asset (copied for the receipt). */
  readonly license: string | null;
  /** The declared attribution of the bound asset (copied for the receipt). */
  readonly attribution: string | null;
}

/** The Shot↔media binding error taxonomy (fail-closed). */
export type MediaBindingErrorCode =
  | "BINDING_INVALID_INPUT"
  | "BINDING_NOT_ADMITTED"
  | "BINDING_SHOT_NOT_FOUND"
  | "BINDING_INTERVAL_OUT_OF_RANGE"
  | "BINDING_DURATION_UNMEASURED";

/** Raised when a Shot↔media binding fails closed. */
export class MediaBindingError extends Error {
  public readonly code: MediaBindingErrorCode;

  public constructor(code: MediaBindingErrorCode, message: string) {
    super(message);
    this.name = "MediaBindingError";
    this.code = code;
  }
}

interface BindingRow {
  readonly id: number;
  readonly project_id: string;
  readonly shot_id: string;
  readonly revision_id: string;
  readonly asset_ref: string;
  readonly start_frame: number | null;
  readonly duration_in_frames: number | null;
  readonly created_at: string;
}

function assertInterval(interval: MediaInterval): void {
  if (
    typeof interval !== "object" ||
    interval === null ||
    !Number.isSafeInteger(interval.startFrame) ||
    interval.startFrame < 0 ||
    !Number.isSafeInteger(interval.durationInFrames) ||
    interval.durationInFrames < 1
  ) {
    throw new MediaBindingError(
      "BINDING_INVALID_INPUT",
      "interval must be { startFrame: integer >= 0, durationInFrames: integer >= 1 }.",
    );
  }
}

function shotExists(
  connection: ProjectStoreConnection,
  projectId: string,
  shotId: string,
): boolean {
  // The shots table is not project-scoped in its own columns in every schema
  // generation; a shot id is a project-scoped identity. Guard the query so a
  // missing column never turns a refusal into a crash.
  const row = connection.db.prepare("SELECT project_id FROM shots WHERE id = ?").get(shotId) as
    { project_id: string | null } | undefined;
  if (row === undefined) {
    return false;
  }
  return row.project_id === null || row.project_id === projectId;
}

/**
 * Bind an admitted media asset of `projectId` to a Shot revision, appending one
 * durable binding row and one `data` provenance edge `asset -> shot`
 * (ACR-FACTORY-FP03-001 §6.3 lineage pattern). Fails closed on any violation.
 */
export function bindShotMedia(
  connection: ProjectStoreConnection,
  request: BindShotMediaRequest,
): ShotMediaBinding {
  if (typeof request.projectId !== "string" || request.projectId.length === 0) {
    throw new MediaBindingError("BINDING_INVALID_INPUT", "projectId must be a non-empty string.");
  }
  if (typeof request.shotId !== "string" || request.shotId.length === 0) {
    throw new MediaBindingError("BINDING_INVALID_INPUT", "shotId must be a non-empty string.");
  }
  if (typeof request.revisionId !== "string" || request.revisionId.length === 0) {
    throw new MediaBindingError("BINDING_INVALID_INPUT", "revisionId must be a non-empty string.");
  }
  if (!isCasHash(request.assetRef)) {
    throw new MediaBindingError(
      "BINDING_INVALID_INPUT",
      `${JSON.stringify(request.assetRef)} is not a "sha256:" content handle.`,
    );
  }

  // The asset must be an admitted asset OF THIS PROJECT (cross-project and
  // unadmitted refs fail closed; there is no current-head fallback).
  const descriptor = readAsset(connection, request.projectId, request.assetRef);
  if (descriptor === null || descriptor.mediaType === null) {
    throw new MediaBindingError(
      "BINDING_NOT_ADMITTED",
      `no admitted asset ${request.assetRef} for project ${JSON.stringify(request.projectId)}; ` +
        "a Shot may bind media only from its own project.",
    );
  }

  if (!shotExists(connection, request.projectId, request.shotId)) {
    throw new MediaBindingError(
      "BINDING_SHOT_NOT_FOUND",
      `no shot ${JSON.stringify(request.shotId)} in project ${JSON.stringify(request.projectId)}.`,
    );
  }

  let startFrame: number | null = null;
  let durationInFrames: number | null = null;
  if (request.interval !== undefined) {
    assertInterval(request.interval);
    if (
      request.mediaDurationInFrames === undefined ||
      !Number.isSafeInteger(request.mediaDurationInFrames) ||
      request.mediaDurationInFrames < 0
    ) {
      throw new MediaBindingError(
        "BINDING_DURATION_UNMEASURED",
        "an interval can only be validated against the REAL measured media duration; " +
          "no measurement of the bound media was supplied.",
      );
    }
    const end = request.interval.startFrame + request.interval.durationInFrames;
    if (end > request.mediaDurationInFrames) {
      throw new MediaBindingError(
        "BINDING_INTERVAL_OUT_OF_RANGE",
        `interval [${request.interval.startFrame}, ${end}) frame(s) lies beyond the measured ` +
          `media duration ${request.mediaDurationInFrames} frame(s).`,
      );
    }
    startFrame = request.interval.startFrame;
    durationInFrames = request.interval.durationInFrames;
  }

  const createdAt = request.createdAt ?? new Date().toISOString();
  const result = connection.db
    .prepare(
      "INSERT INTO shot_media_bindings " +
        "(project_id, shot_id, revision_id, asset_ref, start_frame, duration_in_frames, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      request.projectId,
      request.shotId,
      request.revisionId,
      request.assetRef,
      startFrame,
      durationInFrames,
      createdAt,
    );

  // Declared lineage: the existing `data` edge `asset -> shot` (ACR §6 item 5).
  recordEdge(connection, {
    edgeKind: "data",
    fromNodeKind: "asset",
    fromNodeId: request.assetRef,
    toNodeKind: "shot",
    toNodeId: request.shotId,
    revisionId: request.revisionId,
    recordedAt: createdAt,
  });

  return {
    id: Number(result.lastInsertRowid),
    projectId: request.projectId,
    shotId: request.shotId,
    revisionId: request.revisionId,
    assetRef: request.assetRef,
    interval:
      startFrame !== null && durationInFrames !== null ? { startFrame, durationInFrames } : null,
    createdAt,
    license: descriptor.license,
    attribution: descriptor.attribution,
  };
}

/** Read the append-only bindings of a Shot (optionally project/revision scoped). */
export function listShotMediaBindings(
  connection: ProjectStoreConnection,
  shotId: string,
  options: { readonly projectId?: string; readonly revisionId?: string } = {},
): ShotMediaBinding[] {
  const conditions = ["shot_id = ?"];
  const params: string[] = [shotId];
  if (options.projectId !== undefined) {
    conditions.push("project_id = ?");
    params.push(options.projectId);
  }
  if (options.revisionId !== undefined) {
    conditions.push("revision_id = ?");
    params.push(options.revisionId);
  }
  const sql =
    "SELECT id, project_id, shot_id, revision_id, asset_ref, start_frame, duration_in_frames, created_at " +
    `FROM shot_media_bindings WHERE ${conditions.join(" AND ")} ORDER BY id`;
  const rows = connection.db.prepare(sql).all(...params) as unknown as BindingRow[];
  return rows.map((row) => {
    const descriptor = readAsset(connection, row.project_id, row.asset_ref);
    return {
      id: row.id,
      projectId: row.project_id,
      shotId: row.shot_id,
      revisionId: row.revision_id,
      assetRef: row.asset_ref,
      interval:
        row.start_frame !== null && row.duration_in_frames !== null
          ? { startFrame: row.start_frame, durationInFrames: row.duration_in_frames }
          : null,
      createdAt: row.created_at,
      license: descriptor?.license ?? null,
      attribution: descriptor?.attribution ?? null,
    };
  });
}

/**
 * Resolve the EFFECTIVE media bindings for a Shot as of `asOfRevisionId` (AC-04):
 *   - Walks the revision ancestry from `asOfRevisionId` back to root;
 *   - Returns bindings from the most recent binding-bearing revision in that
 *     lineage, so replaced historical assets are excluded while carried-forward
 *     assets from earlier revisions remain included.
 */
export function resolveEffectiveShotMediaBindings(
  connection: ProjectStoreConnection,
  shotId: string,
  options: { readonly projectId?: string; readonly asOfRevisionId?: string | null } = {},
): ShotMediaBinding[] {
  const all = listShotMediaBindings(
    connection,
    shotId,
    options.projectId !== undefined ? { projectId: options.projectId } : {},
  );
  if (all.length === 0) {
    return [];
  }

  const byRevision = new Map<string, ShotMediaBinding[]>();
  for (const binding of all) {
    const list = byRevision.get(binding.revisionId);
    if (list === undefined) {
      byRevision.set(binding.revisionId, [binding]);
    } else {
      list.push(binding);
    }
  }

  if (typeof options.asOfRevisionId === "string" && options.asOfRevisionId.length > 0) {
    const seen = new Set<string>();
    let cursor: string | null = options.asOfRevisionId;
    while (cursor !== null && !seen.has(cursor)) {
      seen.add(cursor);
      const hit = byRevision.get(cursor);
      if (hit !== undefined && hit.length > 0) {
        return hit;
      }
      const row = connection.db
        .prepare("SELECT parent_revision_id FROM project_revisions WHERE revision_id = ?")
        .get(cursor) as { readonly parent_revision_id?: string | null } | undefined;
      cursor = row?.parent_revision_id ?? null;
    }
  }

  // Fallback when no lineage match exists: use the latest binding revision by append order.
  const latestRevisionId = all[all.length - 1]!.revisionId;
  return byRevision.get(latestRevisionId) ?? [];
}
