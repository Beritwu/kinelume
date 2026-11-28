// N08-03-ups-state-model — the S layer (session projection) contracts.
//
// Authority: docs/research/motion-mcp-arch-review/16-ui-project-state-boundary.md
//   R-S1 (S 层限额): the Gateway session state may hold ONLY
//   `{projectRef(指向 P 的修订句柄), 只读投影(structuredContent 缓存),
//   未提交的乐观覆盖/draft}`; it must never hold authoritative Project fields
//   and must be reconstructible from P at any time.
//   R-S3 (会话隔离): a missing session key must not degrade to a shared anonymous
//   bucket — the projection therefore carries a non-default `sessionKey`.
//
// The S layer complements (does not replace) the N05-06 `PreviewSession`, which
// is the Core-side session contract for preview-only state; both are explicitly
// non-truth and produce no Project revision (AI-02).
//
// No renderer name, adapter, `ProjectStoreConnection` or Project write path is
// reachable from this module.

/** A pointer to the committed P revision the session last observed (R-S1). */
export interface ProjectRef {
  readonly projectId: string;
  /** The ACR-001 canonical head revision id (the CAS guard basis). */
  readonly headRevisionId: string;
}

/** The minimal read-only projection of one shot (a structuredContent cache). */
export interface ReadonlyShot {
  readonly id: string;
  readonly order: number;
  readonly durationFrames: number;
}

/**
 * The read-only projection of P the session caches for the View (R-S1:
 * structuredContent 缓存). It is always reconstructible from the committed P
 * revision and carries no write path.
 */
export interface ReadonlyProjection {
  readonly shots: readonly ReadonlyShot[];
}

/**
 * The S-layer session projection. The three data fields are exactly R-S1's
 * allowance; `sessionKey` is the non-default session identity R-S3 requires.
 */
export interface SessionProjection {
  /** Non-default session identity (R-S3); never an anonymous shared bucket. */
  readonly sessionKey: string;
  readonly projectRef: ProjectRef;
  readonly readonlyProjection: ReadonlyProjection;
  /** Uncommitted optimistic overlay/draft; discardable, never export-readable. */
  readonly optimisticOverlay: Readonly<Record<string, unknown>>;
}

/** The committed P truth a projection is rebuilt from. */
export interface ProjectSnapshot {
  readonly projectRef: ProjectRef;
  readonly readonlyProjection: ReadonlyProjection;
}

/** The result of a committed write, used to re-sync the session from P. */
export interface CommittedWriteResult {
  readonly headRevisionId: string;
  readonly readonlyProjection: ReadonlyProjection;
}

/** Stable error codes for the session projection contract. */
export type SessionProjectionErrorCode =
  "SESSION_KEY_MISSING" | "SESSION_NOT_REBUILDABLE" | "SESSION_TRUTH_LEAK";

/** A structured error raised on an S-layer contract violation. */
export class SessionProjectionError extends Error {
  readonly code: SessionProjectionErrorCode;

  constructor(code: SessionProjectionErrorCode, message: string) {
    super(message);
    this.name = "SessionProjectionError";
    this.code = code;
  }
}
