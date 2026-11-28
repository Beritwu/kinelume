// CORE-AGENT-FACADE-01 — Core Application / Agent Facade contracts.
//
// Authorized by docs/construction/architecture-changes/ACR-002.md
// (`APPROVED WITH REVISED RESOLUTION`, 2026-10-06), ruling point 4:
//
//   新增一层薄的 Core Application / Agent Facade（Core Agent API）：Gateway 只做
//   `tool input → explicit session context → Core facade`；由 Core 内部负责 mint
//   id、读取 Project truth、解析 targetRef、Renderer selection、adapter
//   injection、artifact probing、expectedSpec、Verifier facts。Gateway =
//   translation，Core = business truth。
//
// Every type here is Core-internal. No renderer name, no adapter instance and no
// `ProjectStoreConnection` is exposed to the model: the Gateway passes only the
// tool-shaped `input` plus the explicit {@link SessionContext}.
import type {
  CheckEvidenceRef,
  CheckRegistry,
  DeliveryArtifactFacts,
  DeliveryExpectedSpec,
  DeliveryGateRun,
} from "@motion/verifier";
import type { ResolutionResult } from "@motion/capability-runtime/resolution";
import type { RecipeIndexEntry } from "@motion/capability-runtime/recipes";
import type { ProjectStoreConnection } from "@motion/project-store";

import type {
  AcceptanceRefEntity,
  Composition,
  ProjectCommandApi,
  ProjectEntity,
  RendererBindingEntity,
  ShotEntity,
  UpdateShotPatch,
} from "../commands/types.js";
import type {
  LibraryApplicationSummary,
  LibraryInstallStatus,
  LibraryItemKind,
  LibraryItemPin,
  LibraryMaterializeMode,
  LibraryParameterSlot,
  LibraryStylePackTemplate,
  LibraryV2Kind,
  LibraryViewerScope,
  LocalAssetLibrary,
} from "../library/index.js";
import type { EffectModule } from "../capability-effect/index.js";
import type {
  ExportInvoker,
  ExportInvokerOptions,
  ExportOutcome,
  ExportOutputSpec,
  RenderStep,
} from "../export-orchestration/index.js";
import type { PreviewOutcome, PreviewRenderPort } from "../preview-session/index.js";
import type { RendererAdapter } from "../renderer-adapter/index.js";
import type { RendererRequirement } from "../renderer-selection/index.js";
import type { ExportProjectOutcome } from "../sequence/index.js";

/**
 * The explicit session context the Gateway threads into every facade call
 * (ACR-002 ruling point 5; N08-03 owns the session layer that produces it).
 *
 * `headRevisionId` is the ACR-001 canonical head the session last observed.
 * Every model-initiated write passes it as a CAS guard, so a stale session can
 * never silently overwrite a concurrently advanced project.
 */
export interface SessionContext {
  readonly projectId: string;
  readonly headRevisionId: string;
  /**
   * S4: the host-supplied stable idempotency token for one logical library
   * application. It is threaded from the MCP `_meta` / Workbench operation
   * context; it is NOT a production run token. Omitted means a plain apply.
   */
  readonly applicationToken?: string;
}

// ---------------------------------------------------------------------------
// Tool-shaped inputs (mirrors of the N08-01-FIX-01 frozen `inputSchema`)
// ---------------------------------------------------------------------------

/** `create_shot` input (`apps/mcp-server/src/tools/schemas/create-shot.ts`). */
export interface CreateShotToolInput {
  readonly durationFrames: number;
  readonly order?: number;
}

/** `update_shot` input; `remove` must not carry a `patch` (schema-enforced). */
export interface UpdateShotToolInput {
  readonly shotId: string;
  readonly op?: "patch" | "remove";
  readonly patch?: UpdateShotToolPatch;
}

/**
 * S4 (A07): the command-level request for applying one exact library pin.
 *
 * `libraryItem` lives ONLY at the `update_shot` command boundary. Core resolves
 * and materializes it into real `CapabilityInvocationEntity[]` + a binding ref;
 * the request object itself is never written into the shot document.
 */
export interface LibraryItemPatchRequest {
  readonly pin: LibraryItemPin;
  readonly parameters?: Readonly<Record<string, unknown>>;
  readonly mode?: LibraryMaterializeMode;
  readonly targetGroupId?: string;
  readonly template?: LibraryStylePackTemplate;
}

/**
 * The `update_shot.patch` wire shape. `libraryItem` is mutually exclusive with
 * every other Shot patch field in P0 (enforced in Core, not by a top-level
 * `allOf` that strict MCP clients drop).
 */
export interface UpdateShotToolPatch extends UpdateShotPatch {
  readonly libraryItem?: LibraryItemPatchRequest;
}

/** `list_shots` input (no parameters). */
export interface ListShotsToolInput {
  readonly [key: string]: never;
}

/** `render` input. `renderer` is an optional v1 CORE override (enum value only). */
export interface RenderToolInput {
  readonly targetRef: string;
  readonly mode: "preview" | "export";
  readonly renderer?: string;
}

/** `validate` input. */
export interface ValidateToolInput {
  readonly targetRef: string;
}

/**
 * `camera_move` input (`apps/mcp-server/src/tools/schemas/camera-move.ts`).
 *
 * The frozen tool schema has no shot id ("apply to the current shot"); the
 * current-shot resolution is U/S-layer session state owned by N08-03, which
 * passes the resolved `shotId` explicitly. `amount` is advertised by the frozen
 * tool but has NO registered N03-02 parameter, so the facade rejects it rather
 * than silently dropping it (ACR-002: never fake a capability).
 */
export interface CameraMoveToolInput {
  readonly shotId: string;
  readonly direction: string;
  readonly amount?: number;
  readonly easing?: string;
  readonly durationFrames: number;
}

/** `transition` input; `shotId` is supplied by the session layer (see above). */
export interface TransitionToolInput {
  readonly shotId: string;
  readonly kind: string;
  readonly durationFrames: number;
  readonly easing?: string;
}

/** `find_recipe` input. */
export interface FindRecipeToolInput {
  readonly query: string;
}

/** `set_time` input — a U-layer cursor, never a Core Command (ACR-002 §6.1). */
export interface SetTimeToolInput {
  readonly shotId: string;
  readonly frame: number;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/** Result of a write that advances (or preserves) the canonical head. */
export interface HeadResult {
  readonly headRevisionId: string;
}

export interface CreateShotResult extends HeadResult {
  readonly shot: ShotEntity;
}

export interface UpdateShotResult extends HeadResult {
  readonly shot: ShotEntity | null;
  readonly removed: boolean;
  /** S4: present when the patch was a `libraryItem` application. */
  readonly libraryApplication?: LibraryApplicationSummary;
}

export interface ListShotsResult extends HeadResult {
  readonly shots: readonly ShotEntity[];
}

export interface CapabilityWriteResult extends HeadResult {
  readonly shot: ShotEntity;
  readonly resolution: ResolutionResult;
}

/**
 * The typed capability gap (A07/RA-26). It distinguishes a genuinely missing
 * asset from a missing dependency, a host/runtime incompatibility, an
 * unsupported declared feature and the need for controlled native adaptation —
 * it never assumes `vcg.vector.scene` is the answer.
 */
export const ASSET_GAP_KINDS = [
  "missing-asset",
  "missing-dependency",
  "incompatible-runtime",
  "unsupported-feature",
  "needs-native-adapter",
] as const;

export type AssetGapKind = (typeof ASSET_GAP_KINDS)[number];

export type AssetGapAction =
  | "escalate-to-director-model"
  | "install-dependency"
  | "upgrade-runtime"
  | "controlled-source-adaptation";

export interface AssetGapTicket {
  readonly status: "asset-gap-detected";
  readonly gapKind: AssetGapKind;
  readonly requestedQuery: string;
  readonly recommendedAction: AssetGapAction;
  /** The capability/format the missing content would have to satisfy. */
  readonly requiredCapability?: {
    readonly capabilityId?: string;
    readonly acceptedFormats: readonly string[];
    readonly parameters?: readonly LibraryParameterSlot[];
  };
  /** The build(s) the current runtime actually offers, when known. */
  readonly usedBuild?: string;
  readonly referenceResources?: readonly string[];
  readonly acceptanceInputs?: readonly string[];
}

/**
 * One scope-visible, typed library item returned by `find_recipe`: the exact
 * `pin`, its honest install status, the declared parameter schema/defaults and a
 * ready-to-use `update_shot.patch.libraryItem` call. No pin is parsed out of a
 * description string.
 */
export interface LibraryRecipeCandidate {
  readonly pin: LibraryItemPin;
  readonly kind: LibraryItemKind | LibraryV2Kind;
  readonly title: string;
  readonly description: string;
  readonly status: "ready" | "review-pending" | "incompatible" | "missing-dependency";
  /** Raw persisted lifecycle status when an install record exists. */
  readonly installStatus?: LibraryInstallStatus;
  readonly parameters: readonly LibraryParameterSlot[];
  readonly defaults: Readonly<Record<string, unknown>>;
  readonly usage: {
    readonly tool: "update_shot";
    readonly arguments: {
      readonly shotId: string;
      readonly op: "patch";
      readonly patch: {
        readonly libraryItem: LibraryItemPatchRequest;
      };
    };
  };
}

export interface FindRecipeResult {
  readonly recipes: readonly RecipeIndexEntry[];
  /** Scope-visible installed/cataloged library items (S4). */
  readonly libraryItems?: readonly LibraryRecipeCandidate[];
  readonly assetGap?: AssetGapTicket;
}

export interface SetTimeResult {
  readonly cursor: {
    readonly shotId: string;
    readonly frame: number;
  };
}

// ---------------------------------------------------------------------------
// Injected Core seams (never reachable from the Gateway/model)
// ---------------------------------------------------------------------------

/**
 * A read-only artifact measurement port (`validateTarget`).
 *
 * The Verifier gate compares measured facts; it never invokes a media tool
 * (I-13). In production this is the N05-04 kinocut `info` probe; tests inject a
 * deterministic fake. The facade constructs the `expectedSpec` and hands it in,
 * but the measured `facts` and the artifact evidence ref come from the port.
 */
export interface ArtifactProbeRequest {
  readonly targetRef: string;
  readonly projectId: string;
  readonly shotId: string | null;
  readonly expectedSpec: DeliveryExpectedSpec;
}

export interface ArtifactProbeResult {
  readonly renderedArtifactRef: CheckEvidenceRef;
  readonly facts: DeliveryArtifactFacts;
}

export type ArtifactProbePort = (request: ArtifactProbeRequest) => Promise<ArtifactProbeResult>;

/**
 * One typed check the FP12 measurement producers reported for a shot artifact
 * (ACR-FACTORY-FP48-001 §6 item 5 / FP48 node §6 item 9).
 *
 * `n/a` means no producer measured the check: it is reported as not-applicable,
 * NEVER as a pass (FP12 §6 item 3, the "measured nothing but reported pass"
 * defect the node fixes).
 */
export interface MeasuredShotCheck {
  readonly checkId: string;
  readonly verdict: "pass" | "fail" | "n/a";
  /** Layer tag (e.g. `delivery`/`motion`/`perceptual`); advisory metadata. */
  readonly layerTag?: string;
  readonly reason?: string;
}

/** The FP12 measurement evaluation of one rendered shot artifact. */
export interface MeasuredShotEvaluation {
  readonly checks: readonly MeasuredShotCheck[];
  /** The artifact the producers actually measured; must equal the probed ref. */
  readonly artifactRef?: CheckEvidenceRef;
  /** The reason the producers could not run, when they could not. */
  readonly unavailableReason?: string;
}

export interface MeasureShotArtifactRequest {
  readonly projectId: string;
  readonly shotId: string;
  readonly revisionId: string;
  readonly renderedArtifactRef: CheckEvidenceRef;
  readonly expectedSpec: DeliveryExpectedSpec;
}

/**
 * The FP12 measurement port `validateTarget` calls on the default path. In
 * production it is composed in the composition root from
 * `apps/mcp-server/src/measurement/wiring.ts` (the FP12 producers over kinocut);
 * tests inject a deterministic fake. Absent means the default validate path
 * evaluates container facts only (unchanged).
 */
export type MeasureShotArtifactPort = (
  request: MeasureShotArtifactRequest,
) => Promise<MeasuredShotEvaluation>;

/** Context the delivery-spec policy derives the expected spec from. */
export interface DeliverySpecContext {
  readonly projectId: string;
  readonly shotId: string | null;
  readonly composition: Composition;
  readonly durationInFrames: number;
  readonly shot: ShotEntity | null;
}

/** Maps resolved project/shot truth to the unambiguous delivery target. */
export type DeliverySpecPolicy = (context: DeliverySpecContext) => DeliveryExpectedSpec;

/**
 * The Core-side seams the facade is constructed with. None of these is visible
 * to the Gateway: the Gateway receives only the resulting {@link AgentFacade}
 * operations and calls them with `(ctx, input)`.
 */
export interface AgentFacadeConfig {
  readonly connection: ProjectStoreConnection;
  /** Defaults to `createProjectCommandApi(connection)`. */
  readonly commandApi?: ProjectCommandApi;
  /** The available v1 CORE adapter instances (N05-03/N05-05 injection). */
  readonly adapters?: readonly RendererAdapter[];
  /** The N05-04 export seam (injected; the sole post-processing call point). */
  readonly exportInvoker: ExportInvoker;
  /** Where exports write (may be overridden per mode by `outputSpecForMode`). */
  readonly outputSpec: ExportOutputSpec;
  /** Directory the final content-addressed artifact is published into. */
  readonly finalArtifactDirectory: string;
  /** Toolchain version for the N05-05 environment edge. */
  readonly toolchainVersion: string;
  /** Read-only artifact measurement port for `validateTarget`. */
  readonly artifactProbe: ArtifactProbePort;
  /**
   * Core's deterministic default renderer requirement when a shot has no more
   * specific signal. Defaults to `{ assetForm: "procedural-2d" }` (Canvas).
   */
  readonly defaultRendererRequirement?: RendererRequirement;
  /** Optional project/shot-specific requirement signal (overrides the default). */
  readonly requirementForShot?: (shot: ShotEntity, project: ProjectEntity) => RendererRequirement;
  /** Optional delivery-spec policy; defaults to a composition-derived policy. */
  readonly deliverySpecFor?: DeliverySpecPolicy;
  /** Default video codec for the derived expected spec (B′ IR carries none). */
  readonly videoCodec?: string;
  /** Default acceptance refs for a newly created shot (defaults to `[]`). */
  readonly defaultAcceptance?: readonly AcceptanceRefEntity[];
  /**
   * Production seam (ACR-FACTORY-FP04-001 §6 item 4): the admitted default
   * renderer document a new Shot should bind to, per renderer.
   *
   * When provided, `createShot` binds to the returned document and refuses any
   * binding whose document is not an admitted document of the project (the FP02
   * `updateShot` admission check, extended to creation). `null` keeps the legacy
   * synthetic-ref binding (harness/test seams, non-proof). When the seam is
   * absent entirely, `createShot` behaves exactly as before (legacy refs).
   */
  readonly defaultRendererBindingFor?: (input: {
    readonly projectId: string;
    readonly rendererId: string;
    readonly shotId: string;
  }) => RendererBindingEntity | null;
  /** Optional render step driving the selected adapter (N05-05 injection). */
  readonly renderStep?: RenderStep;
  /**
   * FP16 production preview seam (ACR-FACTORY-FP16-001 §6 item 1): the injected in-process
   * preview render port that produces cheap preview frames WITHOUT the kinocut export stage.
   *
   * When present, `renderTarget` routes `mode=preview` to it and never calls the N05-05
   * atomic export / export invoker / publication commit. When absent, a preview request
   * fails closed with `PREVIEW_RENDER_UNAVAILABLE` (the delivery path is never used as a
   * fallback for preview).
   */
  readonly previewRender?: PreviewRenderPort;
  /**
   * The renderer effect modules registered for the effect seam
   * (ACR-FACTORY-FP07-001 §6 items 1–2). The composition root supplies the
   * renderer-provided modules; the facade builds the module registry and
   * resolves a Shot's invocations through the published capability-by-binding
   * support matrix. Absent/empty means no capability is wired, so a Shot that
   * declares any invocation fails closed at `renderTarget`.
   */
  readonly effectModules?: readonly EffectModule[];
  /** Optional per-mode output spec; default keeps preview/final parity (AI-06). */
  readonly outputSpecForMode?: (mode: "preview" | "export") => ExportOutputSpec;
  /** Options forwarded to the export invoker. */
  readonly exportOptions?: ExportInvokerOptions;
  /** Optional check registry to register a validate run's entries into. */
  readonly registry?: CheckRegistry;
  /**
   * The installed content-component allow-list (FP48, ACR-FACTORY-FP48-001 §9):
   * the `content.<name>` capability ids the composition root installed from the
   * FP36 pack host. A `content.*` invocation whose id is not in this set is
   * refused at `updateShot` (write time). When ABSENT (non-production assembly),
   * NO content invocation is accepted, so a component can never be addressed
   * through a path that did not install it.
   */
  readonly contentComponentAllowList?: ReadonlySet<string>;
  /**
   * The FP12 measurement port (FP48 node §6 item 9) `validateTarget` calls on the
   * default path so measurement checks run over the rendered shot artifact.
   * Absent keeps the previous container-only behaviour.
   */
  readonly measureShotArtifact?: MeasureShotArtifactPort;
  /**
   * FP49 (ACR-FACTORY-FP49-001 §6 item 3): the host-only narration delivery port.
   *
   * When present, `updateShot` accepts a `narration.speak` invocation and the
   * export/project-export paths synthesize, measure, derive and deliver the
   * narration (audio + captions). When ABSENT (non-production assembly), NO
   * narration invocation is accepted at write time and a persisted one refuses
   * the render (`NARRATION_DELIVERY_NOT_CONFIGURED`); there is no silent
   * video-only fallback. Every field of the port is host configuration and never
   * reaches a model.
   */
  readonly narrationDelivery?: import("../narration-delivery/index.js").NarrationDeliveryPort;
  /**
   * FP49 item 9: the host CAS root used to re-read a delivered CaptionTrack and
   * sidecar during `validateTarget`. Set by the composition root (host
   * configuration, never a model); when absent, a delivered caption block is
   * reported fail-closed rather than silently skipped.
   */
  readonly captionEvidence?: { readonly casRoot: string };
  /**
   * FP52 §6 item 5.2/7: the host CAS root the `motion.scene` write path admits
   * Scene bytes into and the render path reads them back from. Host
   * configuration, never a model. When ABSENT (non-production assembly) no
   * `motion.scene` invocation is accepted and a persisted marker refuses the
   * render.
   */
  readonly motionScene?: {
    readonly casRoot: string;
    readonly mixAndMuxInvoker?: import("../export-orchestration/contract.js").AudioMixMuxInvoker;
  };
  /**
   * ACR-HOST-COMPOSITE-001: host-only read-only resolver turning project-admitted
   * FP28/FP29 image CAS refs (`content.image` / `vcg.ui.showcase` `assetHash`)
   * into hash-locked `data:image/*;base64,...` entries for `motionCasAssets`.
   * Returns `null` when an address is not admitted/licensed in the project, leaving
   * the host gate to fail closed unless it is a built-in FP37 static asset.
   */
  readonly resolveCasImageAsset?: (input: {
    readonly projectId: string;
    readonly assetRef: string;
    readonly brandRole?: "logo" | "font";
  }) => {
    readonly id: string;
    readonly hash: string;
    readonly dataUri: string;
    readonly reviewed: true;
  } | null;
  /**
   * S4 (A06/A07): the host-installed Asset Library seam. `update_shot` resolves
   * `patch.libraryItem` through this store and applies it via the SAME Core
   * atomic entry the Workbench uses; `find_recipe` queries it scope-aware.
   * `casRoot` is the trusted host directory that holds the immutable binding
   * documents (host configuration, never model-supplied).
   */
  readonly library?: {
    readonly assetLibrary: LocalAssetLibrary;
    readonly casRoot: string;
    readonly viewerScope?: LibraryViewerScope;
  };
  /** Overridable for deterministic tests. */
  readonly now?: () => number;
}

/**
 * The Core Agent Facade: the single seam the Gateway calls. Every operation
 * takes the explicit session context and a tool-shaped input; all business
 * truth (id minting, renderer selection, target resolution, export, verification)
 * stays inside Core.
 */
export interface AgentFacade {
  createShot(ctx: SessionContext, input: CreateShotToolInput): Promise<CreateShotResult>;
  updateShot(ctx: SessionContext, input: UpdateShotToolInput): Promise<UpdateShotResult>;
  listShots(ctx: SessionContext, input?: ListShotsToolInput): Promise<ListShotsResult>;
  /**
   * Read the stored canonical head revision id of the session's project (the
   * N02 `project_heads` pointer), or `null` when the project — or its head —
   * does not exist. Read-only: no write, no revision, no session state.
   *
   * This is the Project truth the gateway admission check (ACR-FACTORY-FP01-001
   * §6.1) compares a claimed `_meta.headRevisionId` against, so it can reject a
   * stale session before any tool dispatch while keeping `project-not-found`
   * distinguishable from the identity failures (I-8). Reads and writes are
   * additionally guarded inside Core (`assertHead`), so a stale session never
   * reaches a facade write or the `listShots` read.
   */
  readSessionHead(ctx: SessionContext): string | null;
  /**
   * N05-03 selection + adapter injection + N05-05 atomic export (mode `export`), or the
   * FP16 in-process preview path (mode `preview`). The `mode` field selects exactly one of
   * the two wired paths; preview never calls the export invoker or the publication commit.
   */
  renderTarget(
    ctx: SessionContext,
    input: RenderToolInput,
  ): Promise<ExportOutcome | PreviewOutcome | ExportProjectOutcome>;
  /**
   * FP26 (ACR-FACTORY-FP26-001 §6 item 2): compose every Shot of the session's
   * project into ONE delivery inside the single Remotion host and commit a
   * project-level receipt. This is a programmatic, NON model-visible entry point
   * (no new tool); invalid sequences fail closed before any render.
   *
   * Optional on the interface so existing facade doubles that predate FP26 stay
   * valid; `createAgentFacade` always implements it.
   */
  exportProject?(ctx: SessionContext): Promise<ExportProjectOutcome>;
  /** Artifact probing + expectedSpec/facts assembly + N06-02 gate. */
  validateTarget(ctx: SessionContext, input: ValidateToolInput): Promise<DeliveryGateRun>;
  /** N03-04 resolution + persist onto the shot. */
  cameraMove(ctx: SessionContext, input: CameraMoveToolInput): Promise<CapabilityWriteResult>;
  transition(ctx: SessionContext, input: TransitionToolInput): Promise<CapabilityWriteResult>;
  /** N03-05 recipe retrieval. */
  findRecipe(ctx: SessionContext, input: FindRecipeToolInput): Promise<FindRecipeResult>;
  /** U-layer frame cursor (not a Core Command; N08-03 owns the session) */
  setTime(ctx: SessionContext, input: SetTimeToolInput): Promise<SetTimeResult>;
  /** Reads the U-layer cursor for a shot, or `undefined` when unset. */
  currentTime(ctx: SessionContext, shotId: string): number | undefined;
}
