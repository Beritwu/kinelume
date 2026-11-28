// ACR-SCENE-STUDIO-001: /** Unified conflict codes (spec 4.2 item 6). */
export type ConflictCode =
  | "field-changed"
  | "target-gone"
  | "target-replaced"
  | "exists"
  | "frame-occupied"
  | "anchor-gone"
  | "anchor-gone-appended"
  | "order-changed"
  | "parent-gone"
  | "parent-cycle"
  | "invariant"
  | "presence"
  | "already-restored"
  | "already-undone"
  | "revision-conflict"
  | "op-id-reused";

export interface Conflict {
  readonly code: ConflictCode;
  /** Human-readable address, e.g. `main/R/transform.position`. */
  readonly address: string;
  readonly message: string;
  readonly detail?: unknown;
}

/** Typed refusals of the ops layer. The input Scene is never modified. */
export type StudioErrorCode =
  | "bad-op"
  | "unknown-composition"
  | "unknown-layer"
  | "unknown-key"
  | "unknown-effect"
  | "duplicate-id"
  | "parent-cycle"
  | "key-collision"
  | "non-finite"
  | "unsafe-id"
  | "from-mismatch"
  | "invalid-scene";

export class StudioError extends Error {
  public readonly code: StudioErrorCode;
  public readonly path: string;
  /** For `invalid-scene`: the FP52 validator code that refused the result. */
  public readonly sceneCode: string | undefined;

  public constructor(code: StudioErrorCode, path: string, message: string, sceneCode?: string) {
    super(`${code} at ${path}: ${message}`);
    this.name = "StudioError";
    this.code = code;
    this.path = path;
    this.sceneCode = sceneCode;
  }
}
