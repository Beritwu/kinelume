// FP18-mcp-app-workbench-ui + ACR-MCP-APP-A4 — app-only (view-to-server) operations.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP18-mcp-app-workbench-ui.md §6/§9.
//   - docs/construction/architecture-changes/ACR-FACTORY-FP18-001.md §6 items 2–4.
//   - docs/construction/architecture-changes/ACR-MCP-APP-A4.md §6 items 1–2.
//
// Supports BOTH:
//   1. Non-`tools/call` JSON-RPC methods (`ui/*`) over the single channel (`FP18`).
//   2. Extension-gated SEP-1865 `visibility: ["app"]` `ui_*` tool names when the host
//      declares `io.modelcontextprotocol/ui` (`ACR-MCP-APP-A4`), hidden from standard
//      model `tools/list` so the 9-tool model surface (`AI-04`) is 100% unchanged.

import type { WorkbenchStylePackProjection } from "./projection.js";

/** Canonical resource URI for the single-runtime Director Workbench (`ACR-MCP-APP-A4`). */
export const WORKBENCH_RESOURCE_URI = "ui://motion/workbench";

/** Canonical MCP Apps HTML profile MIME type (`SEP-1865` / `2025-06-18`). */
export const MCP_APP_HTML_MIME_TYPE = "text/html;profile=mcp-app";

/** MCP Apps capability extension key advertised during `initialize`. */
export const MCP_UI_EXTENSION_ID = "io.modelcontextprotocol/ui";

/** The three FP18 app-only JSON-RPC methods (`ui/*`) on the one existing channel. */
export const WORKBENCH_OPERATION_METHODS = {
  getProjection: "ui/get-projection",
  switchRevision: "ui/switch-revision",
  adjustParameter: "ui/adjust-parameter",
} as const;

/** Additional ACR-MCP-APP-A4 Director app-only JSON-RPC methods (`ui/*`) on the same channel. */
export const DIRECTOR_OPERATION_METHODS = {
  listStylePacks: "ui/list-style-packs",
  importBrandAsset: "ui/import-brand-asset",
  importClipAsset: "ui/import-clip-asset",
  applyStylePack: "ui/apply-style-pack",
  previewShot: "ui/preview-shot",
  validateShot: "ui/validate-shot",
} as const;

/** ACR-SCENE-STUDIO-001 (ST-08b) Bidirectional Scene Studio app-only JSON-RPC methods (`ui/*`). */
export const SCENE_STUDIO_OPERATION_METHODS = {
  sceneGet: "ui/scene-get",
  sceneEdit: "ui/scene-edit",
  sceneUndo: "ui/scene-undo",
  sceneRedo: "ui/scene-redo",
  sceneFrame: "ui/scene-frame",
} as const;

/** M3 Asset Library (资源库) app-only JSON-RPC methods (`ui/*`, never model-visible). */
export const ASSET_LIBRARY_OPERATION_METHODS = {
  listLibrary: "ui/list-library",
  installLibraryItem: "ui/install-library-item",
  applyLibraryItem: "ui/apply-library-item",
  saveLibraryRecipe: "ui/save-library-recipe",
  generateMedia: "ui/generate-media",
  syncRemoteLibrary: "ui/sync-remote-library",
} as const;

/** Default public GitHub raw index for Video Master's open-license vector asset library. */
export const DEFAULT_REMOTE_LIBRARY_INDEX_URL =
  "https://raw.githubusercontent.com/Beritwu/kinelume-assets/main/index.json";

/** Capability-gated `visibility: ["app"]` tool names mapped 1:1 to `ui/*` operation methods. */
export const WORKBENCH_APP_TOOL_NAMES = {
  getProjection: "ui_get_projection",
  switchRevision: "ui_switch_revision",
  adjustParameter: "ui_adjust_parameter",
  listStylePacks: "ui_list_style_packs",
  importBrandAsset: "ui_import_brand_asset",
  importClipAsset: "ui_import_clip_asset",
  applyStylePack: "ui_apply_style_pack",
  previewShot: "ui_preview_shot",
  validateShot: "ui_validate_shot",
  sceneGet: "ui_scene_get",
  sceneEdit: "ui_scene_edit",
  sceneUndo: "ui_scene_undo",
  sceneRedo: "ui_scene_redo",
  sceneFrame: "ui_scene_frame",
  listLibrary: "ui_list_library",
  installLibraryItem: "ui_install_library_item",
  applyLibraryItem: "ui_apply_library_item",
  saveLibraryRecipe: "ui_save_library_recipe",
  generateMedia: "ui_generate_media",
  syncRemoteLibrary: "ui_sync_remote_library",
} as const;

/** Map an app-only `ui_*` tool name to its canonical `ui/*` operation method, or `undefined`. */
export function appToolNameToWorkbenchMethod(
  toolName: string,
):
  | WorkbenchOperationMethod
  | DirectorOperationMethod
  | SceneStudioOperationMethod
  | AssetLibraryOperationMethod
  | undefined {
  switch (toolName) {
    case WORKBENCH_APP_TOOL_NAMES.getProjection:
      return WORKBENCH_OPERATION_METHODS.getProjection;
    case WORKBENCH_APP_TOOL_NAMES.switchRevision:
      return WORKBENCH_OPERATION_METHODS.switchRevision;
    case WORKBENCH_APP_TOOL_NAMES.adjustParameter:
      return WORKBENCH_OPERATION_METHODS.adjustParameter;
    case WORKBENCH_APP_TOOL_NAMES.listStylePacks:
      return DIRECTOR_OPERATION_METHODS.listStylePacks;
    case WORKBENCH_APP_TOOL_NAMES.applyStylePack:
      return DIRECTOR_OPERATION_METHODS.applyStylePack;
    case WORKBENCH_APP_TOOL_NAMES.importBrandAsset:
      return DIRECTOR_OPERATION_METHODS.importBrandAsset;
    case WORKBENCH_APP_TOOL_NAMES.importClipAsset:
      return DIRECTOR_OPERATION_METHODS.importClipAsset;
    case WORKBENCH_APP_TOOL_NAMES.previewShot:
      return DIRECTOR_OPERATION_METHODS.previewShot;
    case WORKBENCH_APP_TOOL_NAMES.validateShot:
      return DIRECTOR_OPERATION_METHODS.validateShot;
    case WORKBENCH_APP_TOOL_NAMES.sceneGet:
      return SCENE_STUDIO_OPERATION_METHODS.sceneGet;
    case WORKBENCH_APP_TOOL_NAMES.sceneEdit:
      return SCENE_STUDIO_OPERATION_METHODS.sceneEdit;
    case WORKBENCH_APP_TOOL_NAMES.sceneUndo:
      return SCENE_STUDIO_OPERATION_METHODS.sceneUndo;
    case WORKBENCH_APP_TOOL_NAMES.sceneRedo:
      return SCENE_STUDIO_OPERATION_METHODS.sceneRedo;
    case WORKBENCH_APP_TOOL_NAMES.sceneFrame:
      return SCENE_STUDIO_OPERATION_METHODS.sceneFrame;
    case WORKBENCH_APP_TOOL_NAMES.listLibrary:
      return ASSET_LIBRARY_OPERATION_METHODS.listLibrary;
    case WORKBENCH_APP_TOOL_NAMES.installLibraryItem:
      return ASSET_LIBRARY_OPERATION_METHODS.installLibraryItem;
    case WORKBENCH_APP_TOOL_NAMES.applyLibraryItem:
      return ASSET_LIBRARY_OPERATION_METHODS.applyLibraryItem;
    case WORKBENCH_APP_TOOL_NAMES.saveLibraryRecipe:
      return ASSET_LIBRARY_OPERATION_METHODS.saveLibraryRecipe;
    case WORKBENCH_APP_TOOL_NAMES.generateMedia:
      return ASSET_LIBRARY_OPERATION_METHODS.generateMedia;
    case WORKBENCH_APP_TOOL_NAMES.syncRemoteLibrary:
      return ASSET_LIBRARY_OPERATION_METHODS.syncRemoteLibrary;
    default:
      return undefined;
  }
}

/** One member of {@link WORKBENCH_OPERATION_METHODS}. */
export type WorkbenchOperationMethod =
  (typeof WORKBENCH_OPERATION_METHODS)[keyof typeof WORKBENCH_OPERATION_METHODS];

/** One member of {@link DIRECTOR_OPERATION_METHODS}. */
export type DirectorOperationMethod =
  (typeof DIRECTOR_OPERATION_METHODS)[keyof typeof DIRECTOR_OPERATION_METHODS];

/** One member of {@link SCENE_STUDIO_OPERATION_METHODS}. */
export type SceneStudioOperationMethod =
  (typeof SCENE_STUDIO_OPERATION_METHODS)[keyof typeof SCENE_STUDIO_OPERATION_METHODS];

/** One member of {@link ASSET_LIBRARY_OPERATION_METHODS}. */
export type AssetLibraryOperationMethod =
  (typeof ASSET_LIBRARY_OPERATION_METHODS)[keyof typeof ASSET_LIBRARY_OPERATION_METHODS];

/** The set of FP18 app-only operation methods. */
export const WORKBENCH_METHOD_SET: readonly string[] = Object.values(WORKBENCH_OPERATION_METHODS);

/** The complete set of FP18 + ACR-MCP-APP-A4 + ACR-SCENE-STUDIO-001 + M3 Asset Library app-only operation methods. */
export const ALL_WORKBENCH_METHOD_SET: readonly string[] = [
  ...Object.values(WORKBENCH_OPERATION_METHODS),
  ...Object.values(DIRECTOR_OPERATION_METHODS),
  ...Object.values(SCENE_STUDIO_OPERATION_METHODS),
  ...Object.values(ASSET_LIBRARY_OPERATION_METHODS),
];

/** `getProjection(projectId)`. */
export interface GetProjectionRequest {
  readonly projectId: string;
}

/** `switchRevision(projectId, revision, expectedHead)` — CAS-guarded head rollback/advance. */
export interface SwitchRevisionRequest {
  readonly projectId: string;
  readonly revision: string;
  readonly expectedHead: string;
}

/**
 * `adjustParameter(shotId, capabilityParam, value)` — creates a NEW CAS-guarded
 * revision validated against the capability's parameter domain, then previews it.
 */
export interface AdjustParameterRequest {
  readonly projectId: string;
  readonly shotId: string;
  /** Optional explicit capability family id (`camera.move`, `content.chart`, `vcg.*`). */
  readonly capabilityId?: string;
  readonly capabilityParam: string;
  readonly value: unknown;
  /** The CAS head the View last observed; a stale value fails closed. */
  readonly expectedHead: string;
}

/** `listStylePacks(projectId?)` — read-only catalog query. */
export interface ListStylePacksRequest {
  readonly projectId?: string;
}

/** `applyStylePack(projectId, shotId, packId, expectedHead)` — applies starter preset in a new revision. */
export interface ApplyStylePackRequest {
  readonly projectId: string;
  readonly shotId: string;
  readonly packId: string;
  readonly expectedHead: string;
  readonly template?: "intro" | "outro";
  readonly headline?: string;
  readonly subhead?: string;
  readonly accent?: string;
  readonly brandKitId?: string;
  readonly brandName?: string;
  readonly logoAssetHash?: string;
  readonly fontAssetHash?: string;
  readonly palette?: Partial<WorkbenchStylePackProjection["palette"]>;
}

/** `previewShot(projectId, shotId)` — triggers an S-layer FP16 preview without mutating P. */
export interface PreviewShotRequest {
  readonly projectId: string;
  readonly shotId: string;
}

/** `validateShot(projectId, shotId)` — runs Verifier checks on `shot:<shotId>`. */
export interface ValidateShotRequest {
  readonly projectId: string;
  readonly shotId: string;
}

/** The result of `switchRevision`. */
export interface SwitchRevisionResult {
  readonly projectId: string;
  readonly headRevisionId: string;
}

/** The result of `adjustParameter`. */
export interface AdjustParameterResult {
  readonly projectId: string;
  readonly shotId: string;
  /** The NEW revision the adjustment created (never the same as `expectedHead`). */
  readonly headRevisionId: string;
  readonly capabilityParam: string;
  /** The first preview frame's content hash after the adjustment, or null when preview was unavailable. */
  readonly previewFrameHash: string | null;
  /** Why the preview produced no hash (a stable preview reason code), when it did not. */
  readonly previewError?: string;
}

/** The result of `listStylePacks`. */
export interface ListStylePacksResult {
  readonly stylePacks: readonly WorkbenchStylePackProjection[];
}

/** The result of `applyStylePack`. */
export interface ApplyStylePackResult {
  readonly brandKit?: { readonly id: string; readonly name: string };
  readonly projectId: string;
  readonly shotId: string;
  readonly packId: string;
  readonly headRevisionId: string;
  readonly appliedCapabilities: readonly string[];
  readonly previewFrameHash: string | null;
  readonly previewError?: string;
}

/** The result of `previewShot`. */
export interface PreviewShotResult {
  readonly projectId: string;
  readonly shotId: string;
  readonly revisionId: string;
  readonly previewFrameHash: string | null;
  readonly frameCount: number;
  readonly previewError?: string;
}

/** The result of `validateShot`. */
export interface ValidateShotResult {
  readonly projectId: string;
  readonly shotId: string;
  readonly ok: boolean;
  readonly summary: string;
}

/** `sceneGet(projectId, shotId?, compositionId?, frame?)` — read live Scene + RenderTree + journal. */
export interface SceneGetRequest {
  readonly projectId: string;
  readonly shotId?: string;
  readonly compositionId?: string;
  readonly frame?: number;
}

/** `sceneEdit(...)` — apply typed `Op[]` (or initialize a starter Scene) atomically under CAS. */
export interface SceneEditRequest {
  readonly projectId: string;
  readonly shotId: string;
  readonly compositionId?: string;
  readonly expectedRevision: string;
  readonly opId: string;
  readonly groupId?: string;
  readonly ops: readonly unknown[];
  readonly initStarter?: boolean;
}

/** `sceneUndo(...)` — guarded field-level human undo (`ST-06`). */
export interface SceneUndoRequest {
  readonly projectId: string;
  readonly shotId: string;
  readonly expectedRevision?: string;
  readonly opId: string;
  readonly targetOpId?: string;
}

/** `sceneRedo(...)` — guarded field-level human redo (`ST-06`). */
export interface SceneRedoRequest {
  readonly projectId: string;
  readonly shotId: string;
  readonly expectedRevision?: string;
  readonly opId: string;
}

/** `sceneFrame(projectId, shotId, frame)` — authoritative Remotion preview check (`AI-18` hash + RenderTree). */
export interface SceneFrameRequest {
  readonly projectId: string;
  readonly shotId: string;
  readonly frame: number;
}

/** Shot summary entry inside `SceneGetResult`. */
export interface SceneStudioShotSummary {
  readonly id: string;
  readonly label: string;
  readonly durationFrames: number;
  readonly hasMotionScene: boolean;
}

/** Journal entry summary inside `SceneGetResult`. */
export interface SceneStudioJournalProjection {
  readonly id: number;
  readonly opId: string;
  readonly actor: "human" | "ai";
  readonly groupId: string;
  readonly baseRevisionId: string;
  readonly resultRevisionId: string;
  readonly overridden: readonly string[];
  readonly undoesOpId: string | null;
  readonly createdAt: string;
}

/** Result of `ui/scene-get`. */
export interface SceneGetResult {
  readonly mediaAssets?: Readonly<Record<string, string>>;
  readonly ok: true;
  readonly projectId: string;
  readonly headRevisionId: string;
  readonly composition: {
    readonly width: number;
    readonly height: number;
    readonly fps: number;
    readonly durationInFrames: number;
  };
  readonly shots: readonly SceneStudioShotSummary[];
  readonly shotId: string | null;
  readonly shotDurationFrames: number;
  readonly sceneRef: string | null;
  readonly scene: unknown | null;
  readonly frame: number;
  readonly renderTree: unknown | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly journal: readonly SceneStudioJournalProjection[];
}

/** Structured conflict reported by `ui/scene-edit`, `ui/scene-undo`, or `ui/scene-redo`. */
export interface SceneStudioConflictProjection {
  readonly code: string;
  readonly address: string;
  readonly message: string;
}

/** Result of `ui/scene-edit`, `ui/scene-undo`, or `ui/scene-redo` (structured conflicts never throw). */
export interface SceneMutationResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly replayed?: boolean;
  readonly projectId: string;
  readonly shotId: string;
  readonly headRevisionId: string;
  readonly sceneRef: string | null;
  readonly scene: unknown | null;
  readonly changedIds: readonly string[];
  readonly appliedCount: number;
  readonly clamped?: boolean;
  readonly conflicts: readonly SceneStudioConflictProjection[];
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly journal: readonly SceneStudioJournalProjection[];
}

/** Result of `ui/scene-frame` (`AI-18`: content hash + authoritative `RenderTree`, never raw frame bytes). */
export interface SceneFrameResult {
  readonly ok: boolean;
  readonly projectId: string;
  readonly shotId: string;
  readonly revisionId: string;
  readonly frame: number;
  readonly frameCount: number;
  readonly frameContentHash: string | null;
  readonly renderTree: unknown | null;
  readonly previewError?: string;
}

/** Stable error codes for the Workbench operations. */
export type WorkbenchOperationErrorCode =
  | "invalid-request"
  | "view-supplied-truth"
  | "stale-revision"
  | "out-of-domain-parameter"
  | "capability-not-found"
  | "style-pack-not-found"
  | "operation-failed";

/** A structured Workbench operation failure. */
export class WorkbenchOperationError extends Error {
  readonly code: WorkbenchOperationErrorCode;

  constructor(code: WorkbenchOperationErrorCode, message: string) {
    super(message);
    this.name = "WorkbenchOperationError";
    this.code = code;
  }
}

/** The exact input keys each operation accepts; anything else is view-supplied truth (`AI-02`). */
export const OPERATION_INPUT_KEYS: Readonly<Record<string, readonly string[]>> = {
  [WORKBENCH_OPERATION_METHODS.getProjection]: ["projectId"],
  [WORKBENCH_OPERATION_METHODS.switchRevision]: ["projectId", "revision", "expectedHead"],
  [WORKBENCH_OPERATION_METHODS.adjustParameter]: [
    "projectId",
    "shotId",
    "capabilityId",
    "capabilityParam",
    "value",
    "expectedHead",
  ],
  [DIRECTOR_OPERATION_METHODS.listStylePacks]: ["projectId"],
  [DIRECTOR_OPERATION_METHODS.importBrandAsset]: ["projectId", "role", "name", "license", "bytes"],
  [DIRECTOR_OPERATION_METHODS.importClipAsset]: ["projectId", "role", "name", "license", "bytes"],
  [DIRECTOR_OPERATION_METHODS.applyStylePack]: [
    "projectId",
    "shotId",
    "packId",
    "expectedHead",
    "template",
    "headline",
    "subhead",
    "accent",
    "brandKitId",
    "brandName",
    "logoAssetHash",
    "fontAssetHash",
    "palette",
  ],
  [DIRECTOR_OPERATION_METHODS.previewShot]: ["projectId", "shotId"],
  [DIRECTOR_OPERATION_METHODS.validateShot]: ["projectId", "shotId"],
  [SCENE_STUDIO_OPERATION_METHODS.sceneGet]: ["projectId", "shotId", "compositionId", "frame"],
  [SCENE_STUDIO_OPERATION_METHODS.sceneEdit]: [
    "projectId",
    "shotId",
    "compositionId",
    "expectedRevision",
    "opId",
    "groupId",
    "ops",
    "initStarter",
  ],
  [SCENE_STUDIO_OPERATION_METHODS.sceneUndo]: [
    "projectId",
    "shotId",
    "expectedRevision",
    "opId",
    "targetOpId",
  ],
  [SCENE_STUDIO_OPERATION_METHODS.sceneRedo]: ["projectId", "shotId", "expectedRevision", "opId"],
  [SCENE_STUDIO_OPERATION_METHODS.sceneFrame]: ["projectId", "shotId", "frame"],
  [ASSET_LIBRARY_OPERATION_METHODS.listLibrary]: ["projectId", "kind", "query"],
  [ASSET_LIBRARY_OPERATION_METHODS.installLibraryItem]: [
    "projectId",
    "manifest",
    "payload",
    "svgMarkup",
    "sanitizeOptions",
  ],
  [ASSET_LIBRARY_OPERATION_METHODS.applyLibraryItem]: [
    "projectId",
    "shotId",
    "pin",
    "expectedHead",
    "parameters",
    "mode",
    "targetGroupId",
    "template",
    "applicationToken",
  ],
  [ASSET_LIBRARY_OPERATION_METHODS.saveLibraryRecipe]: [
    "projectId",
    "shotId",
    "runId",
    "id",
    "title",
    "description",
    "scope",
    "tags",
  ],
  [ASSET_LIBRARY_OPERATION_METHODS.generateMedia]: [
    "projectId",
    "kind",
    "prompt",
    "model",
    "aspect",
    "size",
    "resolution",
    "durationSec",
    "bpm",
    "length",
    "maxCredits",
    "dryRun",
    "license",
    "attribution",
  ],
  [ASSET_LIBRARY_OPERATION_METHODS.syncRemoteLibrary]: [
    "projectId",
    "indexUrl",
    "category",
    "limit",
  ],
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new WorkbenchOperationError("invalid-request", `${key} must be a non-empty string`);
  }
  return value;
}

/**
 * Reject a request that carries a Core-authoritative field (`AI-02`).
 */
export function assertNoViewSuppliedTruth(
  method: string,
  params: unknown,
): asserts params is Record<string, unknown> {
  if (!isRecord(params)) {
    throw new WorkbenchOperationError("invalid-request", "operation params must be an object");
  }
  const allowed = new Set<string>(OPERATION_INPUT_KEYS[method] ?? []);
  const leaked = Object.keys(params).filter((key) => !allowed.has(key));
  if (leaked.length > 0) {
    throw new WorkbenchOperationError(
      "view-supplied-truth",
      `the View supplied field(s) it does not own: ${leaked.join(", ")} (AI-02)`,
    );
  }
}

/** Parse+validate a `getProjection` request. */
export function parseGetProjectionRequest(params: unknown): GetProjectionRequest {
  assertNoViewSuppliedTruth(WORKBENCH_OPERATION_METHODS.getProjection, params);
  return { projectId: requireString(params, "projectId") };
}

/** Parse+validate a `switchRevision` request. */
export function parseSwitchRevisionRequest(params: unknown): SwitchRevisionRequest {
  assertNoViewSuppliedTruth(WORKBENCH_OPERATION_METHODS.switchRevision, params);
  return {
    projectId: requireString(params, "projectId"),
    revision: requireString(params, "revision"),
    expectedHead: requireString(params, "expectedHead"),
  };
}

/** Parse+validate an `adjustParameter` request. */
export function parseAdjustParameterRequest(params: unknown): AdjustParameterRequest {
  assertNoViewSuppliedTruth(WORKBENCH_OPERATION_METHODS.adjustParameter, params);
  if (!("value" in params)) {
    throw new WorkbenchOperationError("invalid-request", "adjustParameter requires a value");
  }
  const capabilityIdRaw = params["capabilityId"];
  if (
    capabilityIdRaw !== undefined &&
    (typeof capabilityIdRaw !== "string" || capabilityIdRaw.trim().length === 0)
  ) {
    throw new WorkbenchOperationError(
      "invalid-request",
      "capabilityId must be a non-empty string when provided",
    );
  }
  return {
    projectId: requireString(params, "projectId"),
    shotId: requireString(params, "shotId"),
    ...(typeof capabilityIdRaw === "string" ? { capabilityId: capabilityIdRaw } : {}),
    capabilityParam: requireString(params, "capabilityParam"),
    value: params["value"],
    expectedHead: requireString(params, "expectedHead"),
  };
}

/** Parse+validate a `listStylePacks` request. */
export function parseListStylePacksRequest(params: unknown): ListStylePacksRequest {
  const normalized = params === undefined ? {} : params;
  assertNoViewSuppliedTruth(DIRECTOR_OPERATION_METHODS.listStylePacks, normalized);
  const projectIdRaw = normalized["projectId"];
  if (
    projectIdRaw !== undefined &&
    (typeof projectIdRaw !== "string" || projectIdRaw.trim().length === 0)
  ) {
    throw new WorkbenchOperationError(
      "invalid-request",
      "projectId must be a non-empty string when provided",
    );
  }
  return typeof projectIdRaw === "string" ? { projectId: projectIdRaw } : {};
}

/** Parse+validate an `applyStylePack` request. */
export function parseApplyStylePackRequest(params: unknown): ApplyStylePackRequest {
  assertNoViewSuppliedTruth(DIRECTOR_OPERATION_METHODS.applyStylePack, params);
  const template = params["template"];
  if (template !== undefined && template !== "intro" && template !== "outro") {
    throw new WorkbenchOperationError("invalid-request", "template must be intro or outro");
  }
  const headline = params["headline"];
  const subhead = params["subhead"];
  const accent = params["accent"];
  if (
    headline !== undefined &&
    (typeof headline !== "string" || !headline.trim() || headline.length > 500)
  ) {
    throw new WorkbenchOperationError("invalid-request", "headline must contain 1–500 characters");
  }
  if (subhead !== undefined && (typeof subhead !== "string" || subhead.length > 1000)) {
    throw new WorkbenchOperationError(
      "invalid-request",
      "subhead must contain at most 1000 characters",
    );
  }
  if (accent !== undefined && (typeof accent !== "string" || !/^#[0-9a-f]{6}$/i.test(accent))) {
    throw new WorkbenchOperationError("invalid-request", "accent must be a six-digit hex color");
  }
  const brandName = params["brandName"];
  if (
    brandName !== undefined &&
    (typeof brandName !== "string" || !brandName.trim() || brandName.trim().length > 80)
  ) {
    throw new WorkbenchOperationError("invalid-request", "brandName must contain 1–80 characters");
  }
  const palette = params["palette"];
  if (
    palette !== undefined &&
    (!isRecord(palette) ||
      Object.entries(palette).some(
        ([key, value]) =>
          !["background", "surface", "primary", "secondary", "accent", "text"].includes(key) ||
          typeof value !== "string" ||
          !/^#[0-9a-f]{6}$/i.test(value),
      ))
  ) {
    throw new WorkbenchOperationError(
      "invalid-request",
      "palette must contain named six-digit hex colors",
    );
  }
  const logoAssetHash = params["logoAssetHash"];
  const fontAssetHash = params["fontAssetHash"];
  for (const ref of [logoAssetHash, fontAssetHash]) {
    if (ref !== undefined && (typeof ref !== "string" || !/^sha256:[0-9a-f]{64}$/.test(ref))) {
      throw new WorkbenchOperationError(
        "invalid-request",
        "brand assets must be project CAS references",
      );
    }
  }
  if (
    brandName === undefined &&
    (logoAssetHash !== undefined || fontAssetHash !== undefined || palette !== undefined)
  ) {
    throw new WorkbenchOperationError("invalid-request", "a new brand kit needs a name");
  }
  if (brandName !== undefined && params["brandKitId"] !== undefined) {
    throw new WorkbenchOperationError(
      "invalid-request",
      "select one saved brand kit or supply a new definition",
    );
  }
  return {
    projectId: requireString(params, "projectId"),
    shotId: requireString(params, "shotId"),
    packId: requireString(params, "packId"),
    expectedHead: requireString(params, "expectedHead"),
    ...(template === undefined ? {} : { template }),
    ...(headline === undefined ? {} : { headline }),
    ...(subhead === undefined ? {} : { subhead }),
    ...(accent === undefined ? {} : { accent }),
    ...(params["brandKitId"] === undefined
      ? {}
      : { brandKitId: requireString(params, "brandKitId") }),
    ...(typeof brandName === "string" ? { brandName: brandName.trim() } : {}),
    ...(typeof logoAssetHash === "string" ? { logoAssetHash } : {}),
    ...(typeof fontAssetHash === "string" ? { fontAssetHash } : {}),
    ...(palette === undefined
      ? {}
      : { palette: palette as Partial<WorkbenchStylePackProjection["palette"]> }),
  };
}

/** Parse+validate a `previewShot` request. */
export function parsePreviewShotRequest(params: unknown): PreviewShotRequest {
  assertNoViewSuppliedTruth(DIRECTOR_OPERATION_METHODS.previewShot, params);
  return {
    projectId: requireString(params, "projectId"),
    shotId: requireString(params, "shotId"),
  };
}

/** Parse+validate a `validateShot` request. */
export function parseValidateShotRequest(params: unknown): ValidateShotRequest {
  assertNoViewSuppliedTruth(DIRECTOR_OPERATION_METHODS.validateShot, params);
  return {
    projectId: requireString(params, "projectId"),
    shotId: requireString(params, "shotId"),
  };
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new WorkbenchOperationError(
      "invalid-request",
      `${key} must be a non-empty string when provided`,
    );
  }
  return value;
}

/** Parse+validate a `sceneGet` request (`ST-08b`). */
export function parseSceneGetRequest(params: unknown): SceneGetRequest {
  assertNoViewSuppliedTruth(SCENE_STUDIO_OPERATION_METHODS.sceneGet, params);
  const shotId = optionalString(params, "shotId");
  const compositionId = optionalString(params, "compositionId");
  const frameRaw = params["frame"];
  if (frameRaw !== undefined && (typeof frameRaw !== "number" || !Number.isFinite(frameRaw))) {
    throw new WorkbenchOperationError("invalid-request", "frame must be a finite number");
  }
  return {
    projectId: requireString(params, "projectId"),
    ...(shotId !== undefined ? { shotId } : {}),
    ...(compositionId !== undefined ? { compositionId } : {}),
    ...(typeof frameRaw === "number" ? { frame: Math.max(0, Math.floor(frameRaw)) } : {}),
  };
}

/** Parse+validate a `sceneEdit` request (`ST-08b`). */
export function parseSceneEditRequest(params: unknown): SceneEditRequest {
  assertNoViewSuppliedTruth(SCENE_STUDIO_OPERATION_METHODS.sceneEdit, params);
  const ops = params["ops"];
  if (!Array.isArray(ops)) {
    throw new WorkbenchOperationError("invalid-request", "ops must be an array");
  }
  if (ops.length > 500) {
    throw new WorkbenchOperationError("invalid-request", "ops batch exceeds 500 operations");
  }
  const compositionId = optionalString(params, "compositionId");
  const groupId = optionalString(params, "groupId");
  const initStarterRaw = params["initStarter"];
  if (initStarterRaw !== undefined && typeof initStarterRaw !== "boolean") {
    throw new WorkbenchOperationError("invalid-request", "initStarter must be a boolean");
  }
  return {
    projectId: requireString(params, "projectId"),
    shotId: requireString(params, "shotId"),
    ...(compositionId !== undefined ? { compositionId } : {}),
    expectedRevision: requireString(params, "expectedRevision"),
    opId: requireString(params, "opId"),
    ...(groupId !== undefined ? { groupId } : {}),
    ops,
    ...(typeof initStarterRaw === "boolean" ? { initStarter: initStarterRaw } : {}),
  };
}

/** Parse+validate a `sceneUndo` request (`ST-08b`). */
export function parseSceneUndoRequest(params: unknown): SceneUndoRequest {
  assertNoViewSuppliedTruth(SCENE_STUDIO_OPERATION_METHODS.sceneUndo, params);
  const expectedRevision = optionalString(params, "expectedRevision");
  const targetOpId = optionalString(params, "targetOpId");
  return {
    projectId: requireString(params, "projectId"),
    shotId: requireString(params, "shotId"),
    ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    opId: requireString(params, "opId"),
    ...(targetOpId !== undefined ? { targetOpId } : {}),
  };
}

/** Parse+validate a `sceneRedo` request (`ST-08b`). */
export function parseSceneRedoRequest(params: unknown): SceneRedoRequest {
  assertNoViewSuppliedTruth(SCENE_STUDIO_OPERATION_METHODS.sceneRedo, params);
  const expectedRevision = optionalString(params, "expectedRevision");
  return {
    projectId: requireString(params, "projectId"),
    shotId: requireString(params, "shotId"),
    ...(expectedRevision !== undefined ? { expectedRevision } : {}),
    opId: requireString(params, "opId"),
  };
}

/** Parse+validate a `sceneFrame` request (`ST-08b`). */
export function parseSceneFrameRequest(params: unknown): SceneFrameRequest {
  assertNoViewSuppliedTruth(SCENE_STUDIO_OPERATION_METHODS.sceneFrame, params);
  const frameRaw = params["frame"];
  if (typeof frameRaw !== "number" || !Number.isFinite(frameRaw) || frameRaw < 0) {
    throw new WorkbenchOperationError("invalid-request", "frame must be a non-negative number");
  }
  return {
    projectId: requireString(params, "projectId"),
    shotId: requireString(params, "shotId"),
    frame: Math.floor(frameRaw),
  };
}

/** `listLibrary` request (`ui/list-library`). */
export interface ListLibraryRequest {
  readonly projectId: string;
  readonly kind?: string;
  readonly query?: string;
}

/** `installLibraryItem` request (`ui/install-library-item`). */
export interface InstallLibraryItemRequest {
  readonly projectId: string;
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly payload?: Readonly<Record<string, unknown>>;
  /** Optional raw SVG markup (e.g. from MCP App file upload) sanitized server-side into `vcg.vector.scene`. */
  readonly svgMarkup?: string;
  readonly sanitizeOptions?: Readonly<Record<string, unknown>>;
}

/** `applyLibraryItem` request (`ui/apply-library-item`). */
export interface ApplyLibraryItemRequest {
  readonly projectId: string;
  readonly shotId: string;
  readonly pin: string;
  readonly expectedHead: string;
  /** S4: typed parameter overrides validated against the package's slots. */
  readonly parameters?: Readonly<Record<string, unknown>>;
  /** S4: append (default) | replace-group | replace-shot. */
  readonly mode?: "append" | "replace-group" | "replace-shot";
  /** S4: the group replaced by `replace-group`. */
  readonly targetGroupId?: string;
  /** S4: style-pack bookend selection. */
  readonly template?: "starter" | "intro" | "outro";
  /** S4: host-supplied idempotency token for a retried logical apply. */
  readonly applicationToken?: string;
}

/** `saveLibraryRecipe` request (`ui/save-library-recipe`). */
export interface SaveLibraryRecipeRequest {
  readonly projectId: string;
  readonly shotId: string;
  readonly runId?: string;
  readonly id?: string;
  readonly title: string;
  readonly description?: string;
  readonly scope?: "project" | "workspace";
  readonly tags?: readonly string[];
}

export function parseListLibraryRequest(params: unknown): ListLibraryRequest {
  assertNoViewSuppliedTruth(ASSET_LIBRARY_OPERATION_METHODS.listLibrary, params);
  const kind = optionalString(params, "kind");
  const query = optionalString(params, "query");
  return {
    projectId: requireString(params, "projectId"),
    ...(kind !== undefined ? { kind } : {}),
    ...(query !== undefined ? { query } : {}),
  };
}

export function parseInstallLibraryItemRequest(params: unknown): InstallLibraryItemRequest {
  assertNoViewSuppliedTruth(ASSET_LIBRARY_OPERATION_METHODS.installLibraryItem, params);
  if (!isRecord(params["manifest"])) {
    throw new WorkbenchOperationError("invalid-request", "manifest must be an object");
  }
  const hasPayload = isRecord(params["payload"]);
  const svgMarkup = optionalString(params, "svgMarkup");
  if (!hasPayload && svgMarkup === undefined) {
    throw new WorkbenchOperationError(
      "invalid-request",
      "either payload (object) or svgMarkup (non-empty string) is required",
    );
  }
  const sanitizeOptions = isRecord(params["sanitizeOptions"])
    ? params["sanitizeOptions"]
    : undefined;
  return {
    projectId: requireString(params, "projectId"),
    manifest: params["manifest"],
    ...(hasPayload ? { payload: params["payload"] as Readonly<Record<string, unknown>> } : {}),
    ...(svgMarkup !== undefined ? { svgMarkup } : {}),
    ...(sanitizeOptions !== undefined ? { sanitizeOptions } : {}),
  };
}

export function parseApplyLibraryItemRequest(params: unknown): ApplyLibraryItemRequest {
  assertNoViewSuppliedTruth(ASSET_LIBRARY_OPERATION_METHODS.applyLibraryItem, params);
  const parameters = isRecord(params["parameters"]) ? params["parameters"] : undefined;
  const modeRaw = optionalString(params, "mode");
  if (
    modeRaw !== undefined &&
    modeRaw !== "append" &&
    modeRaw !== "replace-group" &&
    modeRaw !== "replace-shot"
  ) {
    throw new WorkbenchOperationError(
      "invalid-request",
      'mode must be "append", "replace-group" or "replace-shot"',
    );
  }
  const templateRaw = optionalString(params, "template");
  if (
    templateRaw !== undefined &&
    templateRaw !== "starter" &&
    templateRaw !== "intro" &&
    templateRaw !== "outro"
  ) {
    throw new WorkbenchOperationError(
      "invalid-request",
      'template must be "starter", "intro" or "outro"',
    );
  }
  const targetGroupId = optionalString(params, "targetGroupId");
  const applicationToken = optionalString(params, "applicationToken");
  return {
    projectId: requireString(params, "projectId"),
    shotId: requireString(params, "shotId"),
    pin: requireString(params, "pin"),
    expectedHead: requireString(params, "expectedHead"),
    ...(parameters !== undefined ? { parameters } : {}),
    ...(modeRaw !== undefined ? { mode: modeRaw } : {}),
    ...(targetGroupId !== undefined ? { targetGroupId } : {}),
    ...(templateRaw !== undefined ? { template: templateRaw } : {}),
    ...(applicationToken !== undefined ? { applicationToken } : {}),
  };
}

export function parseSaveLibraryRecipeRequest(params: unknown): SaveLibraryRecipeRequest {
  assertNoViewSuppliedTruth(ASSET_LIBRARY_OPERATION_METHODS.saveLibraryRecipe, params);
  const runId = optionalString(params, "runId");
  const id = optionalString(params, "id");
  const description = optionalString(params, "description");
  const scopeRaw = optionalString(params, "scope");
  if (scopeRaw !== undefined && scopeRaw !== "project" && scopeRaw !== "workspace") {
    throw new WorkbenchOperationError("invalid-request", 'scope must be "project" or "workspace"');
  }
  const tagsRaw = params["tags"];
  let tags: string[] | undefined;
  if (tagsRaw !== undefined) {
    if (!Array.isArray(tagsRaw) || !tagsRaw.every((t) => typeof t === "string")) {
      throw new WorkbenchOperationError("invalid-request", "tags must be an array of strings");
    }
    tags = [...tagsRaw];
  }
  return {
    projectId: requireString(params, "projectId"),
    shotId: requireString(params, "shotId"),
    title: requireString(params, "title"),
    ...(runId !== undefined ? { runId } : {}),
    ...(id !== undefined ? { id } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(scopeRaw !== undefined ? { scope: scopeRaw } : {}),
    ...(tags !== undefined ? { tags } : {}),
  };
}

/** `generateMedia` request (`ui/generate-media` — StudioWright Google Flow / Flow Music). */
export interface GenerateMediaRequest {
  readonly projectId: string;
  readonly kind: "image" | "video" | "audio";
  readonly prompt: string;
  readonly model?: string;
  readonly aspect?: "16:9" | "4:3" | "1:1" | "3:4" | "9:16";
  readonly size?: string;
  readonly resolution?: "360p" | "720p";
  readonly durationSec?: number;
  readonly bpm?: number;
  readonly length?: string;
  readonly maxCredits?: number;
  readonly dryRun?: boolean;
  readonly license?: string;
  readonly attribution?: string;
}

export function parseGenerateMediaRequest(params: unknown): GenerateMediaRequest {
  assertNoViewSuppliedTruth(ASSET_LIBRARY_OPERATION_METHODS.generateMedia, params);
  const kindRaw = requireString(params, "kind");
  if (kindRaw !== "image" && kindRaw !== "video" && kindRaw !== "audio") {
    throw new WorkbenchOperationError(
      "invalid-request",
      'kind must be "image", "video", or "audio"',
    );
  }
  const prompt = requireString(params, "prompt");
  if (prompt.length > 4000) {
    throw new WorkbenchOperationError("invalid-request", "prompt must be at most 4000 characters");
  }
  const model = optionalString(params, "model");
  const aspectRaw = optionalString(params, "aspect");
  if (aspectRaw !== undefined && !["16:9", "4:3", "1:1", "3:4", "9:16"].includes(aspectRaw)) {
    throw new WorkbenchOperationError(
      "invalid-request",
      'aspect must be one of "16:9", "4:3", "1:1", "3:4", "9:16"',
    );
  }
  const size = optionalString(params, "size");
  const resolutionRaw = optionalString(params, "resolution");
  if (resolutionRaw !== undefined && resolutionRaw !== "360p" && resolutionRaw !== "720p") {
    throw new WorkbenchOperationError("invalid-request", 'resolution must be "360p" or "720p"');
  }
  const durationSecRaw = params["durationSec"];
  if (
    durationSecRaw !== undefined &&
    (typeof durationSecRaw !== "number" || !Number.isFinite(durationSecRaw) || durationSecRaw <= 0)
  ) {
    throw new WorkbenchOperationError("invalid-request", "durationSec must be a positive number");
  }
  const bpmRaw = params["bpm"];
  if (
    bpmRaw !== undefined &&
    (typeof bpmRaw !== "number" || !Number.isFinite(bpmRaw) || bpmRaw <= 0)
  ) {
    throw new WorkbenchOperationError("invalid-request", "bpm must be a positive number");
  }
  const length = optionalString(params, "length");
  const maxCreditsRaw = params["maxCredits"];
  if (
    maxCreditsRaw !== undefined &&
    (typeof maxCreditsRaw !== "number" || !Number.isFinite(maxCreditsRaw) || maxCreditsRaw < 0)
  ) {
    throw new WorkbenchOperationError(
      "invalid-request",
      "maxCredits must be a non-negative number",
    );
  }
  const dryRunRaw = params["dryRun"];
  if (dryRunRaw !== undefined && typeof dryRunRaw !== "boolean") {
    throw new WorkbenchOperationError("invalid-request", "dryRun must be a boolean");
  }
  const license = optionalString(params, "license");
  const attribution = optionalString(params, "attribution");
  return {
    projectId: requireString(params, "projectId"),
    kind: kindRaw,
    prompt,
    ...(model !== undefined ? { model } : {}),
    ...(aspectRaw !== undefined
      ? { aspect: aspectRaw as "16:9" | "4:3" | "1:1" | "3:4" | "9:16" }
      : {}),
    ...(size !== undefined ? { size } : {}),
    ...(resolutionRaw !== undefined ? { resolution: resolutionRaw } : {}),
    ...(typeof durationSecRaw === "number" ? { durationSec: durationSecRaw } : {}),
    ...(typeof bpmRaw === "number" ? { bpm: bpmRaw } : {}),
    ...(length !== undefined ? { length } : {}),
    ...(typeof maxCreditsRaw === "number" ? { maxCredits: maxCreditsRaw } : {}),
    ...(typeof dryRunRaw === "boolean" ? { dryRun: dryRunRaw } : {}),
    ...(license !== undefined ? { license } : {}),
    ...(attribution !== undefined ? { attribution } : {}),
  };
}

/** `syncRemoteLibrary` request (`ui/sync-remote-library`). */
export interface SyncRemoteLibraryRequest {
  readonly projectId: string;
  readonly indexUrl?: string;
  readonly category?: string;
  readonly limit?: number;
}

export function parseSyncRemoteLibraryRequest(params: unknown): SyncRemoteLibraryRequest {
  assertNoViewSuppliedTruth(ASSET_LIBRARY_OPERATION_METHODS.syncRemoteLibrary, params);
  const indexUrl = optionalString(params, "indexUrl");
  if (indexUrl !== undefined && !/^https:\/\/[^\s]+$/i.test(indexUrl)) {
    throw new WorkbenchOperationError("invalid-request", "indexUrl must be an HTTPS URL");
  }
  const category = optionalString(params, "category");
  const limitRaw = params["limit"];
  if (
    limitRaw !== undefined &&
    (typeof limitRaw !== "number" || !Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 500)
  ) {
    throw new WorkbenchOperationError(
      "invalid-request",
      "limit must be an integer between 1 and 500",
    );
  }
  return {
    projectId: requireString(params, "projectId"),
    ...(indexUrl !== undefined ? { indexUrl } : {}),
    ...(category !== undefined ? { category } : {}),
    ...(typeof limitRaw === "number" ? { limit: limitRaw } : {}),
  };
}
