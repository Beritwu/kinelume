// N10-01-e2e-vertical-slice-wiring — composition-root contracts.
//
// Authority:
//   - docs/construction/N10-integration-closure/N10-01-e2e-vertical-slice-wiring.md
//     §6.1/§6.2 (a single process-level composition root that instantiates every
//     N02–N09 module and injects it, so no other `apps/mcp-server` code `new`s a
//     domain object).
//   - docs/construction/ARCHITECTURE.md §9 (package topology: `apps/mcp-*` are
//     adapters/composition, never domain-logic owners) and §2.1 AI-02 (one Core/
//     Project Store instance per process).
//
// Every field of {@link McpServerRuntimeConfig} is an explicit seam. The heavy,
// environment-specific Core seams (adapters / render step / kinocut export /
// artifact probe) are injected by the caller so the SAME composition root serves
// both the production entry (`main.ts`) and the deterministic assembly tests
// (`test/integration/n10-vertical-slice.test.ts`), exactly as N08-06 did.
import type {
  AgentFacade,
  AgentFacadeConfig,
  ArtifactProbePort,
  Composition,
  EffectModule,
  ExportInvoker,
  ExportOutputSpec,
  PreviewRenderPort,
  RendererAdapter,
  RendererRequirement,
  RenderStep,
} from "@motion/core";
import type { CheckRegistry } from "@motion/verifier";
import type { GatewayBinding } from "../security/network-binding.js";
import type { JsonRpcDispatcher, JsonRpcServerInfo } from "../server/jsonrpc.js";
import type { ReviewImageContentPort } from "../server/review-image.js";
import type { WorkbenchAssembly } from "./workbench/assembly.js";

/** Overridable Core seams plus the workspace bootstrap parameters. */
export interface McpServerRuntimeConfig {
  /** Environment snapshot; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Directory holding the SQLite store and derived output; defaults from env. */
  readonly dataDir?: string;
  /** Explicit SQLite path; defaults to `<dataDir>/motion-mcp.sqlite`. */
  readonly dbPath?: string;
  /** Workspace project id; defaults from `MOTION_MCP_PROJECT_ID` then a constant. */
  readonly projectId?: string;
  /** Composition of the auto-created workspace project (default 1280x720@30/90f). */
  readonly projectComposition?: Composition;
  /** Deterministic global seed of the auto-created workspace project. */
  readonly projectSeed?: number;
  /** v1 CORE adapter instances to register with the N05-03 selector. */
  readonly adapters?: readonly RendererAdapter[];
  /** N05-05 render step; when absent `render` fails closed (see KNOWN LIMITATION). */
  readonly renderStep?: RenderStep;
  /**
   * FP07 effect modules registered for the render-effect seam
   * (ACR-FACTORY-FP07-001 §6 items 1–2). When omitted, the zero-argument
   * production root registers the default Remotion effect module; a non-default
   * (harness) assembly registers none. A test may pass `[]` to exercise the
   * fail-closed unsupported-pair refusal.
   */
  readonly effectModules?: readonly EffectModule[];
  /**
   * Default renderer requirement for a shot without a more specific signal.
   *
   * When the zero-argument production root assembles the default Remotion host
   * (FP04), it resolves this to the component backend so `create_shot` matches
   * the single registered adapter; explicit configuration may override it.
   */
  readonly defaultRendererRequirement?: RendererRequirement;
  /**
   * Optional admitted-document binding seam for `createShot`, used only when the
   * caller injects `adapters`/`renderStep` (non-production assembly). It mirrors
   * the facade's `defaultRendererBindingFor` so a deterministic test/harness can
   * bind new Shots to an admitted renderer document instead of the legacy
   * synthetic ref, which ACR-FACTORY-FP03-001 §6.1 refuses to render. The
   * zero-argument production root supplies its own binding and ignores this.
   */
  readonly defaultRendererBindingFor?: AgentFacadeConfig["defaultRendererBindingFor"];
  /** N05-04 export seam; defaults to the real kinocut stdio client. */
  readonly exportInvoker?: ExportInvoker;
  /** Read-only artifact probe (N06-02 input); when absent `validate` fails closed. */
  readonly artifactProbe?: ArtifactProbePort;
  /** N06-01 check registry; defaults to a fresh registry. */
  readonly registry?: CheckRegistry;
  /** Where exports publish; defaults to `<dataDir>/artifacts`. */
  readonly outputDirectory?: string;
  /**
   * FP16: directory every ephemeral preview session writes into and is cleaned from;
   * defaults to `<dataDir>/preview`. Its contents never enter the delivery output
   * directory and are removed after each preview call.
   */
  readonly previewDirectory?: string;
  /**
   * FP16: an explicit in-process preview render port. The zero-argument production root
   * supplies the real Remotion-backed port; a caller may override it (non-proof seam). When
   * neither is present, `render mode="preview"` fails closed with `PREVIEW_RENDER_UNAVAILABLE`
   * rather than falling back to the full export path.
   */
  readonly previewRender?: PreviewRenderPort;
  /** Output spec handed to the export orchestration. */
  readonly exportOutputSpec?: ExportOutputSpec;
  /** Toolchain version recorded on the provenance environment edge. */
  readonly toolchainVersion?: string;
  /** Overridable clock for deterministic tests. */
  readonly now?: () => number;
  /** `initialize` identity; defaults to `@motion/mcp-server`. */
  readonly serverInfo?: JsonRpcServerInfo;
  /**
   * FP15-multimodal-review-image-transport (ACR-FACTORY-C-MM-001): an explicit
   * bounded review-image content port. The zero-argument production root supplies
   * the default evidence-backed deliverer; a caller may override it (test seam).
   * Absent and not defaulted, the result path is the pre-FP15 text behavior.
   */
  readonly reviewImages?: ReviewImageContentPort;
  /**
   * FP07 production capability policy (ACR-FACTORY-FP07-001 §6 item 3): when
   * `true`, the assembly refuses every `sample` capability family in the built-in
   * manifest (the impossible-to-wire self-check samples) and reports them. Off by
   * default so the zero-argument production root is unchanged. The field is a
   * production-assembly fact only and is never model-visible.
   */
  readonly refuseSampleCapabilities?: boolean;
}

/** A machine-readable description of the assembled runtime (for tests/proofs). */
export interface McpServerRuntimeStatus {
  readonly projectId: string;
  readonly binding: GatewayBinding;
  /** Number of tool descriptors on the enforced model-visible surface. */
  readonly toolCount: number;
  readonly adapterCount: number;
  /** FP07: number of effect modules registered for the render-effect seam. */
  readonly effectModuleCount: number;
  /**
   * FP07: the published capability × binding support matrix derived from the
   * registered effect modules (ACR-FACTORY-FP07-001 §6 item 2). An invocation
   * whose pair is absent here is refused fail-closed at `render`.
   */
  readonly supportMatrix: readonly {
    readonly capabilityId: string;
    readonly bindingId: string;
  }[];
  readonly hasRenderStep: boolean;
  readonly hasExportInvoker: boolean;
  readonly hasArtifactProbe: boolean;
  /** FP16: true when an in-process preview render port is wired (preview never uses export). */
  readonly hasPreviewRender: boolean;
  /** FP18: true when the single-iframe Workbench View is assembled into the server. */
  readonly hasWorkbench: boolean;
  /**
   * FP07: capability families the production assembly refused as `sample`
   * (empty unless {@link McpServerRuntimeConfig.refuseSampleCapabilities} is on).
   */
  readonly refusedSampleCapabilities: readonly string[];
  /** True when the N07 Repair API is reachable through `@motion/core` in-process. */
  readonly hasRepairApi: boolean;
  readonly closed: boolean;
}

/**
 * The assembled, single-process MCP runtime.
 *
 * It exposes the one JSON-RPC entry (`dispatcher`) and the one Core facade plus
 * the Project Store handle. `close()` is the graceful-shutdown seam: it stops
 * serving and closes the single SQLite connection. No second Core/store instance
 * and no second entry point exist (AI-02/AI-03).
 */
export interface McpServerRuntime {
  readonly projectId: string;
  readonly binding: GatewayBinding;
  readonly assetLibrary?: import("@motion/core").LocalAssetLibrary;
  readonly productionStore?: import("@motion/project-store").ProductionStore;
  readonly facade: AgentFacade;
  readonly dispatcher: JsonRpcDispatcher;
  /**
   * FP18-mcp-app-workbench-ui: the assembled single-iframe Workbench View bound to the
   * runtime's ONE JSON-RPC entry. It renders a read-only projection of Core status/
   * shots/evidence/findings and drives getProjection/switchRevision/adjustParameter
   * over the same channel; it holds no authoritative state (`AI-02`/`AI-03`).
   */
  readonly workbench: WorkbenchAssembly;
  status(): McpServerRuntimeStatus;
  close(): Promise<void>;
}
