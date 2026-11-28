// M3 (VM-REQ-PRODUCTION-ASSETS-001 P3) / S1
// (VM-REQ-RUNTIME-ASSET-SEPARATION-001) — Local immutable versioned Asset
// Library contracts (`id@version@digest`, scope isolation, provenance, Visual QA
// proof, and pure `materializeLibraryItem` planning).
//
// Two payload schema versions coexist:
//   * V1 (`schemaVersion: 1`) — the single `capabilityId + defaultParams` shape.
//     Its bytes and digest semantics are frozen; see `v1.ts` for the compat
//     reader. Nothing here changes how V1 packages decode or hash.
//   * V2 (`schemaVersion: 2`) — a typed discriminated union. `pin.digest` covers
//     the FULL immutable payload (requires, dependencies, parameters, typed
//     content, provenance and declared scope). `proof` and mutable install state
//     stay OUTSIDE the payload, so a proof can never form a self-referential
//     digest.
//
// P0 executable kinds are `recipe`, `style-pack` and `media`. The remaining
// kinds are declared so data can name them honestly, but validation reports them
// as not-ready until their decoder/materializer exists (`validation.ts`).

import type { CapabilityInvocationEntity } from "../commands/types.js";

export const LIBRARY_ITEM_KINDS = [
  "character",
  "motion",
  "static-asset",
  "recipe",
  "style-pack",
] as const;

/** The frozen V1 asset kind vocabulary. */
export type LibraryItemKind = (typeof LIBRARY_ITEM_KINDS)[number];

export type LibraryScope =
  | { readonly kind: "global" }
  | { readonly kind: "workspace"; readonly workspaceId: string }
  | { readonly kind: "project"; readonly projectId: string };

export interface LibraryItemPin {
  readonly id: string;
  readonly version: string;
  readonly digest: string;
}

export interface LibraryProvenance {
  readonly sourceUrl: string;
  readonly upstreamRef: string;
  readonly license: string;
  readonly attribution: string;
  readonly converterBuild?: string;
  readonly sourceRunId?: string;
  /**
   * The producing attempt of `sourceRunId` for auto-extracted candidates
   * (S6/A15). Outside execution semantics; part of the immutable provenance.
   */
  readonly sourceAttemptId?: string;
}

export interface LibraryRequires {
  readonly adapterId?: string;
  readonly minAdapterBuild?: string;
  readonly rigFamily?: string;
}

/**
 * A dependency reference. V1 used `asset | font | audio | svg-source |
 * png-derived`; V2 adds the explicit `image | scene | model` roles and the
 * optional byte size / media type needed by the install closure.
 */
export const LIBRARY_DEPENDENCY_ROLES = [
  "asset",
  "font",
  "audio",
  "svg-source",
  "png-derived",
  "image",
  "scene",
  "model",
] as const;

export type LibraryDependencyRole = (typeof LIBRARY_DEPENDENCY_ROLES)[number];

export interface LibraryDependencyRef {
  readonly ref: string;
  readonly scope: LibraryScope;
  readonly role: LibraryDependencyRole;
  readonly license: string;
  readonly byteSize?: number;
  readonly mediaType?: string;
}

/** The frozen V1 payload: one capability id plus a free-form parameter bag. */
export interface LibraryPackagePayload {
  readonly schemaVersion: 1;
  readonly capabilityId: string;
  readonly defaultParams: Readonly<Record<string, unknown>>;
  readonly dependencies: readonly LibraryDependencyRef[];
  readonly metadata?: Readonly<Record<string, unknown>>;
}

/**
 * The declared business proof. It is OUTSIDE `pin.digest`; a boolean alone is a
 * declaration, never an executed visual-QA result. `evidenceRefs` (when present)
 * points at immutable evidence objects that a later verifier can validate.
 */
export interface LibraryVisualQaProof {
  readonly candidateDigest: string;
  readonly passed: boolean;
  readonly checks: readonly string[];
  readonly verifiedAt: string;
  readonly evidenceRefs?: readonly string[];
}

/**
 * The honest lifecycle of one installed library item (A05 / RA-24). It is
 * persisted SEPARATELY from the immutable package bytes: `installed_at` and
 * `updated_at` are install facts, never part of `pin.digest`.
 *
 *   discovered          — the catalog knows it but bytes are not local yet
 *   downloaded          — bytes are local, not activated
 *   verifying           — an activation/verification pass is in flight
 *   ready               — activated: bytes + compatibility + dependencies hold
 *   missing-dependency  — declared dependency bytes are absent/unreadable
 *   incompatible        — the current host cannot satisfy `requires`
 *   review-pending      — activated but its proof has not been really verified
 *   failed              — package bytes/validation failed
 *   deprecated          — intentionally retired (keep the old bytes readable)
 */
export const LIBRARY_INSTALL_STATUSES = [
  "discovered",
  "downloaded",
  "verifying",
  "ready",
  "missing-dependency",
  "incompatible",
  "review-pending",
  "failed",
  "deprecated",
] as const;

export type LibraryInstallStatus = (typeof LIBRARY_INSTALL_STATUSES)[number];

/**
 * The independent proof verdict. A publisher's `passed: true` boolean alone is
 * `legacy-boolean`/`declared`, never `verified`; only bytes read back from
 * storage and re-hashed against the referenced digest produce `verified`.
 */
export const LIBRARY_VERIFICATION_STATUSES = [
  "verified",
  "legacy-boolean",
  "declared",
  "unverified",
  "invalid",
] as const;

export type LibraryVerificationStatus = (typeof LIBRARY_VERIFICATION_STATUSES)[number];

/** The caller's project/workspace view used for catalog and install scoping. */
export interface LibraryViewerScope {
  readonly projectId?: string;
  readonly workspaceId?: string;
}

/** A local verification verdict (stored as `local_proof_json`). */
export interface LibraryLocalProof {
  readonly verified: boolean;
  readonly status: LibraryVerificationStatus;
  readonly reason: string;
  readonly evidenceRefs?: readonly string[];
  readonly checks?: readonly string[];
}

/** One persisted install/activation fact for `(pin, scope)`. */
export interface LibraryInstallRecord {
  /** `id@version@digest`. */
  readonly pinKey: string;
  /** The activation scope key (`global` | `workspace:<id>` | `project:<id>`). */
  readonly scopeKey: string;
  readonly pin: LibraryItemPin;
  readonly kind: LibraryItemKind | LibraryV2Kind;
  /** The publisher-declared scope of the package (not the activation scope). */
  readonly scope: LibraryScope;
  readonly status: LibraryInstallStatus;
  readonly verificationStatus: LibraryVerificationStatus;
  /** The host adapter build observed at activation, when declared. */
  readonly hostBuild?: string;
  readonly failureReason?: string;
  readonly installedAt: string;
  readonly updatedAt: string;
  readonly sourceUrl?: string;
  /** The publisher's proof exactly as published (never rewritten). */
  readonly publisherProof?: LibraryVisualQaProof;
  /** The local verdict produced by `verifyLibraryProof`. */
  readonly localProof?: LibraryLocalProof;
}

export interface LibraryDeprecatedInfo {
  readonly reason: string;
  readonly replacementPin?: LibraryItemPin;
}

export interface LibraryPublicationEnvelope {
  readonly pin: LibraryItemPin;
  readonly kind: LibraryItemKind;
  readonly title: string;
  readonly description: string;
  readonly tags: readonly string[];
  readonly scope: LibraryScope;
  readonly provenance: LibraryProvenance;
  readonly requires: LibraryRequires;
  readonly payload: LibraryPackagePayload;
  readonly proof: LibraryVisualQaProof;
  readonly deprecated?: LibraryDeprecatedInfo;
}

export interface LibraryHostCompatibility {
  readonly adapters: readonly string[];
  readonly rigFamilies: readonly string[];
  /** The concrete host adapter build, compared against `requires.minAdapterBuild`. */
  readonly adapterBuild?: string;
  /** The concrete installed component versions, compared exactly. */
  readonly componentVersions?: Readonly<Record<string, string>>;
  /** Host feature flags, compared against `requires.requiredFeatures`. */
  readonly features?: readonly string[];
}

/* ------------------------------------------------------------------ V2 types */

/**
 * The V2 kind union. The first three are executable in P0; every other kind is
 * declared so an asset can be represented honestly, but validation reports it as
 * not-ready until its decoder/materializer lands.
 */
export const LIBRARY_V2_KINDS = [
  "recipe",
  "style-pack",
  "media",
  "character",
  "action",
  "environment",
  "component",
  "effect",
  "audio",
  "skill",
  "motion",
  "static-asset",
] as const;

export type LibraryV2Kind = (typeof LIBRARY_V2_KINDS)[number];

/** The kinds whose decoder/materializer exists in P0. */
export const LIBRARY_P0_READY_KINDS = ["recipe", "style-pack", "media"] as const;

export type LibraryP0ReadyKind = (typeof LIBRARY_P0_READY_KINDS)[number];

export interface LibraryV2KindStatus {
  readonly ready: boolean;
  readonly reason: string;
}

/** Honest readiness for every declared V2 kind (non-P0 kinds are never ready). */
export const LIBRARY_V2_KIND_STATUS: Readonly<Record<LibraryV2Kind, LibraryV2KindStatus>> =
  Object.freeze({
    recipe: { ready: true, reason: "P0 recipe decoder/materializer" },
    "style-pack": { ready: true, reason: "P0 style-pack decoder/materializer" },
    media: { ready: true, reason: "P0 media decoder/materializer" },
    character: { ready: false, reason: "character decoder/materializer is not implemented in P0" },
    action: { ready: false, reason: "action decoder/materializer is not implemented in P0" },
    environment: {
      ready: true,
      reason:
        "environment decoder/materializer is provided by @motion/renderer-blender V2 stage packs",
    },
    component: { ready: false, reason: "component decoder/materializer is not implemented in P0" },
    effect: { ready: false, reason: "effect decoder/materializer is not implemented in P0" },
    audio: { ready: false, reason: "audio decoder/materializer is not implemented in P0" },
    skill: {
      ready: true,
      reason: "skill decoder/materializer is provided by @motion/core/director-skills",
    },
    motion: { ready: false, reason: "motion decoder/materializer is not implemented in P0" },
    "static-asset": {
      ready: false,
      reason: "static-asset maps to media only through the explicit V1 compatibility reader",
    },
  });

export interface LibraryRequiresV2 {
  readonly adapterId: string;
  readonly minAdapterBuild?: string;
  readonly componentVersions?: Readonly<Record<string, string>>;
  readonly rigFamily?: string;
  readonly requiredFeatures?: readonly string[];
  readonly schemaVersion?: number;
}

export const LIBRARY_PARAMETER_TYPES = [
  "number",
  "string",
  "boolean",
  "color",
  "enum",
  "asset-ref",
] as const;

export type LibraryParameterType = (typeof LIBRARY_PARAMETER_TYPES)[number];

/**
 * One declared parameter slot. This is a typed declaration, never a code slot:
 * there is deliberately no script/expression/source variant.
 */
export interface LibraryParameterSlot {
  readonly name: string;
  readonly type: LibraryParameterType;
  readonly required?: boolean;
  readonly defaultValue?: number | string | boolean;
  readonly enum?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly description?: string;
}

export interface RecipeInstanceTime {
  readonly atFrame: number;
  /**
   * Optional because a persisted `CapabilityInvocationEntity.time` may omit it
   * (e.g. a legacy invocation). Auto-extraction must preserve such a window
   * exactly instead of inventing a duration.
   */
  readonly durationInFrames?: number;
}

export interface RecipeInstanceLayout {
  readonly x?: number;
  readonly y?: number;
  readonly zIndex?: number;
  readonly opacity?: number;
  readonly blendMode?: string;
}

/** One stable component invocation inside a recipe/style-pack. */
export interface RecipeInstanceSpec {
  /** Stable instance identity; distinct from `capabilityId` and renderer targets. */
  readonly instanceId: string;
  readonly capabilityId: string;
  readonly componentVersion?: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly time?: RecipeInstanceTime;
  readonly layout?: RecipeInstanceLayout;
  readonly seed?: number;
  /**
   * Versioned seed policy preserved from the frozen invocation. Omitted means
   * the materializer's default (`instance-id-v1`); legacy invocations carry
   * `legacy-index` explicitly so extraction never silently changes animation.
   */
  readonly seedPolicy?: "legacy-index" | "instance-id-v1";
  readonly target?: string;
}

export interface RecipeTimelineSpec {
  readonly startFrame?: number;
  readonly durationInFrames?: number;
}

export interface RecipeCameraSpec {
  readonly move?: string;
  readonly atFrame?: number;
  readonly durationInFrames?: number;
}

export interface RecipeTransitionSpec {
  readonly type?: string;
  readonly durationInFrames?: number;
}

/** Maps a declared parameter slot onto an instance field. */
export interface RecipeBindingSpec {
  readonly slot: string;
  readonly instanceId: string;
  readonly parameter: string;
}

export interface RecipeContent {
  readonly kind: "recipe";
  readonly instances: readonly RecipeInstanceSpec[];
  readonly timeline?: RecipeTimelineSpec;
  readonly camera?: RecipeCameraSpec;
  readonly transition?: RecipeTransitionSpec;
  readonly sceneRef?: string;
  readonly subtitleRef?: string;
  readonly audioRef?: string;
  readonly bindings?: readonly RecipeBindingSpec[];
}

export interface LibraryStylePackTypography {
  readonly headingFontRef?: string;
  readonly bodyFontRef?: string;
  readonly monoFontRef?: string;
  readonly scale?: number;
  readonly lineHeight?: number;
}

export interface LibraryStylePackBrandSlot {
  readonly slot: string;
  readonly type: "text" | "color" | "image";
  readonly required?: boolean;
}

/**
 * Maps one declared parameter slot onto a component parameter for EVERY selected
 * style-pack instance that declares it (`accent` -> `accentColor`). Slots with no
 * explicit mapping fall back to a same-name parameter (e.g. `headline`).
 */
export interface LibraryStylePackParameterBinding {
  readonly slot: string;
  readonly parameter: string;
}

export interface LibraryStylePackContent {
  readonly kind: "style-pack";
  readonly packId: string;
  readonly palette: Readonly<Record<string, string>>;
  readonly typography?: LibraryStylePackTypography;
  readonly starterInstances: readonly RecipeInstanceSpec[];
  readonly introInstances?: readonly RecipeInstanceSpec[];
  readonly outroInstances?: readonly RecipeInstanceSpec[];
  readonly brandSlots?: readonly LibraryStylePackBrandSlot[];
  /** Explicit slot -> parameter mappings applied across the selected template. */
  readonly parameterBindings?: readonly LibraryStylePackParameterBinding[];
}

/**
 * A PURE-DATA algorithmic StylePack (`vcg.art.*`). It carries no fabricated
 * `starterInstances`: the host algorithm instantiates every frame deterministically
 * from `algorithmId`, the closed `data` parameter object and validated slot
 * overrides. `data` is validated with the authoritative art-style schema.
 */
export interface LibraryAlgorithmicStylePackContent {
  readonly kind: "style-pack";
  /** Stable pack id; must equal `variantId`. */
  readonly packId: string;
  /** `vcg.art.cel-anime` | `vcg.art.art-deco` | `vcg.art.ukiyo-e`. */
  readonly algorithmId: string;
  readonly variantId: string;
  readonly label: string;
  readonly palette: Readonly<Record<string, string>>;
  /** Closed algorithm parameter object (validated by `validateArtStyleParams`). */
  readonly data: Readonly<Record<string, unknown>>;
  /**
   * Optional and, when present, MUST be empty — a pure-data algorithmic pack
   * never ships hand-fabricated template instances.
   */
  readonly starterInstances?: readonly RecipeInstanceSpec[];
}

/** One PBR fact of a Blender environment stage pack. */
export interface LibraryEnvironmentPbr {
  readonly roughness: number;
  readonly metallic: number;
  readonly transmission: number;
}

/** Selection facts carried inside a Blender stage-pack content block. */
export interface LibraryEnvironmentSelectionMeta {
  readonly intentSummary: string;
  readonly domains: readonly string[];
  readonly supportedAspects: readonly string[];
  readonly recommendedFrames: { readonly min: number; readonly max: number };
  readonly tempo: string;
  readonly negativeUseCases: readonly string[];
}

/**
 * A `kind: "environment"` payload backed by a real Blender V2 stage pack
 * (`@motion/renderer-blender/src/v2-stage-packs.ts`).
 */
export interface LibraryEnvironmentContent {
  readonly kind: "environment";
  readonly engine: "blender";
  /** Built-in stage pack id, e.g. `blender.frosted-glass-showcase`. */
  readonly stagePackId: string;
  readonly stage: string;
  readonly descriptorVersion: string;
  readonly defaultSamples: number;
  readonly pbr: LibraryEnvironmentPbr;
  readonly cameraPresets: readonly string[];
  readonly blenderSelectionMeta?: LibraryEnvironmentSelectionMeta;
}

export interface LibraryDirectorSkillRule {
  readonly id: string;
  readonly rule: string;
  readonly rationale?: string;
}

export interface LibraryDirectorSkillAntiSlopCheck {
  readonly id: string;
  readonly check: string;
  readonly failWhen: string;
}

export interface LibraryDirectorSkillNumericBudget {
  readonly key: string;
  readonly value: number;
  readonly unit: string;
  readonly description: string;
}

/**
 * A `kind: "skill"` payload consumed by the real Director Skill engine
 * (`@motion/core/director-skills`). Pure data: rules, anti-slop checks and
 * numeric budgets only.
 */
export interface LibraryDirectorSkillContent {
  readonly kind: "skill";
  readonly skillCode: string;
  readonly stage: string;
  readonly version: string;
  readonly title: string;
  readonly summary: string;
  readonly rules: readonly LibraryDirectorSkillRule[];
  readonly antiSlopChecks: readonly LibraryDirectorSkillAntiSlopCheck[];
  readonly numericBudgets: readonly LibraryDirectorSkillNumericBudget[];
}

export const LIBRARY_MEDIA_KINDS = ["image", "video", "audio", "font"] as const;

export type LibraryMediaKind = (typeof LIBRARY_MEDIA_KINDS)[number];

export interface MediaContent {
  readonly kind: "media";
  readonly mediaKind: LibraryMediaKind;
  /** `sha256:<64hex>` CAS address of the immutable object. */
  readonly assetRef: string;
  readonly mediaType: string;
  readonly byteSize?: number;
  readonly durationFrames?: number;
  readonly width?: number;
  readonly height?: number;
}

/** A declared but not-yet-executable kind: its content is opaque pure data. */
export interface DeclaredLibraryContent {
  readonly kind: Exclude<LibraryV2Kind, LibraryP0ReadyKind | "environment" | "skill">;
  readonly [field: string]: unknown;
}

export type LibraryContentV2 =
  | RecipeContent
  | LibraryStylePackContent
  | LibraryAlgorithmicStylePackContent
  | LibraryEnvironmentContent
  | LibraryDirectorSkillContent
  | MediaContent
  | DeclaredLibraryContent;

/* --------------------------------------------------- selection metadata (M7-01) */

/** The aspect ratios a selectable V2 library item may honestly declare. */
export const LIBRARY_SELECTION_ASPECTS = ["16:9", "9:16", "1:1"] as const;

export type LibrarySelectionAspect = (typeof LIBRARY_SELECTION_ASPECTS)[number];

/** The editorial tempo a selectable V2 library item is tuned for. */
export const LIBRARY_SELECTION_TEMPOS = ["measured", "balanced", "snappy"] as const;

export type LibrarySelectionTempo = (typeof LIBRARY_SELECTION_TEMPOS)[number];

/**
 * Provenance/quality tier visible to the selector. `frontier-distilled` items
 * were distilled from a frontier authoring pass; `community-verified` items
 * passed independent community review. Neither tier substitutes for the
 * immutable provenance/license facts carried by the payload.
 */
export const LIBRARY_SELECTION_ORIGIN_TIERS = ["frontier-distilled", "community-verified"] as const;

export type LibrarySelectionOriginTier = (typeof LIBRARY_SELECTION_ORIGIN_TIERS)[number];

/**
 * Declared capacity of one selectable library item. Stage-1 hard filtering in
 * `@motion/core/selector` compares the caller's slot requirements against these
 * facts. An omitted optional limit means "no declared limit"; it is never
 * treated as an invented capacity.
 */
export interface LibrarySelectionCapacity {
  readonly textSlots: number;
  readonly maxHeadlineChars?: number;
  readonly maxDataItems?: number;
  readonly acceptsMediaSlot?: boolean;
}

/**
 * Model-facing selection metadata (M7-01). Optional and additive: existing V2
 * payloads without it remain 100% valid, while the selector pipeline can only
 * reason about items that declare it honestly.
 *
 * `recommendedFrames` is the inclusive `[minFrames, maxFrames]` range a shot may
 * target. `intentSummary` MUST be a concrete description — boilerplate such as
 * `"Community SVG"` is rejected fail-closed by `validation.ts`.
 */
export interface LibrarySelectionMeta {
  readonly intentSummary: string;
  readonly domains: readonly string[];
  readonly supportedAspects: readonly LibrarySelectionAspect[];
  readonly recommendedFrames: readonly [number, number];
  readonly capacity: LibrarySelectionCapacity;
  readonly tempo: LibrarySelectionTempo;
  readonly negativeUseCases: readonly string[];
  readonly originTier: LibrarySelectionOriginTier;
}

/** The full immutable V2 payload covered by `pin.digest`. */
export interface LibraryPayloadV2 {
  readonly schemaVersion: 2;
  readonly kind: LibraryV2Kind;
  readonly requires: LibraryRequiresV2;
  readonly dependencies: readonly LibraryDependencyRef[];
  readonly parameters: readonly LibraryParameterSlot[];
  readonly content: LibraryContentV2;
  /** Immutable provenance. `pin.digest` covers this field. */
  readonly provenance: LibraryProvenance;
  /** Immutable declared scope. `pin.digest` covers this field. */
  readonly declaredScope: LibraryScope;
  /**
   * Optional model-facing selection metadata (M7-01). Additive: payloads
   * without it stay valid; the Stage-1..3 selector only reasons about items that
   * declare it. Covered by `pin.digest` when present.
   */
  readonly selectionMeta?: LibrarySelectionMeta;
  /** Intentionally open user metadata; never interpreted as instructions. */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface LibraryPublicationEnvelopeV2 {
  readonly pin: LibraryItemPin;
  /** Must equal `payload.kind` (validated; never two conflicting facts). */
  readonly kind: LibraryV2Kind;
  readonly title: string;
  readonly description: string;
  readonly tags: readonly string[];
  /**
   * Optional display mirrors of `payload.declaredScope`/`payload.provenance`/
   * `payload.requires`. When present they must match the payload exactly; the
   * payload is the single immutable fact source and is what `pin.digest` covers.
   */
  readonly scope?: LibraryScope;
  readonly provenance?: LibraryProvenance;
  readonly requires?: LibraryRequiresV2;
  readonly payload: LibraryPayloadV2;
  /** Outside `pin.digest`; a declaration, never an automatic visual pass. */
  readonly proof?: LibraryVisualQaProof;
  readonly deprecated?: LibraryDeprecatedInfo;
}

export type AnyLibraryPublicationEnvelope =
  LibraryPublicationEnvelope | LibraryPublicationEnvelopeV2;

export type AnyLibraryPayload = LibraryPackagePayload | LibraryPayloadV2;

export interface MaterializeLibraryItemInput {
  readonly projectId: string;
  readonly targetShotId: string;
  readonly itemPin: LibraryItemPin;
  readonly parameters?: Readonly<Record<string, unknown>>;
  readonly expectedHeadRevisionId: string;
  /**
   * How the materialized instances combine with the target shot. Defaults to
   * `"append"`, or `"replace-group"` when `targetGroupId` is supplied.
   */
  readonly mode?: LibraryMaterializeMode;
  /** The existing application group to replace (`replace-group`). */
  readonly targetGroupId?: string;
  /** Style-pack bookend selection; recipes ignore it. Defaults to `"starter"`. */
  readonly template?: LibraryStylePackTemplate;
  /**
   * The shot's current capability invocations, used to enforce the existing
   * single-instance rules (`camera.move`, `transition`, `motion.scene`). The
   * planner never writes them; this is a read-only conflict input.
   */
  readonly existingCapabilities?: readonly CapabilityInvocationEntity[];
  /** The concrete host adapter build for the dependency lock (optional). */
  readonly hostBuild?: string;
}

export type LibraryMaterializeMode = "append" | "replace-group" | "replace-shot";

export type LibraryStylePackTemplate = "starter" | "intro" | "outro";

export interface MaterializedLibraryDependencyLock {
  readonly pin: LibraryItemPin;
  readonly dependencies: readonly LibraryDependencyRef[];
  /** Exact component version per materialized capability id. */
  readonly componentVersions: Readonly<Record<string, string>>;
  /** The host/adapter build the plan was produced against. */
  readonly runtimeBuild: string;
  readonly adapterId: string;
}

export interface MaterializedLibrarySourceBinding {
  readonly pin: LibraryItemPin;
  readonly provenance: LibraryProvenance;
  readonly groupId: string;
  /** The caller's parameter overrides (already validated against the V2 slots). */
  readonly parameterOverrides: Readonly<Record<string, unknown>>;
  readonly instanceIds: readonly string[];
}

export interface MaterializedLibraryResources {
  readonly sceneRef?: string;
  readonly subtitleRef?: string;
  readonly audioRef?: string;
  readonly mediaRef?: string;
  readonly mediaKind?: LibraryMediaKind;
  readonly mediaType?: string;
}

export interface MaterializedLibraryPlan {
  readonly projectId: string;
  readonly targetShotId: string;
  readonly expectedHeadRevisionId: string;
  /** The materialized library kind (V1 or V2 kind). */
  readonly kind: LibraryItemKind | LibraryV2Kind;
  readonly mode: LibraryMaterializeMode;
  readonly targetGroupId?: string;
  /** The stable application group id assigned to every materialized invocation. */
  readonly groupId: string;
  /** Stable per-shot instance ids, in invocation order. */
  readonly instanceIds: readonly string[];
  /**
   * The full materialized invocation list. V1 keeps `validatedPatch` for
   * backwards compatibility; V2 callers use this complete list.
   */
  readonly invocations: readonly CapabilityInvocationEntity[];
  /**
   * Backwards-compatible primary patch: the first materialized invocation (V1:
   * the single migrated invocation).
   */
  readonly validatedPatch: {
    readonly capabilityId: string;
    readonly params: Readonly<Record<string, unknown>>;
  };
  readonly resources?: MaterializedLibraryResources;
  readonly dependencyLock: MaterializedLibraryDependencyLock;
  readonly sourceBinding: MaterializedLibrarySourceBinding;
  readonly previewInputs: Readonly<Record<string, unknown>>;
}

/* --------------------------------------- durable application + bindings (S4) */

/**
 * One active library application group recorded in the shot's canonical binding
 * document. Everything here is immutable execution/source fact: the pin, the
 * provenance, the resolved dependency lock, the caller's validated parameter
 * overrides and the stable instance ids materialized for the group.
 */
export interface LibraryBindingGroup {
  readonly groupId: string;
  readonly pin: LibraryItemPin;
  readonly kind: LibraryItemKind | LibraryV2Kind;
  readonly provenance: LibraryProvenance;
  readonly dependencyLock: MaterializedLibraryDependencyLock;
  readonly parameterOverrides: Readonly<Record<string, unknown>>;
  readonly instanceIds: readonly string[];
}

/**
 * The immutable canonical binding document referenced by
 * `Shot.libraryBindingRef`. `append` preserves prior groups, `replace-group`
 * replaces exactly the target group, and `replace-shot` replaces the list.
 */
export interface LibraryBindingDocument {
  readonly schemaVersion: 1;
  readonly groups: readonly LibraryBindingGroup[];
}

/** Input of the Core atomic `applyLibraryPlanIfHead` entry. */
export interface ApplyLibraryPlanInput {
  readonly projectId: string;
  readonly targetShotId: string;
  readonly itemPin: LibraryItemPin;
  readonly expectedHeadRevisionId: string;
  readonly parameters?: Readonly<Record<string, unknown>>;
  readonly mode?: LibraryMaterializeMode;
  readonly targetGroupId?: string;
  readonly template?: LibraryStylePackTemplate;
  /**
   * Host-supplied stable idempotency token for one logical apply operation. A
   * retry with the same token + same request fingerprint returns the original
   * result even after the head moved; a different request under the same token
   * fails closed.
   */
  readonly applicationToken?: string;
  /** Override for deterministic tests; defaults to the canonical request hash. */
  readonly requestFingerprint?: string;
  /** The caller's project/workspace view for install-scope checks. */
  readonly viewerScope?: LibraryViewerScope;
  readonly hostBuild?: string;
}

/** Result of one atomic library application (also persisted for idempotency). */
export interface LibraryApplicationSummary {
  readonly projectId: string;
  readonly shotId: string;
  readonly groupId: string;
  readonly instanceIds: readonly string[];
  readonly appliedPin: LibraryItemPin;
  readonly kind: LibraryItemKind | LibraryV2Kind;
  readonly mode: LibraryMaterializeMode;
  readonly revisionId: string;
  readonly headRevisionId: string;
  readonly libraryBindingRef: string;
  readonly applicationToken?: string;
  /** True when this call replayed a previously committed application. */
  readonly idempotent: boolean;
}

export type LibraryErrorCode =
  | "LIBRARY_DIGEST_MISMATCH"
  | "LIBRARY_PROOF_INVALID"
  | "LIBRARY_VERSION_CONFLICT"
  | "LIBRARY_SCOPE_VIOLATION"
  | "LIBRARY_INCOMPATIBLE_HOST"
  | "LIBRARY_MISSING_DEPENDENCY"
  | "LIBRARY_NOT_FOUND"
  | "LIBRARY_INVALID_INPUT"
  | "LIBRARY_KIND_NOT_READY"
  | "LIBRARY_INSTANCE_CONFLICT"
  | "LIBRARY_INVALID_PARAMETER_OVERRIDE"
  | "LIBRARY_APPLICATION_CONFLICT"
  | "LIBRARY_UNSUPPORTED_OPERATION";

export class LibraryError extends Error {
  readonly code: LibraryErrorCode;

  constructor(code: LibraryErrorCode, message: string) {
    super(message);
    this.name = "LibraryError";
    this.code = code;
  }
}
