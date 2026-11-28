// FP18-mcp-app-workbench-ui + ACR-MCP-APP-A4 — the production assembly contracts.
import type { CheckRegistry } from "@motion/verifier";
import type {
  AgentFacade,
  AnyLibraryPublicationEnvelope,
  LibraryHostCompatibility,
  LocalAssetLibrary,
  PreviewOutcome,
  ProjectCommandApi,
  StylePackManifest,
} from "@motion/core";
import type { WorkbenchPreviewProjection, WorkbenchProjection } from "@motion/mcp-app";
import type { ProductionStore, ProjectStoreConnection } from "@motion/project-store";
import type { StudioWrightCommandRunner } from "../../generation/studiowright.js";

/**
 * The read seam that projects Core truth for the View. Pure read: never writes,
 * never caches on the View side, and returns a fresh snapshot each call (`AI-02`).
 */
export interface WorkbenchProjectionSource {
  read(projectId: string): Promise<WorkbenchProjection>;
}

/** The app-only operation router reached over the one JSON-RPC channel. */
export interface WorkbenchDispatcher {
  handles(method: string): boolean;
  handle(method: string, params: unknown): Promise<unknown>;
}

/** The Core seams the projection source reads from (all read-only). */
export interface CoreWorkbenchSourceDeps {
  readonly connection: ProjectStoreConnection;
  readonly commandApi: ProjectCommandApi;
  readonly registry: CheckRegistry;
  readonly projectId: string;
  readonly toolCount: () => number;
  readonly adapterCount: () => number;
  readonly previewAvailable: () => boolean;
  readonly latestPreview?: () => WorkbenchPreviewProjection | undefined;
  /** Optional Style Pack catalog override (defaults to `listBuiltinStylePacks()`). */
  readonly stylePackCatalog?: readonly StylePackManifest[];
  /** Optional session-level read of which Style Pack was applied to a shot (`shotId -> packId`). */
  readonly shotStylePacks?: () => ReadonlyMap<string, string>;
}

/** The Core seams the operation dispatcher writes through (the sanctioned Core paths). */
export interface WorkbenchOperationsDeps {
  readonly connection: ProjectStoreConnection;
  readonly commandApi: ProjectCommandApi;
  readonly facade: AgentFacade;
  readonly source: WorkbenchProjectionSource;
  readonly projectId: string;
  readonly recordPreview?: (preview: WorkbenchPreviewProjection) => void;
  readonly recordPreviewFailure?: (reason: string) => void;
  readonly stylePackCatalog?: readonly StylePackManifest[];
  readonly recordShotStylePack?: (shotId: string, packId: string) => void;
  /** Host CAS root for `motion.scene` Scene Studio operations (`ACR-SCENE-STUDIO-001`). */
  readonly sceneCasRoot?: string;
  /** M3 local immutable versioned Asset Library (`VM-REQ-PRODUCTION-ASSETS-001`). */
  readonly assetLibrary?: LocalAssetLibrary;
  /** M2 persistent production run store (`VM-REQ-PRODUCTION-ASSETS-001`). */
  readonly productionStore?: ProductionStore;
  /** Hook invoked after a library item is installed/promoted so `find_recipe` indexes it. */
  readonly onLibraryItemInstalled?: (envelope: AnyLibraryPublicationEnvelope) => void;
  /** Optional StudioWright command runner override for deterministic tests. */
  readonly studioWrightRunner?: StudioWrightCommandRunner;
  /** Optional fetch override for deterministic remote Asset Library sync tests. */
  readonly remoteFetch?: typeof fetch;
  /**
   * Optional host-compatibility override used by remote sync (S3/RA-10). The
   * default advertises only the adapters/rig families this build really has.
   */
  readonly hostCompatibility?: LibraryHostCompatibility;
  /** Optional CAS reader for remote dependency/proof evidence verification. */
  readonly readCasObject?: (ref: string) => Uint8Array | null;
  /** Optional CAS existence probe for remote dependency closure checks. */
  readonly hasCasObject?: (ref: string) => boolean;
}

export type { PreviewOutcome };
