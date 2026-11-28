// N10-01-e2e-vertical-slice-wiring — the single process-level composition root.
//
// Authority:
//   - docs/construction/N10-integration-closure/N10-01-e2e-vertical-slice-wiring.md
//     §6.1/§6.2/§6.3/§6.4 (instantiate Project Store → Capability Runtime →
//     Browser Runtime → Renderer selection/adapters → FFmpeg export → Verifier →
//     Gateway, apply the N09 default-secure switches, provide a minimal process
//     lifecycle).
//   - docs/construction/ARCHITECTURE.md §9 (dependency direction) and §2.1 AI-02
//     (exactly one Core / Project Store per process).
//
// This module is pure composition: it calls only the frozen public constructors
// of each package and injects the results. It computes no Project field, defines
// no new tool and selects no renderer itself — every business decision stays in
// the N0X packages (AI-02/AI-09/AI-04).
//
// Known limitation (recorded in §14, not a new feature): no package exports a
// production `RenderStep` materializer (the N05 adapters return content hashes,
// not on-disk paths, and Canvas is in-process-bytes only), so `render` needs an
// injected render step from the caller. The runtime therefore defaults the
// render step / artifact probe to fail-closed seams and reports them in
// {@link McpServerRuntimeStatus}; N10-02/03/04 inject the real or harness seams.
import { mkdirSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  BUILTIN_STYLE_PACKS,
  CHARACTER_RIG_FAMILY_V1,
  CORE_HOST_ID,
  computeLibraryPayloadDigest,
  createAgentFacade,
  createEffectModuleRegistry,
  createLocalAssetLibrary,
  createMaterializingRenderStep,
  createProjectCommandApi,
  formatLibraryPinKey,
  generateRepairProposal,
  isLibraryEnvelopeV1,
  rollback,
  runBoundedRepairLoop,
  type AgentFacade,
  type AgentFacadeConfig,
  type AnyLibraryPublicationEnvelope,
  type ArtifactProbePort,
  type ArtifactProbeRequest,
  type Composition,
  type EffectModule,
  type ExportInvoker,
  type ExportOutputSpec,
  type LibraryPublicationEnvelope,
  type MeasuredShotCheck,
  type MeasureShotArtifactPort,
  type PreviewRenderPort,
  type RendererAdapter,
  type RendererRequirement,
  type RenderStep,
  type ShotEntity,
} from "@motion/core";
import { validateFrameClockConfig } from "@motion/browser-runtime/frame-clock";
import {
  admitProductionCapabilities,
  loadManifest,
  registerBuiltinPrimitives,
} from "@motion/capability-runtime";
import { registerBuiltinPatterns } from "@motion/capability-runtime/patterns";
import {
  getRecipeByIdAndRevision,
  recipeContentRef,
  registerBuiltinRecipes,
  registerRecipes,
} from "@motion/capability-runtime/recipes";
import {
  createKinocutArtifactProbe,
  createStdioKinocutTransport,
  exportViaKinocut,
} from "@motion/export-ffmpeg";
import {
  createCasByteStore,
  createEvidenceStore,
  createProductionStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getProjectHead,
  openProjectStore,
  readAsset,
  runMigrations,
  traceLineage,
  type EvidenceStore,
  type ProductionStore,
  type ProjectStoreConnection,
} from "@motion/project-store";
import {
  DEFAULT_NATIVE_MAX_FRAMES,
  DEFAULT_NATIVE_TIMEOUT_MS,
  NATIVE_COMPOSITION_KIND,
  NATIVE_COMPOSITION_VERSION,
} from "@motion/renderer-native/contracts";
import {
  DEFAULT_NATIVE_DOCUMENT_TRUSTED_SOURCE,
  createDefaultNativeHostDocument,
  readDefaultNativeHostDocumentSource,
  validateNativeCompositionDocument,
} from "@motion/renderer-native/host-document";
import { createNativeCapabilityEffectModule } from "@motion/renderer-native/host/effect-module";
import { createNativeFrameLocator } from "@motion/renderer-native/frame-locator";
import { createNativeRendererAdapter } from "@motion/renderer-native/native-adapter";
import { createCapabilityPackHost, type CapabilityPackHost } from "@motion/core/pack-manifest";
import { selectEntry } from "@motion/core/toolhost";
import { defaultTtsRuntimeConfig } from "@motion/core/tts";
import type { NarrationDeliveryPort } from "@motion/core";
import { MOTION_SCENE_CAPABILITY_ID, isNarrationCapabilityId } from "@motion/core";
import { createCheckRegistry, isUnknownLicense } from "@motion/verifier";

import { createArtifactMeasurement } from "../measurement/wiring.js";
import { buildContentComponentPackManifest } from "./content-component-pack.js";
import { buildVcgComponentPackManifest } from "./vcg-component-pack.js";
import {
  buildCaptionBurnInToolHostEntry,
  CAPTION_BURN_IN_TOOLHOST_ID,
} from "./caption-burn-in-entry.js";
import { buildMotionSceneToolHostEntry, MOTION_SCENE_TOOLHOST_ID } from "./motion-scene-entry.js";
import {
  TTS_SANDBOX_HELPER_ENV,
  TTS_STAGING_ROOT_ENV,
  createNarrationDeliveryPort,
  createTimelineMixer,
} from "./narration-delivery.js";
import { GatewayToolError } from "../gateway/errors.js";
import type { TranslationContext } from "../gateway/translate/contract.js";
import { createDefaultPreviewRender } from "./preview-render.js";
import { assertSecureGatewayBinding, resolveGatewayBinding } from "../security/network-binding.js";
import { JsonRpcDispatcher, type JsonRpcServerInfo, type SessionMeta } from "../server/jsonrpc.js";
import { createReviewImageDeliverer, type ReviewImageContentPort } from "../server/review-image.js";
import { createExportReviewImageStep, type ExportReviewImageStep } from "./export-review-images.js";
import { TOOL_NAMES } from "../tools/registry.js";
import { modelVisibleTools } from "../tools/visibility.js";
import {
  assembleWorkbenchView,
  createCoreWorkbenchSource,
  createWorkbenchDispatcher,
  type WorkbenchAssembly,
} from "./workbench/index.js";
import {
  MCP_APP_HTML_MIME_TYPE,
  WORKBENCH_RESOURCE_URI,
  buildDirectorResourceDocument,
  type WorkbenchPreviewProjection,
} from "@motion/mcp-app";
import type {
  McpServerRuntime,
  McpServerRuntimeConfig,
  McpServerRuntimeStatus,
} from "./contract.js";

/** Environment variable selecting the workspace data directory. */
export const DATA_DIR_ENV = "MOTION_MCP_DATA_DIR";
/** Environment variable selecting the workspace project id. */
export const PROJECT_ID_ENV = "MOTION_MCP_PROJECT_ID";

/** Default workspace identity when neither config nor environment names one. */
export const DEFAULT_PROJECT_ID = "mcp-workspace";

/** Default composition of the auto-created workspace project. */
export const DEFAULT_PROJECT_COMPOSITION: Composition = Object.freeze({
  width: 1280,
  height: 720,
  fps: 30,
  durationInFrames: 90,
});

/** Default deterministic global seed of the auto-created workspace project. */
export const DEFAULT_PROJECT_SEED = 1;

/**
 * Environment variable raising the default aggregate render concurrency.
 *
 * The safe default is 1: one render at a time per process (ACR-FACTORY-FP04-001
 * §6 item 7; I-4/I-14). The root stays zero-argument; only this limit is read
 * from the environment.
 */
export const RENDER_CONCURRENCY_ENV = "MOTION_MCP_RENDER_CONCURRENCY";

/**
 * The default renderer requirement of the production native host.
 *
 * It resolves to the component backend, the single registered composition-host
 * adapter (ACR-FACTORY-FP04-001 §6 item 1; P02 one composition host), so
 * `create_shot` on the zero-argument root matches instead of failing
 * `RendererUnavailableError`.
 */
export const DEFAULT_PRODUCTION_RENDERER_REQUIREMENT: RendererRequirement = Object.freeze({
  assetForm: "component",
});

/** Resolve the aggregate render concurrency from the environment (default 1). */
function resolveRenderConcurrency(env: Readonly<Record<string, string | undefined>>): number {
  const raw = env[RENDER_CONCURRENCY_ENV];
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed) && parsed >= 1) {
      return parsed;
    }
  }
  return 1;
}

const DEFAULT_SERVER_INFO: JsonRpcServerInfo = Object.freeze({
  name: "@motion/mcp-server",
  version: "0.0.0",
});

/**
 * The structured error for a `targetRef` the production probe cannot resolve to
 * an on-disk artifact. `validate` stays fail-closed (no facts are fabricated).
 */
function unresolvableProbeTarget(targetRef: string, reason: string): GatewayToolError {
  return new GatewayToolError(
    "artifact-probe-unavailable",
    `the production kinocut probe could not resolve targetRef ${JSON.stringify(targetRef)}: ${reason}`,
  );
}

/** A `sha256:<hex>` (or bare `<hex>`) final-artifact content digest, or null. */
function finalArtifactDigest(candidate: string): string | null {
  const hex = candidate.startsWith("sha256:") ? candidate.slice("sha256:".length) : candidate;
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

/** Locate the published content-addressed artifact file for a digest. */
function findArtifactFile(outputDirectory: string, digest: string): string | null {
  const match = readdirSync(outputDirectory).find((name) => name.startsWith(`${digest}.`));
  return match === undefined ? null : join(outputDirectory, match);
}

/** Extract a `sha256` final-artifact digest from a persisted production run receipt. */
function receiptFinalArtifactDigest(
  receipt: Readonly<Record<string, unknown>> | null,
): string | null {
  if (receipt === null) return null;
  const finalArtifact = receipt["finalArtifact"];
  if (typeof finalArtifact !== "object" || finalArtifact === null) return null;
  const hash = (finalArtifact as Record<string, unknown>)["contentHash"];
  return typeof hash === "string" ? finalArtifactDigest(hash) : null;
}

/**
 * The most recent published final-artifact digest for a single shot, excluding
 * whole-project sequence exports so `shot:` validation never probes a multi-shot film.
 */
function latestFinalArtifactDigestForShot(
  connection: ProjectStoreConnection,
  shotId: string,
  projectId: string,
  productionStore?: ProductionStore,
): string | null {
  const sequenceDigests = new Set<string>();
  if (productionStore !== undefined) {
    const runs = productionStore.listProjectRuns(projectId, 100);
    for (const run of runs) {
      if (run.executionStatus !== "succeeded") continue;
      const receipt = productionStore.getRunReceipt(run.runId);
      const digest = receiptFinalArtifactDigest(receipt);
      if (digest === null) continue;
      if (run.operation === "sequence_export") {
        sequenceDigests.add(digest);
      } else if (run.operation === "shot_export" && receipt?.["shotId"] === shotId) {
        return digest;
      }
    }
  }
  const edges = traceLineage(connection, "shot", shotId, "downstream");
  for (let index = edges.length - 1; index >= 0; index -= 1) {
    const edge = edges[index];
    if (edge !== undefined && edge.toNodeKind === "final_artifact") {
      const digest = finalArtifactDigest(edge.toNodeId);
      if (digest !== null && !sequenceDigests.has(digest)) {
        return digest;
      }
    }
  }
  return null;
}

/** The most recent published whole-project final-artifact digest. */
function latestFinalArtifactDigestForProject(
  projectId: string,
  productionStore?: ProductionStore,
): string | null {
  if (productionStore === undefined) return null;
  const runs = productionStore.listProjectRuns(projectId, 100);
  for (const run of runs) {
    if (run.operation === "sequence_export" && run.executionStatus === "succeeded") {
      const digest = receiptFinalArtifactDigest(productionStore.getRunReceipt(run.runId));
      if (digest !== null) {
        return digest;
      }
    }
  }
  return null;
}

/**
 * The production default artifact probe (FP05, ACR-FACTORY-FP05-001 / FIX-01).
 *
 * Resolves the frozen `targetRef` (`artifact:<hash>`, `shot:<id>`, or `project:<id>`)
 * to the published final artifact and reads its real container facts through the
 * kinocut `info --exact` path under the supported-build gate. When kinocut is
 * absent or the build is unsupported the probe throws a structured error and
 * `validate` fails closed; no fact is ever fabricated.
 */
function createDefaultArtifactProbe(
  dataDir: string,
  outputDirectory: string,
  connection: ProjectStoreConnection,
  getProductionStore?: () => ProductionStore | undefined,
): ArtifactProbePort {
  const tempDir = join(dataDir, "kinocut-probe");
  mkdirSync(tempDir, { recursive: true });
  const transport = createStdioKinocutTransport({ tempDir });
  return createKinocutArtifactProbe(transport, {
    allowedRoots: [outputDirectory],
    resolveArtifactPath: (request: ArtifactProbeRequest): string => {
      const prodStore = getProductionStore?.();
      const digest = request.targetRef.startsWith("artifact:")
        ? finalArtifactDigest(request.targetRef.slice("artifact:".length))
        : request.targetRef.startsWith("shot:") && request.shotId !== null
          ? latestFinalArtifactDigestForShot(
              connection,
              request.shotId,
              request.projectId,
              prodStore,
            )
          : request.targetRef.startsWith("project:")
            ? latestFinalArtifactDigestForProject(request.projectId, prodStore)
            : null;
      if (digest === null) {
        throw unresolvableProbeTarget(
          request.targetRef,
          "no published final artifact is recorded for it",
        );
      }
      const path = findArtifactFile(outputDirectory, digest);
      if (path === null) {
        throw unresolvableProbeTarget(
          request.targetRef,
          `final artifact ${digest} is not present in the output directory`,
        );
      }
      return path;
    },
  });
}

/**
 * The default N05-04 export seam: the real kinocut stdio client.
 *
 * `exportViaKinocut` is the sole FFmpeg call point (I-13) and satisfies the Core
 * `ExportInvoker` structural seam, so the runtime wires it without `@motion/core`
 * importing `@motion/export-ffmpeg`.
 */
function createDefaultExportInvoker(dataDir: string): ExportInvoker {
  const tempDir = join(dataDir, "kinocut");
  mkdirSync(tempDir, { recursive: true });
  const transport = createStdioKinocutTransport({ tempDir });
  return async (request, options) => exportViaKinocut(request, { ...(options ?? {}), transport });
}

const RASTER_IMAGE_MEDIA_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const FONT_MEDIA_TYPES = new Set(["font/woff", "font/woff2", "font/ttf", "font/otf"]);

function registerAssetLibraryRecipe(envelope: AnyLibraryPublicationEnvelope): void {
  // V1 single-capability packages are projected into the legacy recipe registry.
  // V2 packages keep their typed payload and are surfaced by the S4 pin-aware
  // resolver; this legacy registry must not flatten them into a single capability.
  if (!isLibraryEnvelopeV1(envelope)) {
    return;
  }
  const recipeId = `library-${envelope.pin.id
    .replace(/[^a-z0-9-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()}`;
  const revision = "r1";
  if (getRecipeByIdAndRevision(recipeId, revision) !== undefined) {
    return;
  }
  const pin = formatLibraryPinKey(envelope.pin);
  const safeTags = [
    ...new Set(
      [...envelope.tags, envelope.kind, "asset-library"]
        .map((t) =>
          t
            .replace(/[^a-z0-9-]+/gi, "-")
            .replace(/^-+|-+$/g, "")
            .toLowerCase(),
        )
        .filter((t) => t.length > 0),
    ),
  ];
  const result = registerRecipes([
    Object.freeze({
      id: recipeId,
      name: envelope.title,
      summary: `${envelope.description} [pin=${pin}, capability=${envelope.payload.capabilityId}, tags=${safeTags.join(",")}]`,
      category: `library-${envelope.kind}`,
      tags: safeTags,
      energy: "medium" as const,
      contentRef: recipeContentRef(`library:${pin}`),
      revision,
      patternId: "camera.push-transition",
    }),
  ]);
  if (!result.valid) {
    throw new Error(
      `Asset Library recipe registration failed for ${recipeId}: ${result.issues
        .map((issue) => `${issue.path}: ${issue.message}`)
        .join("; ")}`,
    );
  }
}

function seedStarterAssetLibrary(library: ReturnType<typeof createLocalAssetLibrary>): void {
  const starters: readonly {
    readonly id: string;
    readonly kind: LibraryPublicationEnvelope["kind"];
    readonly title: string;
    readonly description: string;
    readonly tags: readonly string[];
    readonly capabilityId: string;
    readonly defaultParams: Readonly<Record<string, unknown>>;
    readonly rigFamily?: string;
  }[] = [
    {
      id: "code-walkthrough-dark-2026",
      kind: "recipe",
      title: "Code Walkthrough · Dark 2026",
      description:
        "Editor-grade syntax-highlighted TypeScript code walkthrough with typing reveal, semantic auto-focus zoom, and callout.",
      tags: ["code-walkthrough", "code", "walkthrough", "dark-2026", "typescript", "tutorial"],
      capabilityId: "content.code",
      defaultParams: {
        width: 1280,
        height: 720,
        language: "typescript",
        skin: "dark-2026",
        title: "production.ts",
        source: "export async function renderFilm() {\n  return runManagedProduction();\n}",
        mode: "typing",
        typingRate: 2,
        autoFocusZoom: true,
        fontSize: 22,
      },
    },
    {
      id: "presenter-slate-rig",
      kind: "character",
      title: "Presenter Slate · Humanoid Rig v1",
      description:
        "Deterministic single-rig presenter character (vm-humanoid-v1) with pure-time explain/point/wave animation.",
      tags: ["character", "presenter", "rig", "explainer", "vcg.character.rig"],
      capabilityId: "vcg.character.rig",
      defaultParams: {
        width: 1280,
        height: 720,
        rigFamily: CHARACTER_RIG_FAMILY_V1,
        look: "presenter-slate",
        action: "explain",
        accentColor: "#38bdf8",
      },
      rigFamily: CHARACTER_RIG_FAMILY_V1,
    },
    {
      id: "storybook-moonlit-fox",
      kind: "recipe",
      title: "Storybook · Moonlit Fox & Pond",
      description:
        "Animated picture-book vector scene (vcg.vector.scene): moonlit sky, twinkling stars, drifting clouds, and a breathing red fox with wagging tail.",
      tags: ["storybook", "kids", "cartoon", "fox", "picture-book", "vector-scene"],
      capabilityId: "vcg.vector.scene",
      defaultParams: {
        width: 1280,
        height: 720,
        title: "月光下的小狐狸",
        subtitle: "纯数据矢量绘本插座 · vcg.vector.scene",
        scene: {
          viewBoxWidth: 1280,
          viewBoxHeight: 720,
          background: "#0f172a",
          backgroundBottom: "#1e3a5f",
          nodes: [
            {
              id: "moon",
              kind: "circle",
              cx: 980,
              cy: 150,
              r: 68,
              fill: "#fef08a",
              animate: {
                scale: { wave: "sin", amp: 0.03, periodFrames: 90, base: 1 },
                pivotX: 980,
                pivotY: 150,
              },
            },
            {
              id: "star-1",
              kind: "circle",
              cx: 220,
              cy: 110,
              r: 5,
              fill: "#fef9c3",
              animate: { opacity: { wave: "sin", amp: 0.45, periodFrames: 42, base: 0.55 } },
            },
            {
              id: "star-2",
              kind: "circle",
              cx: 540,
              cy: 90,
              r: 4,
              fill: "#e0f2fe",
              animate: { opacity: { wave: "cos", amp: 0.4, periodFrames: 55, base: 0.6 } },
            },
            {
              id: "cloud-1",
              kind: "group",
              animate: {
                tx: [
                  { frame: 0, value: -30 },
                  { frame: 150, value: 65, ease: "easeInOut" },
                ],
              },
              children: [
                {
                  id: "c1-a",
                  kind: "ellipse",
                  cx: 340,
                  cy: 190,
                  rx: 95,
                  ry: 34,
                  fill: "rgba(226,232,240,0.22)",
                },
                {
                  id: "c1-b",
                  kind: "ellipse",
                  cx: 405,
                  cy: 178,
                  rx: 64,
                  ry: 28,
                  fill: "rgba(226,232,240,0.28)",
                },
              ],
            },
            {
              id: "hill-back",
              kind: "path",
              d: "M 0 520 Q 320 400 660 490 T 1280 470 L 1280 720 L 0 720 Z",
              fill: "#134e4a",
            },
            {
              id: "hill-front",
              kind: "path",
              d: "M 0 560 Q 420 470 840 565 T 1280 540 L 1280 720 L 0 720 Z",
              fill: "#0f766e",
            },
            {
              id: "pond",
              kind: "ellipse",
              cx: 930,
              cy: 615,
              rx: 210,
              ry: 42,
              fill: "#38bdf8",
              opacity: 0.45,
            },
            {
              id: "little-fox",
              kind: "group",
              animate: { ty: { wave: "sin", amp: 6, periodFrames: 48, base: 0 } },
              children: [
                {
                  id: "fox-tail",
                  kind: "path",
                  d: "M 410 525 Q 320 495 310 435 Q 365 445 425 505 Z",
                  fill: "#f97316",
                  animate: {
                    rotateDeg: { wave: "sin", amp: 10, periodFrames: 36, base: 0 },
                    pivotX: 415,
                    pivotY: 515,
                  },
                },
                {
                  id: "fox-body",
                  kind: "ellipse",
                  cx: 485,
                  cy: 505,
                  rx: 78,
                  ry: 52,
                  fill: "#ea580c",
                },
                {
                  id: "fox-belly",
                  kind: "ellipse",
                  cx: 505,
                  cy: 518,
                  rx: 42,
                  ry: 28,
                  fill: "#ffedd5",
                },
                { id: "fox-head", kind: "circle", cx: 545, cy: 432, r: 48, fill: "#f97316" },
                {
                  id: "fox-ear-l",
                  kind: "polygon",
                  points: "508,402 522,348 544,392",
                  fill: "#c2410c",
                },
                {
                  id: "fox-ear-r",
                  kind: "polygon",
                  points: "554,392 582,348 590,404",
                  fill: "#c2410c",
                },
                { id: "fox-eye-l", kind: "circle", cx: 534, cy: 426, r: 5, fill: "#0f172a" },
                { id: "fox-eye-r", kind: "circle", cx: 564, cy: 426, r: 5, fill: "#0f172a" },
                { id: "fox-nose", kind: "circle", cx: 552, cy: 444, r: 5, fill: "#1e293b" },
              ],
            },
          ],
        },
      },
    },
  ];

  const hostCompat = { adapters: [CORE_HOST_ID], rigFamilies: [CHARACTER_RIG_FAMILY_V1] };
  for (const starter of starters) {
    const payload = {
      schemaVersion: 1 as const,
      capabilityId: starter.capabilityId,
      defaultParams: starter.defaultParams,
      dependencies: [],
    };
    const digest = computeLibraryPayloadDigest(payload);
    const pin = { id: starter.id, version: "1.0.0", digest };
    if (library.getPackage(pin) === null) {
      library.publishPackage({
        pin,
        kind: starter.kind,
        title: starter.title,
        description: starter.description,
        tags: starter.tags,
        scope: { kind: "global" },
        provenance: {
          sourceUrl: "builtin://video-master/library",
          upstreamRef: `${starter.id}@1.0.0`,
          license: "MIT",
          attribution: "Video Master Built-in Asset Library",
        },
        requires: {
          adapterId: CORE_HOST_ID,
          ...(starter.rigFamily !== undefined ? { rigFamily: starter.rigFamily } : {}),
        },
        payload,
        proof: {
          candidateDigest: digest,
          passed: true,
          checks: ["builtin-starter-verified"],
          verifiedAt: "2026-11-27T00:00:00.000Z",
        },
      });
    }
    const installed = library.installPackage(pin, hostCompat);
    registerAssetLibraryRecipe(installed);
  }
}

function registerStylePackRecipes(): void {
  const pending = BUILTIN_STYLE_PACKS.map((pack) => {
    const revision = "r1";
    const energy =
      pack.motionProfile.tempo === "snappy"
        ? "high"
        : pack.motionProfile.tempo === "measured"
          ? "low"
          : "medium";
    return Object.freeze({
      id: pack.id,
      name: pack.title,
      summary: pack.summary,
      category: "style-pack",
      tags: pack.tags,
      energy,
      contentRef: recipeContentRef(`style-pack:${pack.id}@${pack.version}`),
      revision,
      patternId: "camera.push-transition",
    });
  }).filter((entry) => getRecipeByIdAndRevision(entry.id, entry.revision) === undefined);

  if (pending.length === 0) {
    return;
  }
  const result = registerRecipes(pending);
  if (!result.valid) {
    throw new Error(
      `Style Pack recipe registration failed: ${result.issues
        .map((issue) => `${issue.path}: ${issue.message}`)
        .join("; ")}`,
    );
  }
}

/**
 * Wire the N03 Capability Runtime families explicitly.
 *
 * Registration is a process-global, fail-closed, once-only operation; the Core
 * facade independently guards its own call, so this is idempotent. It is done
 * here so the composition root assembles N03 in one visible place (node §6.1).
 */
function registerBuiltinCapabilityFamilies(): void {
  registerBuiltinPrimitives();
  registerBuiltinPatterns();
  registerBuiltinRecipes();
  registerStylePackRecipes();
}

/** Resolve the workspace data directory from config/env/tmp. */
function resolveDataDir(
  config: McpServerRuntimeConfig,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const fromEnv = env[DATA_DIR_ENV];
  if (config.dataDir !== undefined) {
    return config.dataDir;
  }
  if (typeof fromEnv === "string" && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }
  return join(tmpdir(), "motion-mcp-server");
}

/**
 * Create (or adopt) the single workspace project so the process is usable.
 *
 * Workspace project bootstrap rule (ACR-FACTORY-FP01-001 §6.2, ARCHITECTURE.md
 * §6): project provisioning is a host/composition-root responsibility,
 * idempotent, with one workspace project per process; it is not a
 * model-visible tool. The model holds only an opaque session handle and never
 * manages project lifecycle. The id comes from `config.projectId`,
 * `MOTION_MCP_PROJECT_ID` or the default; an existing head means the project
 * already exists and is adopted as-is.
 */
async function ensureWorkspaceProject(
  connection: ProjectStoreConnection,
  projectId: string,
  composition: Composition,
  seed: number,
): Promise<void> {
  if (getProjectHead(connection, projectId) !== null) {
    return;
  }
  const api = createProjectCommandApi(connection);
  await api.createProject({ id: projectId, composition, seed, assets: [] });
}

/**
 * Assemble the whole N02–N09 runtime in one place.
 *
 * Dependency order (node §6.1): Project Store → (Capability Runtime, registered
 * lazily by the facade) → Browser Runtime frame clock (validated) → Renderer
 * selection + adapters (injected) → FFmpeg export → Verifier registry → Gateway
 * (tool surface + JSON-RPC). The N09 default-secure switches are applied by
 * resolving and asserting the gateway binding before the process serves.
 */
export async function createMcpServerRuntime(
  config: McpServerRuntimeConfig = {},
): Promise<McpServerRuntime> {
  const env = config.env ?? process.env;
  const dataDir = resolveDataDir(config, env);
  mkdirSync(dataDir, { recursive: true });

  // N09-03/N09-08 (I-5/I-14): resolve and assert the transport binding. The V1
  // gateway is stdio-only; a requested network transport is rejected fail-closed
  // rather than silently binding a wider surface.
  const binding = resolveGatewayBinding(env);
  assertSecureGatewayBinding(binding);
  if (binding.transport !== "stdio") {
    throw new GatewayToolError(
      "unsupported-gateway-transport",
      `the N10-01 runtime implements the stdio transport only; got ${JSON.stringify(binding.transport)}`,
    );
  }

  const dbPath = config.dbPath ?? join(dataDir, "motion-mcp.sqlite");
  const connection = openProjectStore(dbPath);
  runMigrations(connection);

  const projectIdFromEnv = env[PROJECT_ID_ENV]?.trim();
  const projectId =
    config.projectId ??
    (projectIdFromEnv !== undefined && projectIdFromEnv.length > 0
      ? projectIdFromEnv
      : DEFAULT_PROJECT_ID);
  const composition = config.projectComposition ?? DEFAULT_PROJECT_COMPOSITION;
  const seed = config.projectSeed ?? DEFAULT_PROJECT_SEED;

  // N03 Capability Runtime: register the built-in Primitive/Pattern/Recipe
  // families the Gateway's motion tools resolve against.
  registerBuiltinCapabilityFamilies();

  // FP07 (ACR-FACTORY-FP07-001 §6 item 3; ACR-MF002-16): honest capability
  // admission. The built-in manifest declares each family's
  // `implementationStatus`; with the production policy on, every `sample`
  // family is refused and reported rather than silently treated as wired. This
  // is a production-assembly fact only and never reaches a model-visible tool.
  const capabilityAdmission = admitProductionCapabilities(loadManifest(), {
    refuseSample: config.refuseSampleCapabilities === true,
  });
  const refusedSampleCapabilities = capabilityAdmission.refused.map((entry) => entry.id);

  // N04-01 Browser Runtime contract: the workspace frame clock must be a valid
  // frame-clock config before any adapter render is attempted.
  validateFrameClockConfig({
    fps: composition.fps,
    durationInFrames: composition.durationInFrames,
    width: composition.width,
    height: composition.height,
  });

  await ensureWorkspaceProject(connection, projectId, composition, seed);

  const outputDirectory = config.outputDirectory ?? join(dataDir, "artifacts");
  mkdirSync(outputDirectory, { recursive: true });

  // ACR-FACTORY-FP04-001 §6 item 1: the zero-argument production root registers
  // exactly one default adapter (the native Chrome CDP adapter) and a production,
  // document-driven RenderStep. Explicit `config.adapters`/`config.renderStep`
  // (the harness and unit seams) disable the default assembly entirely and keep
  // the previous behaviour; tests that override are non-proof.
  const useProductionDefaults = config.adapters === undefined && config.renderStep === undefined;

  let adapters: readonly RendererAdapter[];
  let renderStep: RenderStep | undefined;
  let defaultRendererRequirement: RendererRequirement | undefined;
  let defaultRendererBindingFor: AgentFacadeConfig["defaultRendererBindingFor"];
  let previewRender: PreviewRenderPort | undefined = config.previewRender;
  // FP48: the installed `content.<name>` ids (the updateShot write allow-list).
  let contentComponentAllowList: ReadonlySet<string> | undefined;
  // FP49: the host-only narration delivery port (absent when the host has not
  // provided the sandbox helper + staging root; then no narration is accepted).
  let narrationDelivery: NarrationDeliveryPort | undefined;
  // FP49 item 9: the host CAS root `validateTarget` re-reads delivered captions
  // from (host configuration, never a model).
  let captionEvidence: AgentFacadeConfig["captionEvidence"];
  // FP52: the host CAS root the motion.scene write/read path uses (host
  // configuration, never a model). Absent when the production defaults are off.
  let motionSceneHost: AgentFacadeConfig["motionScene"];
  let resolveCasImageAsset: AgentFacadeConfig["resolveCasImageAsset"];
  // S4: the Asset Library is constructed just below the facade, but the facade
  // needs a stable lazy seam so `update_shot.patch.libraryItem` and
  // `find_recipe` can reach the SAME store the Workbench uses.
  const assetLibraryHolder: { assetLibrary?: ReturnType<typeof createLocalAssetLibrary> } = {};
  // FP48 item 7: the installed pack host and its CAS root, kept so each render
  // that mounts a component can record the FP35 selection provenance.
  let contentPackHost: CapabilityPackHost | undefined;
  let contentSelectionCasRoot: string | undefined;
  // FP15-multimodal-review-image-transport: the default bounded, evidence-backed
  // image content port is assembled with the production defaults; an explicit
  // `config.reviewImages` wins.
  let reviewImages: ReviewImageContentPort | undefined = config.reviewImages;
  // FP15-FIX-01: the export producer/admission step shares the SAME FP14 store
  // as the deliverer (no second byte store).
  let evidenceStore: EvidenceStore | undefined;
  let exportReviewImages: ExportReviewImageStep | undefined;

  if (useProductionDefaults) {
    // One executable document kind, registered at assembly (ACR §6 item 3).
    // The native Chrome CDP engine executes the native host composition; it is
    // selected/recorded through Core's frozen composition-host id.
    const documentRegistry = createRendererDocumentRegistry();
    const nativeHostDocument = createDefaultNativeHostDocument();
    documentRegistry.register({
      rendererId: CORE_HOST_ID,
      kind: NATIVE_COMPOSITION_KIND,
      versions: [NATIVE_COMPOSITION_VERSION],
      validate: validateNativeCompositionDocument,
    });
    const defaultDocumentKind = NATIVE_COMPOSITION_KIND;
    const defaultDocumentVersion = NATIVE_COMPOSITION_VERSION;
    const casRoot = join(dataDir, "cas");
    mkdirSync(casRoot, { recursive: true });
    const documentStore = createRendererDocumentStore(connection, casRoot, documentRegistry);

    // FP48 (ACR-FACTORY-FP48-001 §6 item 5): install the FP37 content-component
    // pack through the FP36 pack host into the FP35 ToolHost registry, at
    // assembly (app-side, static). The installed ids ARE the content-invocation
    // allow-list the facade validates `update_shot` against, so the pack's
    // `wired` claim is backed by a real install rather than a comment.
    const packHost = createCapabilityPackHost({ connection });
    const contentPackReceipt = packHost.installPack(buildContentComponentPackManifest());
    const vcgPackReceipt = packHost.installPack(buildVcgComponentPackManifest());
    contentComponentAllowList = new Set([
      ...contentPackReceipt.installedEntryIds,
      ...vcgPackReceipt.installedEntryIds,
    ]);
    contentPackHost = packHost;
    contentSelectionCasRoot = casRoot;
    // FP49 item 8: the burn-in caption component is registered in the SAME
    // reduced FP35 registry through a DIRECT entry (not a one-entry pack: the
    // ToolHost field vocabulary cannot express the `cues` array; see
    // caption-burn-in-entry.ts). Internal only; never model-visible.
    packHost.registry.registerEntry(buildCaptionBurnInToolHostEntry());
    // FP52 §6 item 12 (audit finding FP52-AUDIT-004): the Scene host mount is
    // registered in the SAME reduced FP35 registry through a DIRECT entry (the
    // Scene document cannot be expressed in the ToolHost field vocabulary; see
    // motion-scene-entry.ts). Internal only; never model-visible.
    packHost.registry.registerEntry(buildMotionSceneToolHostEntry());
    captionEvidence = { casRoot };
    motionSceneHost = {
      casRoot,
      mixAndMuxInvoker: createTimelineMixer(join(dataDir, "timeline-audio")),
    };
    const casByteStore = createCasByteStore(connection, casRoot);
    const MAX_INLINE_IMAGE_BYTES = 16 * 1024 * 1024;
    resolveCasImageAsset = ({ projectId: targetProjectId, assetRef, brandRole }) => {
      const asset = readAsset(connection, targetProjectId, assetRef);
      if (asset === null || asset.mediaType === null) {
        return null;
      }
      const allowedMediaTypes = brandRole === "font" ? FONT_MEDIA_TYPES : RASTER_IMAGE_MEDIA_TYPES;
      if (
        !allowedMediaTypes.has(asset.mediaType) ||
        (brandRole === "font" && asset.kind !== "font") ||
        (brandRole === "logo" && asset.kind !== "brand" && asset.kind !== "image")
      ) {
        return null;
      }
      if (isUnknownLicense(asset.license)) {
        return null;
      }
      if (asset.sizeBytes !== null && asset.sizeBytes > MAX_INLINE_IMAGE_BYTES) {
        return null;
      }
      const bytes = casByteStore.readObject(assetRef);
      if (bytes.byteLength > MAX_INLINE_IMAGE_BYTES) {
        return null;
      }
      return Object.freeze({
        id: `cas-${assetRef.slice("sha256:".length, "sha256:".length + 16)}`,
        hash: assetRef,
        dataUri: `data:${asset.mediaType};base64,${Buffer.from(bytes).toString("base64")}`,
        reviewed: true as const,
      });
    };

    // FP49 item 3: build the host-only narration delivery port when the host has
    // provided the FP30 sandbox helper and a staging root (host configuration,
    // never a model). Absent them, narration stays refused (fail closed).
    const sandboxHelperPath = env[TTS_SANDBOX_HELPER_ENV]?.trim();
    const stagingRoot = env[TTS_STAGING_ROOT_ENV]?.trim();
    if (
      sandboxHelperPath !== undefined &&
      sandboxHelperPath.length > 0 &&
      stagingRoot !== undefined &&
      stagingRoot.length > 0
    ) {
      const runtimeConfig = defaultTtsRuntimeConfig({ sandboxHelperPath, stagingRoot });
      narrationDelivery = createNarrationDeliveryPort({
        connection,
        projectId,
        casRoot,
        dataDir,
        runtimeConfig,
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
    }

    // FP15 (ACR-FACTORY-C-MM-001): the bounded review-image transport. It reads
    // bytes only from the ONE FP14 evidence store (no second store) and never
    // opens a network socket; a model call that consumes the blocks is FP47.
    evidenceStore = createEvidenceStore(connection, casRoot);
    if (reviewImages === undefined) {
      reviewImages = createReviewImageDeliverer({
        connection,
        evidenceStore,
      });
    }
    // FP15-FIX-01 §6 item 1: the export path produces the FP13 inspection
    // evidence from the just-published artifact and admits only the reference
    // eligible DERIVED kinds through the same store.
    exportReviewImages = createExportReviewImageStep({
      connection,
      evidenceStore,
      dataDir,
      allowedRoots: [outputDirectory, dataDir],
    });

    // The shipped default document is admitted through the FP02 path from a
    // fixed host-trusted source token, once per project (idempotent).
    const defaultDocumentBytes = readDefaultNativeHostDocumentSource();
    const admitDefaultDocument = (forProjectId: string): string =>
      documentStore.putRendererDocument({
        projectId: forProjectId,
        rendererId: CORE_HOST_ID,
        kind: defaultDocumentKind,
        version: defaultDocumentVersion,
        bytes: defaultDocumentBytes,
        trustedSource: DEFAULT_NATIVE_DOCUMENT_TRUSTED_SOURCE,
      }).ref;
    const defaultDocumentRef = admitDefaultDocument(projectId);
    if (defaultDocumentRef !== nativeHostDocument.ref) {
      throw new Error(
        `the admitted native host document ref ${defaultDocumentRef} does not match the ` +
          `constructor-bound document ref ${nativeHostDocument.ref}; refusing to render a different document.`,
      );
    }

    const renderOutputRoot = join(dataDir, "render-output");
    mkdirSync(renderOutputRoot, { recursive: true });
    adapters = [
      createNativeRendererAdapter({
        outputRoot: renderOutputRoot,
        // Core's frozen selection id; the engine recorded below is native.
        rendererId: CORE_HOST_ID,
        document: nativeHostDocument,
        timeoutMs: DEFAULT_NATIVE_TIMEOUT_MS,
        maxFrames: DEFAULT_NATIVE_MAX_FRAMES,
      }),
    ];

    const materializationRoot = join(dataDir, "render-materialization");
    mkdirSync(materializationRoot, { recursive: true });
    renderStep = createMaterializingRenderStep({
      resolveDocument: (request) => documentStore.resolveRendererDocument(request),
      materializationRoot,
      locateArtifacts: createNativeFrameLocator(renderOutputRoot),
      maxConcurrency: resolveRenderConcurrency(env),
    });

    defaultRendererRequirement =
      config.defaultRendererRequirement ?? DEFAULT_PRODUCTION_RENDERER_REQUIREMENT;
    defaultRendererBindingFor = ({ projectId: forProjectId, rendererId }) =>
      rendererId === CORE_HOST_ID
        ? {
            rendererId,
            document: {
              kind: defaultDocumentKind,
              ref: admitDefaultDocument(forProjectId),
            },
          }
        : null;

    // FP16 (ACR-FACTORY-FP16-001 §6 item 1): the in-process preview render port. It
    // reuses the SAME host, browser isolation and FP02 document resolver as the delivery
    // path, writing only into an ephemeral preview root and never running the export
    // stage. An explicit `config.previewRender` still wins.
    if (previewRender === undefined) {
      previewRender = createDefaultPreviewRender({
        previewRoot: config.previewDirectory ?? join(dataDir, "preview"),
        materializationRoot: join(dataDir, "preview-materialization"),
        resolveDocument: (request) => documentStore.resolveRendererDocument(request),
      });
    }
  } else {
    adapters = config.adapters ?? [];
    renderStep = config.renderStep;
    defaultRendererRequirement = config.defaultRendererRequirement;
    // Non-production assembly: the caller may bind new Shots to an admitted
    // document instead of the legacy synthetic ref (FP03 §6.1 refuses to render
    // a synthetic declaration). Absent, `createShot` keeps the legacy ref.
    defaultRendererBindingFor = config.defaultRendererBindingFor;
  }

  // FP07 effect seam: the zero-argument production root registers the native
  // effect module (ACR-FACTORY-FP07-001 §6 item 1); a non-default (harness)
  // assembly registers none unless the caller supplies them. A test may pass
  // `[]` to exercise the fail-closed unsupported-pair refusal.
  const effectModules: readonly EffectModule[] =
    config.effectModules ??
    (useProductionDefaults
      ? [createNativeCapabilityEffectModule({ bindingId: CORE_HOST_ID })]
      : []);
  // FP07: the published capability × binding support matrix, derived from the
  // registered modules and reported by `status()` (ACR-FACTORY-FP07-001 §6 item 2).
  const supportMatrix = createEffectModuleRegistry(effectModules).supportMatrix.pairs();

  const productionStore: ProductionStore | undefined =
    motionSceneHost !== undefined
      ? (() => {
          const store = createProductionStore(connection, motionSceneHost.casRoot);
          store.recoverInterruptedRuns();
          return store;
        })()
      : undefined;
  const exportInvoker: ExportInvoker = config.exportInvoker ?? createDefaultExportInvoker(dataDir);
  const artifactProbe: ArtifactProbePort =
    config.artifactProbe ??
    createDefaultArtifactProbe(dataDir, outputDirectory, connection, () => productionStore);
  const registry = config.registry ?? createCheckRegistry();
  const outputSpec: ExportOutputSpec = config.exportOutputSpec ?? {
    outputPath: join(outputDirectory, "delivery.mp4"),
    format: "mp4",
  };
  const toolchainVersion = config.toolchainVersion ?? `node-${process.versions.node}`;

  // FP48 item 9: on the production default path, also run the FP12 measurement
  // producers over the rendered shot artifact so `validate` reports measurement
  // checks (and `n/a` for anything no producer measured, never a pass).
  let measureShotArtifact: MeasureShotArtifactPort | undefined;
  if (useProductionDefaults) {
    const measurement = createArtifactMeasurement({
      connection,
      allowedRoots: [outputDirectory, dataDir],
    });
    measureShotArtifact = async (request) => {
      // FP51 item 3: measure the artifact the probe resolved, not the fixed
      // export output path (`outputSpec.outputPath`). The probe's evidence ref is
      // the `sha256:` content handle of the published artifact, so the published
      // file is resolved by that digest; a missing file is a typed failure and is
      // never silently replaced by a different artifact.
      const digest = finalArtifactDigest(request.renderedArtifactRef.casRef);
      const artifactPath = digest === null ? null : findArtifactFile(outputDirectory, digest);
      if (artifactPath === null) {
        throw unresolvableProbeTarget(
          request.renderedArtifactRef.casRef,
          "the artifact the probe resolved is not present in the output directory",
        );
      }
      const evaluation = await measurement.evaluateShotArtifact({
        projectId: request.projectId,
        shotId: request.shotId,
        revisionId: request.revisionId,
        artifactPath,
        expectedSpec: request.expectedSpec,
        frameRate: request.expectedSpec.frameRate,
        workDirectory: join(dataDir, "measurement"),
      });
      // FP51-FIX-01 part B: a measurement that could not run reports `n/a`
      // entries with its reason and NO artifact identity. It never forwards the
      // empty `casRef` that would make the facade raise
      // `measurement-artifact-mismatch` for an artifact nobody measured.
      if (evaluation.facts === null) {
        const checks: MeasuredShotCheck[] = evaluation.coverage
          .filter((entry) => entry.status === "unavailable")
          .map((entry) => ({
            checkId: entry.checkId,
            verdict: "n/a" as const,
            layerTag: entry.layerTag,
            ...(entry.reason !== undefined ? { reason: entry.reason } : {}),
          }));
        return {
          checks,
          ...(evaluation.unavailableReason !== null
            ? { unavailableReason: evaluation.unavailableReason }
            : {}),
        };
      }
      const coverageByCheck = new Map(
        evaluation.coverage.map((entry) => [entry.checkId, entry] as const),
      );
      const checks: MeasuredShotCheck[] = evaluation.registryEntries.map((entry) => {
        const evidenceNote = entry["evidence-ref"]?.note;
        const coverageReason = coverageByCheck.get(entry.id)?.reason;
        const reason =
          entry.confidence === "clean"
            ? evidenceNote
            : entry.confidence === "n/a"
              ? (coverageReason ?? evidenceNote)
              : evidenceNote;
        return {
          checkId: entry.id,
          verdict:
            entry.confidence === "clean" ? "pass" : entry.confidence === "n/a" ? "n/a" : "fail",
          layerTag: entry["layer-tag"],
          ...(reason !== undefined
            ? { reason }
            : entry.confidence === "clean"
              ? {}
              : { reason: `FP12 producer confidence=${entry.confidence}` }),
        };
      });
      // Stage 1 Visual QA probes + structured repair hints surfaced on `validate`.
      const visualQa = evaluation.facts.frames?.visualQa;
      const repairHints = evaluation.facts.frames?.repairHints;
      if (visualQa !== undefined) {
        if (repairHints === undefined || repairHints.length === 0) {
          const posterRatio =
            visualQa.poster !== null
              ? `${(visualQa.poster.contentRatio * 100).toFixed(1)}%`
              : "n/a";
          checks.push({
            checkId: "visual-qa.motion-and-poster",
            verdict: "pass",
            layerTag: "perceptual",
            reason: `Visual QA clean (meanMotion=${visualQa.meanMotion.toFixed(2)}, posterContent=${posterRatio}, pops=0, deadSpans=0)`,
          });
        } else {
          for (const [idx, hint] of repairHints.entries()) {
            const spanSuffix =
              hint.frameSpan !== undefined
                ? ` [frames ${hint.frameSpan.startFrame}..${hint.frameSpan.endFrame}]`
                : "";
            const suffix = repairHints.length > 1 ? `.${idx + 1}` : "";
            checks.push({
              checkId: `visual-qa.${hint.code.toLowerCase().replaceAll("_", "-")}${suffix}`,
              verdict: hint.severity === "error" ? "fail" : "pass",
              layerTag: "perceptual",
              reason: `[${hint.severity.toUpperCase()}] ${hint.message}${spanSuffix} | Repair: ${hint.suggestedAction}`,
            });
          }
        }
      }
      return {
        checks,
        artifactRef: { casRef: evaluation.artifact.casRef },
        ...(evaluation.unavailableReason !== null
          ? { unavailableReason: evaluation.unavailableReason }
          : {}),
      };
    };
  }

  // Exactly one Core facade / Project Store instance (AI-02).
  const facade: AgentFacade = createAgentFacade({
    connection,
    adapters,
    exportInvoker,
    outputSpec,
    finalArtifactDirectory: outputDirectory,
    toolchainVersion,
    artifactProbe,
    registry,
    effectModules,
    ...(contentComponentAllowList !== undefined ? { contentComponentAllowList } : {}),
    ...(narrationDelivery !== undefined ? { narrationDelivery } : {}),
    ...(captionEvidence !== undefined ? { captionEvidence } : {}),
    ...(motionSceneHost !== undefined ? { motionScene: motionSceneHost } : {}),
    ...(resolveCasImageAsset !== undefined ? { resolveCasImageAsset } : {}),
    ...(measureShotArtifact !== undefined ? { measureShotArtifact } : {}),
    ...(renderStep !== undefined ? { renderStep } : {}),
    ...(previewRender !== undefined ? { previewRender } : {}),
    ...(defaultRendererRequirement !== undefined ? { defaultRendererRequirement } : {}),
    ...(defaultRendererBindingFor !== undefined ? { defaultRendererBindingFor } : {}),
    library: {
      get assetLibrary() {
        if (assetLibraryHolder.assetLibrary === undefined) {
          throw new Error("Asset Library is not initialized yet.");
        }
        return assetLibraryHolder.assetLibrary;
      },
      casRoot: motionSceneHost?.casRoot ?? "",
      viewerScope: { projectId, workspaceId: "default" },
    },
    ...(config.now !== undefined ? { now: config.now } : {}),
  });

  // FP48 item 7 (ACR-FACTORY-FP48-001 §6 item 5): every render that mounts a
  // component records the FP35 selection record through the existing provenance
  // writer (no new node kind, edge type or table), so FP36
  // `PACK_REFERENCED_BY_REVISION` protection is REAL rather than vacuous. The
  // production pack host's registry is the selection source; recording writes the
  // canonical selection record to CAS plus one `renderer_toolchain` environment
  // edge bound to the render revision.
  const recordContentComponentSelections =
    contentPackHost === undefined || contentSelectionCasRoot === undefined
      ? undefined
      : (projectId: string, revisionId: string, shots: readonly ShotEntity[]): void => {
          for (const shot of shots) {
            const mountedIds = new Set<string>();
            for (const invocation of shot.capability ?? []) {
              if (
                invocation.capabilityId.startsWith("content.") ||
                invocation.capabilityId.startsWith("vcg.")
              ) {
                mountedIds.add(invocation.capabilityId);
              }
            }
            // FP49 item 8: a narrated shot also mounts the internal burn-in
            // component, so its FP35 selection provenance is recorded too.
            if ((shot.capability ?? []).some((c) => isNarrationCapabilityId(c.capabilityId))) {
              mountedIds.add(CAPTION_BURN_IN_TOOLHOST_ID);
            }
            // FP52 §6 item 12 (audit finding FP52-AUDIT-004): a shot carrying a
            // `motion.scene` marker mounts the Scene host, so its FP35 selection
            // provenance is recorded too.
            if (
              (shot.capability ?? []).some((c) => c.capabilityId === MOTION_SCENE_CAPABILITY_ID)
            ) {
              mountedIds.add(MOTION_SCENE_TOOLHOST_ID);
            }
            for (const capabilityId of mountedIds) {
              const jobPrefix = capabilityId.startsWith("content.")
                ? "fp48-content"
                : capabilityId.startsWith("vcg.")
                  ? "mainline-b-vcg"
                  : capabilityId === CAPTION_BURN_IN_TOOLHOST_ID
                    ? "fp49-caption"
                    : "fp52-scene";
              const errorTag =
                capabilityId.startsWith("content.") || capabilityId.startsWith("vcg.")
                  ? "FP48"
                  : capabilityId === CAPTION_BURN_IN_TOOLHOST_ID
                    ? "FP49"
                    : "FP52";
              const selection = selectEntry(
                contentPackHost.registry,
                { requiresCapability: capabilityId },
                {
                  persist: {
                    connection,
                    casRoot: contentSelectionCasRoot,
                    revisionId,
                    renderJobId: `${jobPrefix}:${projectId}:${shot.id}:${capabilityId}`,
                    toolchainVersion,
                    ...(config.now !== undefined
                      ? { recordedAt: new Date(config.now()).toISOString() }
                      : {}),
                  },
                },
              );
              if (!selection.matched) {
                throw new Error(
                  `${errorTag}: component ` +
                    `${JSON.stringify(capabilityId)} mounted by shot ${JSON.stringify(shot.id)} ` +
                    `is not selectable in the installed registry ` +
                    `(${selection.diagnostics.map((diagnostic) => diagnostic.code).join(",")}).`,
                );
              }
            }
          }
        };

  /**
   * FP48 item 7: wrap the facade so a SUCCESSFUL render records the FP35 selection
   * provenance for the component(s) it mounted. A failed render, or a shot that
   * mounted no component, records nothing.
   */
  function withContentSelectionProvenance(base: AgentFacade): AgentFacade {
    if (recordContentComponentSelections === undefined) {
      return base;
    }
    const record = recordContentComponentSelections;
    const shotsOf = (projectId: string): Promise<readonly ShotEntity[]> =>
      createProjectCommandApi(connection).listShots({ projectId });
    return {
      ...base,
      async renderTarget(ctx, input) {
        const outcome = await base.renderTarget(ctx, input);
        if (outcome.ok) {
          const prefix = "shot:";
          if (input.targetRef.startsWith(prefix)) {
            const shotId = input.targetRef.slice(prefix.length);
            const shot = (await shotsOf(ctx.projectId)).find(
              (candidate) => candidate.id === shotId,
            );
            if (shot !== undefined) {
              record(ctx.projectId, ctx.headRevisionId, [shot]);
            }
          }
        }
        return outcome;
      },
      async exportProject(ctx) {
        if (base.exportProject === undefined) {
          throw new Error("FP48: the facade exposes no exportProject entry point.");
        }
        const outcome = await base.exportProject(ctx);
        if (outcome.ok) {
          record(ctx.projectId, ctx.headRevisionId, await shotsOf(ctx.projectId));
        }
        return outcome;
      },
    };
  }

  /**
   * FP15-FIX-01 §6 items 1/2/4: after a SUCCESSFUL `render` in `export` mode (and
   * only then), produce the bounded DERIVED review images from the published
   * artifact and attach the delivery envelope. The step never throws and never
   * changes the export outcome: a producer/delivery failure becomes a non-fatal
   * typed review-image error the dispatcher reports next to the outcome text.
   */
  function withExportReviewImages(base: AgentFacade): AgentFacade {
    const step = exportReviewImages;
    if (step === undefined) {
      return base;
    }
    const shotsOf = (projectId: string): Promise<readonly ShotEntity[]> =>
      createProjectCommandApi(connection).listShots({ projectId });
    return {
      ...base,
      async renderTarget(ctx, input) {
        const outcome = await base.renderTarget(ctx, input);
        if (
          !outcome.ok ||
          input.mode !== "export" ||
          !("receipt" in outcome) ||
          !("shotId" in outcome.receipt)
        ) {
          return outcome;
        }
        const prefix = "shot:";
        if (!input.targetRef.startsWith(prefix)) {
          return outcome;
        }
        const shotId = input.targetRef.slice(prefix.length);
        const shot = (await shotsOf(ctx.projectId)).find((candidate) => candidate.id === shotId);
        if (shot === undefined) {
          return outcome;
        }
        const attached = await step.attach(
          outcome as Parameters<typeof step.attach>[0],
          ctx.projectId,
          shot,
        );
        if (evidenceStore !== undefined && attached.reviewImages?.images !== undefined) {
          for (const image of attached.reviewImages.images) {
            if (image.evidenceRef.startsWith("sha256:")) {
              try {
                evidenceStore.retainEvidence({
                  projectId: ctx.projectId,
                  ref: image.evidenceRef,
                });
              } catch {
                // Best-effort retention: never turn a succeeded export into a failure.
              }
            }
          }
        }
        return attached;
      },
    };
  }

  // Session-level active shot cursor so standard MCP clients (which do not
  // supply `_meta.currentShotId`) can select a shot via `set_time`, `create_shot`,
  // or `update_shot` and immediately invoke `camera_move` / `transition`.
  const sessionActiveShotByProject = new Map<string, string>();
  function withSessionActiveShot(base: AgentFacade): AgentFacade {
    return {
      ...base,
      async createShot(ctx, input) {
        const res = await base.createShot(ctx, input);
        sessionActiveShotByProject.set(ctx.projectId, res.shot.id);
        return res;
      },
      async updateShot(ctx, input) {
        const res = await base.updateShot(ctx, input);
        if (input.op === "remove") {
          if (sessionActiveShotByProject.get(ctx.projectId) === input.shotId) {
            sessionActiveShotByProject.delete(ctx.projectId);
          }
        } else {
          sessionActiveShotByProject.set(ctx.projectId, input.shotId);
        }
        return res;
      },
      async setTime(ctx, input) {
        const res = await base.setTime(ctx, input);
        sessionActiveShotByProject.set(ctx.projectId, input.shotId);
        return res;
      },
    };
  }

  const composedFacade = withSessionActiveShot(
    withExportReviewImages(withContentSelectionProvenance(facade)),
  );

  let closed = false;

  /**
   * Resolve the explicit session context for one call (ACR-FACTORY-FP01-001
   * §6.1): the session is established by the host process configuration and the
   * caller's per-call `_meta`.
   *
   * A field the caller **omits** is resolved from the host configuration: an
   * omitted `_meta.projectId` uses the process workspace project and an omitted
   * `_meta.headRevisionId` adopts the current stored head. A field the caller
   * **supplies as a string but leaves empty or all-whitespace is not omitted**:
   * it is carried through verbatim so the per-call admission
   * (`assertSessionBinding` in `callTool`) rejects it as `unauthenticated`, with
   * no fallback to the workspace default and no state change. This resolver
   * holds no admission authority of its own; a missing project yields the
   * resolved project id with an empty head, which the gateway reports as
   * `project-not-found` (not `unauthenticated`).
   */
  function contextForCall(meta?: SessionMeta): TranslationContext {
    const requestedProject = typeof meta?.projectId === "string" ? meta.projectId : projectId;
    const head = getProjectHead(connection, requestedProject);
    const headRevisionId =
      typeof meta?.headRevisionId === "string" ? meta.headRevisionId : (head?.revisionId ?? "");
    const base = { projectId: requestedProject, headRevisionId };
    const shotId =
      typeof meta?.currentShotId === "string" && meta.currentShotId.length > 0
        ? meta.currentShotId
        : sessionActiveShotByProject.get(requestedProject);
    const withToken =
      typeof meta?.applicationToken === "string" && meta.applicationToken.length > 0
        ? { ...base, applicationToken: meta.applicationToken }
        : base;
    return typeof shotId === "string" && shotId.length > 0
      ? { ...withToken, currentShotId: shotId }
      : withToken;
  }

  // FP18-mcp-app-workbench-ui: the read-only Workbench projection seam and the
  // app-only Core operations. Both read/write Core through the sanctioned paths and
  // hold no authoritative View state (AI-02). The last preview hash is runtime
  // (session) state only; it is surfaced by the next projection read.
  const workbenchCommandApi = createProjectCommandApi(connection);
  let latestPreview: WorkbenchPreviewProjection | undefined;
  const workbenchSource = createCoreWorkbenchSource({
    connection,
    commandApi: workbenchCommandApi,
    registry,
    projectId,
    toolCount: () => modelVisibleTools().length,
    adapterCount: () => adapters.length,
    previewAvailable: () => previewRender !== undefined,
    latestPreview: () => latestPreview,
  });
  // M3: instantiate the local Asset Library (always available). S3 attaches the
  // project-store connection so install/activation facts persist in
  // `library_installations`, and the runtime CAS for dependency/proof bytes.
  const libraryCasStore =
    motionSceneHost !== undefined
      ? createCasByteStore(connection, motionSceneHost.casRoot)
      : undefined;
  const assetLibrary = createLocalAssetLibrary(join(dataDir, "library"), {
    connection,
    ...(libraryCasStore !== undefined
      ? {
          readCasObject: (ref: string) => {
            try {
              return libraryCasStore.readObject(ref);
            } catch {
              return null;
            }
          },
          hasCasObject: (ref: string) => {
            try {
              return libraryCasStore.statObject(ref) !== null;
            } catch {
              return false;
            }
          },
        }
      : {}),
  });
  assetLibraryHolder.assetLibrary = assetLibrary;
  seedStarterAssetLibrary(assetLibrary);
  for (const installed of assetLibrary.listInstalled()) {
    registerAssetLibraryRecipe(installed);
  }

  const workbenchDispatcher = createWorkbenchDispatcher({
    connection,
    commandApi: workbenchCommandApi,
    facade: composedFacade,
    source: workbenchSource,
    projectId,
    recordPreview: (preview) => {
      latestPreview = preview;
    },
    recordPreviewFailure: () => {
      latestPreview = undefined;
    },
    ...(motionSceneHost !== undefined ? { sceneCasRoot: motionSceneHost.casRoot } : {}),
    assetLibrary,
    ...(productionStore !== undefined ? { productionStore } : {}),
    ...(libraryCasStore !== undefined
      ? {
          readCasObject: (ref: string) => {
            try {
              return libraryCasStore.readObject(ref);
            } catch {
              return null;
            }
          },
          hasCasObject: (ref: string) => {
            try {
              return libraryCasStore.statObject(ref) !== null;
            } catch {
              return false;
            }
          },
        }
      : {}),
    onLibraryItemInstalled: registerAssetLibraryRecipe,
  });

  const dispatcher = new JsonRpcDispatcher({
    facade: composedFacade,
    contextForCall,
    serverInfo: config.serverInfo ?? DEFAULT_SERVER_INFO,
    ...(reviewImages !== undefined ? { reviewImages } : {}),
    // The app-only operations route over this SAME channel; they are not tools, so the
    // model-visible surface is unchanged (AI-04).
    appOnly: workbenchDispatcher,
    workbenchResource: async () => {
      const snapshot = await workbenchSource.read(projectId);
      const doc = buildDirectorResourceDocument({
        nonce: randomUUID(),
        projection: snapshot,
      });
      return {
        uri: WORKBENCH_RESOURCE_URI,
        mimeType: MCP_APP_HTML_MIME_TYPE,
        text: doc.html,
        csp: doc.csp,
      };
    },
  });

  // FP18-mcp-app-workbench-ui: assemble the read-only Workbench View bound to the ONE
  // JSON-RPC entry (AI-03). The projection source re-reads Core on every refresh; the
  // View holds no authoritative state (AI-02), and no model-visible tool is added.
  const workbench: WorkbenchAssembly = assembleWorkbenchView({
    dispatcher,
    toolVocabulary: TOOL_NAMES,
    nonce: randomUUID(),
  });

  function status(): McpServerRuntimeStatus {
    return {
      projectId,
      binding,
      toolCount: modelVisibleTools().length,
      adapterCount: adapters.length,
      effectModuleCount: effectModules.length,
      supportMatrix,
      hasRenderStep: renderStep !== undefined,
      hasExportInvoker: true,
      // FP05: the production default is now a real kinocut-backed probe, so a
      // probe is always present (an injected one still wins).
      hasArtifactProbe: true,
      // FP16: preview never runs the export path, so its wired status is reported here.
      hasPreviewRender: previewRender !== undefined,
      // FP18: the single-iframe Workbench View is assembled into the production server.
      hasWorkbench: true,
      refusedSampleCapabilities,
      // N07 Repair is a stateless `@motion/core` module (no constructor), so it
      // is wired by reachability: the assembled process resolves its API through
      // the same Core surface the facade uses. N10-03 consumes it directly.
      hasRepairApi:
        typeof generateRepairProposal === "function" &&
        typeof runBoundedRepairLoop === "function" &&
        typeof rollback === "function",
      closed,
    };
  }

  return {
    projectId,
    binding,
    assetLibrary,
    ...(productionStore !== undefined ? { productionStore } : {}),
    facade: composedFacade,
    dispatcher,
    workbench,
    status,
    async close() {
      if (closed) {
        return;
      }
      closed = true;
      connection.close();
    },
  };
}
