// N08-03-ups-state-model — the S layer (session projection) implementation.
//
// The projection is deliberately tiny and truth-free (R-S1): it holds a pointer
// to a committed P revision, a cached read-only projection of P, and an
// uncommitted optimistic overlay. Every mutation returns a new value; there is
// no hidden writable Project state and no `sessionProjects`-style shallow merge
// (the `16` §2.2 anti-pattern is structurally impossible here).
//
// `rebuildFromP` is the R-S1 falsifier: from a committed P snapshot it produces a
// projection with the same read-only fields and an empty overlay. If a projection
// ever held an authoritative field it could not be reconstructed from P, which is
// exactly the violation `assertRebuildableFromP` detects.
import {
  SessionProjectionError,
  type CommittedWriteResult,
  type ProjectRef,
  type ProjectSnapshot,
  type ReadonlyProjection,
  type SessionProjection,
} from "./contract.js";

/**
 * Session keys that are not real identities. A projection carrying one of these
 * has degraded to a shared bucket, which `16` R-S3 forbids. Comparison is
 * case-insensitive and trims surrounding whitespace.
 */
export const RESERVED_SESSION_KEYS = ["", "anonymous", "default", "shared"] as const;

/** The only field names an S-layer projection may carry (R-S1 + R-S3 identity). */
export const ALLOWED_PROJECTION_FIELDS = [
  "sessionKey",
  "projectRef",
  "readonlyProjection",
  "optimisticOverlay",
] as const;

/** Reject a missing/reserved session key (R-S3). */
export function assertSessionKey(sessionKey: string): void {
  const normalized = sessionKey.trim().toLowerCase();
  if (
    normalized.length === 0 ||
    (RESERVED_SESSION_KEYS as readonly string[]).includes(normalized)
  ) {
    throw new SessionProjectionError(
      "SESSION_KEY_MISSING",
      `session key ${JSON.stringify(sessionKey)} is missing or a shared default; ` +
        "the S layer must carry a real session identity (R-S3)",
    );
  }
}

/**
 * Create a projection. The read-only projection is the structuredContent cache
 * handed in by the session owner; the optimistic overlay starts empty.
 */
export function createSessionProjection(input: {
  readonly sessionKey: string;
  readonly projectRef: ProjectRef;
  readonly readonlyProjection: ReadonlyProjection;
}): SessionProjection {
  assertSessionKey(input.sessionKey);
  return {
    sessionKey: input.sessionKey,
    projectRef: { ...input.projectRef },
    readonlyProjection: input.readonlyProjection,
    optimisticOverlay: {},
  };
}

/** Add/replace one optimistic overlay entry (never a Core Command). */
export function setOptimisticOverlay(
  projection: SessionProjection,
  key: string,
  value: unknown,
): SessionProjection {
  return {
    ...projection,
    optimisticOverlay: { ...projection.optimisticOverlay, [key]: value },
  };
}

/** Drop all optimistic overlay entries (the draft is always discardable). */
export function clearOptimisticOverlay(projection: SessionProjection): SessionProjection {
  return { ...projection, optimisticOverlay: {} };
}

/**
 * Rebuild a projection from committed P truth (R-S1). The returned projection
 * has the snapshot's `projectRef`/`readonlyProjection` and an empty overlay.
 */
export function rebuildFromP(
  projection: SessionProjection,
  snapshot: ProjectSnapshot,
): SessionProjection {
  return {
    sessionKey: projection.sessionKey,
    projectRef: { ...snapshot.projectRef },
    readonlyProjection: snapshot.readonlyProjection,
    optimisticOverlay: {},
  };
}

function sameProjectRef(left: ProjectRef, right: ProjectRef): boolean {
  return left.projectId === right.projectId && left.headRevisionId === right.headRevisionId;
}

function sameReadonlyProjection(left: ReadonlyProjection, right: ReadonlyProjection): boolean {
  if (left.shots.length !== right.shots.length) {
    return false;
  }
  return left.shots.every((shot, index) => {
    const other = right.shots[index];
    return (
      other !== undefined &&
      shot.id === other.id &&
      shot.order === other.order &&
      shot.durationFrames === other.durationFrames
    );
  });
}

/**
 * Assert the projection is reconstructible from the committed P snapshot: after
 * `rebuildFromP` the read-only fields equal P exactly and the overlay is empty.
 * A failure means the projection holds state that P cannot reproduce — it has
 * become a second truth (R-S1).
 */
export function assertRebuildableFromP(
  projection: SessionProjection,
  snapshot: ProjectSnapshot,
): void {
  const rebuilt = rebuildFromP(projection, snapshot);
  const overlayEmpty = Object.keys(rebuilt.optimisticOverlay).length === 0;
  if (
    !sameProjectRef(rebuilt.projectRef, snapshot.projectRef) ||
    !sameReadonlyProjection(rebuilt.readonlyProjection, snapshot.readonlyProjection) ||
    !overlayEmpty
  ) {
    throw new SessionProjectionError(
      "SESSION_NOT_REBUILDABLE",
      `projection for session ${JSON.stringify(projection.sessionKey)} cannot be rebuilt from P`,
    );
  }
}

/** The field names actually present on a projection. */
export function projectionFieldNames(projection: SessionProjection): readonly string[] {
  return Object.keys(projection);
}

/**
 * Assert the projection carries no field outside R-S1's allowance, so it cannot
 * secretly hold an authoritative Project field.
 */
export function assertTruthFree(projection: SessionProjection): void {
  const allowed = new Set<string>(ALLOWED_PROJECTION_FIELDS);
  const leaked = Object.keys(projection).filter((field) => !allowed.has(field));
  if (leaked.length > 0) {
    throw new SessionProjectionError(
      "SESSION_TRUTH_LEAK",
      `projection holds non-S fields: ${leaked.join(", ")}`,
    );
  }
}

/**
 * The explicit `SessionContext` a write passes to the Core Agent Facade: the
 * ACR-002 `{projectId, headRevisionId}` CAS guard (ACR-001 concurrency model).
 */
export function sessionContextOf(projection: SessionProjection): {
  readonly projectId: string;
  readonly headRevisionId: string;
} {
  return {
    projectId: projection.projectRef.projectId,
    headRevisionId: projection.projectRef.headRevisionId,
  };
}

/**
 * Stale-write detection (ACR-002 ruling point 5): a session whose observed head
 * differs from the committed P head must have its write rejected by Core's CAS.
 */
export function isStale(projection: SessionProjection, actualHeadRevisionId: string): boolean {
  return projection.projectRef.headRevisionId !== actualHeadRevisionId;
}

/**
 * Re-sync the session from a committed write: adopt the new head and the new
 * read-only projection, and drop the optimistic overlay (the committed truth now
 * wins — `16` R-P5).
 */
export function applyCommittedWrite(
  projection: SessionProjection,
  result: CommittedWriteResult,
): SessionProjection {
  return {
    ...projection,
    projectRef: { ...projection.projectRef, headRevisionId: result.headRevisionId },
    readonlyProjection: result.readonlyProjection,
    optimisticOverlay: {},
  };
}
