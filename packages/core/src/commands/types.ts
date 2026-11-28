// N02-06 Project Command API — frozen input/entity types (node document §6/§9).
//
// The authoritative contract for every entity is the N02-01 JSON Schema set in
// `@motion/protocol` (the "Schema 类型句柄" referenced by node §6). Those schema
// handles are used at runtime for validation (see ./schema-validation.ts); the
// structural TypeScript shapes below mirror the same fields so command callers
// and downstream nodes (N03/N05/N07/N08) get static types without deep-importing
// the protocol package. N02-01 defers TypeScript generation to a later build
// step (packages/protocol/README.md), so these shapes are intentionally local.
//
// Field names and optionality are copied from packages/protocol/schema/*.json.
import type {
  ProjectHeadRecord,
  ProjectStoreConnection,
  ShotStyleBinding,
  RevisionRecord,
} from "@motion/project-store";

import type { TransitionOut } from "../sequence/boundary.js";

/** Frame-domain composition (`project.schema.json` → `composition`). */
export interface Composition {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly durationInFrames: number;
  readonly background?: string;
}

/** `asset.schema.json` — a content-addressed reference to external media. */
export interface AssetEntity {
  /** `sha256:<64 lowercase hex>`. */
  readonly id: string;
  readonly kind: string;
  readonly uri?: string;
  readonly meta?: Record<string, unknown>;
}

/** `shot.schema.json` → `time`. */
export interface ShotTime {
  readonly startFrame: number;
  readonly durationInFrames: number;
}

/** `renderer-binding.schema.json`. */
export interface RendererBindingEntity {
  readonly rendererId: string;
  readonly document: {
    readonly kind: string;
    /** Opaque content-addressed handle to the renderer-native document. */
    readonly ref: string;
  };
  readonly deterministic?: {
    readonly seed?: number;
    readonly glBackend?: string;
  };
}

/**
 * Versioned per-invocation seed policy (A04). `legacy-index` is the default when
 * omitted and preserves the pre-S2 behaviour byte-for-byte; `instance-id-v1`
 * derives the effective seed from `(projectSeed, shotId, instanceId)` so
 * reordering other invocations never changes this instance's animation.
 */
export type CapabilitySeedPolicy = "legacy-index" | "instance-id-v1";

/** `capability-invocation.schema.json`. */
export interface CapabilityInvocationEntity {
  readonly capabilityId: string;
  readonly version: string;
  /**
   * Stable invocation-instance identity, unique within a shot. Distinct from
   * `capabilityId`/`version` and from the renderer-native `target`.
   */
  readonly instanceId?: string;
  /** Stable identity of the recipe/style-pack application group that created it. */
  readonly groupId?: string;
  /** Versioned seed policy; omitted means the legacy policy. */
  readonly seedPolicy?: CapabilitySeedPolicy;
  readonly target?: string;
  readonly params: Record<string, unknown>;
  readonly time?: {
    readonly atFrame: number;
    readonly durationInFrames?: number;
    readonly easing?: {
      readonly type: string;
      readonly params?: readonly number[];
    };
  };
  readonly seed?: number;
}

/** `escape-hatch.schema.json` — typed, no inline code. */
export interface EscapeHatchEntity {
  readonly rendererId: string;
  readonly documentRef: string;
}

/** `acceptance-ref.schema.json` — reference-only, no embedded logic. */
export interface AcceptanceRefEntity {
  readonly specId: string;
  readonly params?: Record<string, unknown>;
}

/** `shot.schema.json` → optional `provenance`. */
export interface ShotProvenance {
  readonly parentRev?: string;
  readonly parentShotRev?: string;
}

/** The full `shot.schema.json` entity. */
export interface ShotEntity {
  readonly styleBinding?: ShotStyleBinding;
  readonly id: string;
  readonly order: number;
  readonly time: ShotTime;
  readonly renderer: RendererBindingEntity;
  readonly capability?: readonly CapabilityInvocationEntity[];
  readonly escapeHatch?: EscapeHatchEntity;
  readonly acceptance: readonly AcceptanceRefEntity[];
  readonly provenance?: ShotProvenance;
  /**
   * ACR-FACTORY-FP26-001 (APPROVED 2026-10-15) §6 item 3 / §9: the cross-shot
   * boundary transition declared on the OUTGOING shot. Optional; absent means the
   * shot hands off to its successor with no transition (a hard boundary).
   */
  readonly transitionOut?: TransitionOut;
  /**
   * S4 (VM-REQ-RUNTIME-ASSET-SEPARATION-001 A06/A07): the `sha256:` CAS address
   * of the immutable canonical binding document for every library application
   * group currently active on this shot. It is part of the canonical snapshot
   * (so it participates in the revision identity) and is inherited by normal
   * edits; only the atomic library-application entry writes a new one.
   */
  readonly libraryBindingRef?: string;
}

/** The full `project.schema.json` entity. */
export interface ProjectEntity {
  readonly schemaVersion: "0.1";
  readonly id: string;
  readonly composition: Composition;
  readonly seed: number;
  readonly assets: readonly AssetEntity[];
  readonly shots: readonly ShotEntity[];
}

/** `createProject` input (node §6 table; `schemaVersion` is fixed to "0.1"). */
export interface CreateProjectInput {
  readonly id: string;
  readonly composition: Composition;
  readonly seed: number;
  readonly assets?: readonly AssetEntity[];
}

/**
 * `createShot` input. `id` is required because `shot.schema.json` requires it;
 * `projectId` is the owning project (not a Shot field).
 */
export interface CreateShotInput {
  readonly styleBinding?: ShotStyleBinding;
  readonly projectId: string;
  readonly id: string;
  readonly order: number;
  readonly time: ShotTime;
  readonly renderer: RendererBindingEntity;
  readonly capability?: readonly CapabilityInvocationEntity[];
  readonly escapeHatch?: EscapeHatchEntity;
  readonly acceptance: readonly AcceptanceRefEntity[];
  readonly provenance?: ShotProvenance;
  /** ACR-FACTORY-FP26-001 §6 item 3: an optional cross-shot boundary transition. */
  readonly transitionOut?: TransitionOut;
  /** S4: an optional CAS binding document (normally written by the apply entry). */
  readonly libraryBindingRef?: string;
  /**
   * Optional CAS guard (ACR-001/ACR-002): when provided, the command commits the
   * write only if the project's canonical head still equals this revision id;
   * otherwise it rejects with `stale-revision` before writing anything. This is
   * the stale-write protection the Core Agent Facade passes from its
   * `SessionContext`. It is NOT a Shot field and is never persisted.
   */
  readonly expectedHeadRevisionId?: string;
  /**
   * FP52 §6 item 5.1: optional same-connection writer invoked inside
   * `createShotCommand`'s existing lock and `BEGIN` / `COMMIT` transaction.
   */
  readonly sceneBindingWriter?: (connection: ProjectStoreConnection) => void;
}

/**
 * `updateShot` patch. `id`/`projectId` are present here only so the command can
 * reject them with a precise validation error; every other key is a Shot field.
 */
export interface UpdateShotPatch {
  readonly styleBinding?: ShotStyleBinding;
  readonly id?: unknown;
  readonly projectId?: unknown;
  readonly order?: number;
  readonly time?: ShotTime;
  readonly renderer?: RendererBindingEntity;
  readonly capability?: readonly CapabilityInvocationEntity[];
  readonly escapeHatch?: EscapeHatchEntity;
  readonly acceptance?: readonly AcceptanceRefEntity[];
  readonly provenance?: ShotProvenance;
  /** ACR-FACTORY-FP26-001 §6 item 3: patch the cross-shot boundary transition. */
  readonly transitionOut?: TransitionOut;
  /**
   * S4 internal field: written only by the atomic library-application entry
   * (never exposed on the model-visible tool schema). Normal edits inherit the
   * current value because the merge reads it from the stored shot.
   */
  readonly libraryBindingRef?: string;
}

/** `updateShot` input (node §6 table). */
export interface UpdateShotInput {
  readonly shotId: string;
  readonly patch: UpdateShotPatch;
  /**
   * Optional CAS guard (ACR-001/ACR-002): see {@link CreateShotInput.expectedHeadRevisionId}.
   * The owning project is resolved from the shot; a mismatch rejects with
   * `stale-revision` before any write.
   */
  readonly expectedHeadRevisionId?: string;
  /**
   * FP52 §6 item 5.1 (Q12 = B): an optional same-connection writer invoked
   * inside `updateShotCommand`'s existing lock and `BEGIN` / `COMMIT`
   * transaction, before the capability rows are replaced.
   */
  readonly sceneBindingWriter?: (connection: ProjectStoreConnection) => void;
}

/**
 * `listShots` input — N02-06 extension (ACR-002 / CORE-AGENT-FACADE-01). Reads
 * the ordered Shot list of a project through the sanctioned command surface
 * rather than deep-importing the internal read-model.
 */
export interface ListShotsInput {
  readonly projectId: string;
}

/**
 * `removeShot` input — N02-06 extension (ACR-002 / CORE-AGENT-FACADE-01). The
 * frozen N02-06 command set had no delete semantics; this is the real primitive
 * the `update_shot op="remove"` tool needs. Deletes the Shot and its dependent
 * rows (renderer binding, capabilities, escape hatch, acceptance refs) and the
 * provenance edges that name it.
 */
export interface RemoveShotInput {
  readonly projectId: string;
  readonly shotId: string;
  /** Optional CAS guard; see {@link CreateShotInput.expectedHeadRevisionId}. */
  readonly expectedHeadRevisionId?: string;
}

/** The identity of a removed Shot, returned by `removeShot`. */
export interface RemovedShot {
  readonly projectId: string;
  readonly shotId: string;
}

/** `commitRevision` input (node §6 table). */
export interface CommitRevisionInput {
  readonly projectId: string;
}

/**
 * `commitRevisionIfHead` input — ACR-001 / N02-EXT-01 extension. Commits only if
 * the project's canonical head is still `expectedHeadRevisionId`; otherwise the
 * command rejects with `stale-revision` and writes nothing (AI-16 `base revision`).
 */
export interface CommitRevisionIfHeadInput {
  readonly projectId: string;
  readonly expectedHeadRevisionId: string;
}

/**
 * `setProjectHeadIfHead` input — ACR-001 / N02-EXT-01 extension. Moves the head
 * to `targetRevisionId` only if the current head is still `expectedHeadRevisionId`;
 * otherwise it rejects with `stale-revision` (rollback must not overwrite a
 * concurrently advanced head). `targetRevisionId` must belong to `projectId`.
 */
export interface SetProjectHeadIfHeadInput {
  readonly projectId: string;
  readonly expectedHeadRevisionId: string;
  readonly targetRevisionId: string;
}

/**
 * The public command surface. The first four commands are the frozen N02-06 §9
 * contract and keep their behavior; the last two are the ACR-001 / N02-EXT-01
 * extension that N02-06 §9 anticipates ("any later node that needs a new command
 * must declare it as an extension of this command set"). Every command is
 * asynchronous and inherits the single-writer serialization guarantee of
 * ./serialize-lock.ts.
 */
export interface ProjectCommandApi {
  createProject(input: CreateProjectInput): Promise<ProjectEntity>;
  createShot(input: CreateShotInput): Promise<ShotEntity>;
  updateShot(input: UpdateShotInput): Promise<ShotEntity>;
  commitRevision(input: CommitRevisionInput): Promise<RevisionRecord>;
  commitRevisionIfHead(input: CommitRevisionIfHeadInput): Promise<RevisionRecord>;
  setProjectHeadIfHead(input: SetProjectHeadIfHeadInput): Promise<ProjectHeadRecord>;
  /** N02-06 extension (ACR-002 / CORE-AGENT-FACADE-01): ordered Shot read query. */
  listShots(input: ListShotsInput): Promise<readonly ShotEntity[]>;
  /** N02-06 extension (ACR-002 / CORE-AGENT-FACADE-01): delete a Shot. */
  removeShot(input: RemoveShotInput): Promise<RemovedShot>;
}
