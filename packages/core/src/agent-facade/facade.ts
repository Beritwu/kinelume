// CORE-AGENT-FACADE-01 �?the Core Agent Facade implementation.
//
// This is the single Core-side seam the Gateway calls (ACR-002 ruling point 4).
// It owns every piece of business truth the frozen tool surface needs but the
// Gateway may not compute:
//
//   * `createShot`   �?mints the Shot id, derives `startFrame`, resolves the
//                      renderer through N05-03, defaults `acceptance`, writes via
//                      N02-06 and advances the head with `commitRevisionIfHead`.
//   * `updateShot`   �?patch or (op="remove") the real N02-06 `removeShot`
//                      extension.
//   * `listShots`    �?the N02-06 `listShots` read query, guarded by the same
//                      canonical-head check as the writes (ACR-FACTORY-FP01-001
//                      §6.1/§6.2: a stale session never reads current state).
//   * `readSessionHead` �?the canonical head pointer read the gateway admission
//                      check compares a claimed head against (same ACR).
//   * `renderTarget` �?N05-03 selection + adapter injection + N05-05 export.
//   * `validateTarget`�?artifact probing + expectedSpec/facts + N06-02 gate.
//   * `cameraMove`/`transition` �?N03-04 resolution + N02-06 write.
//   * `findRecipe`   �?N03-05 retrieval.
//   * `setTime`      �?a U-layer session cursor, never a Core Command.
//
// Boundary: `@motion/core` must not import a concrete renderer/export package
// (ARCHITECTURE.md §9 rule B). Adapters and the N05-04 export seam are injected
// through {@link AgentFacadeConfig}; this module only ever sees the N05-01
// `RendererAdapter` interface and the structural `ExportInvoker` type.
import { existsSync, readFileSync } from "node:fs";
import { createDiagnostic } from "@motion/browser-runtime/diagnostic";
import { resolveSceneMedia } from "../motion-scene/media-assets.js";
import { prepareClipAudio } from "../motion-scene/audio-clips.js";
import {
  appendSceneJournalEntry,
  assertRendererDocumentAdmitted,
  bindShotScene,
  computeContentHash,
  computeRevisionId,
  computeSnapshotHash,
  createCasByteStore,
  getAudioDocumentRef,
  getCaptionTrackRef,
  getEdgesTo,
  getProjectHead,
  getRevision,
  insertRevision,
  isCasHash,
  putAudioDocument,
  putCaptionTrack,
  readSceneAiBase,
  readSceneShotState,
  readShotSceneBindings,
  sha256Prefixed,
  upsertProjectHead,
  upsertSceneAiBase,
  upsertSceneShotState,
  type ProductionRetentionEntry,
  type ProjectSnapshot,
  type ProjectStoreConnection,
} from "@motion/project-store";
import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import { rm } from "node:fs/promises";
import {
  getPrimitive,
  listPrimitiveIds,
  registerBuiltinPrimitives,
  resolveFrameRange,
  validateFrameRangeAgainstShot,
} from "@motion/capability-runtime";
import { listPatternIds, registerBuiltinPatterns } from "@motion/capability-runtime/patterns";
import {
  findRecipe,
  listRecipeIds,
  registerBuiltinRecipes,
} from "@motion/capability-runtime/recipes";
import {
  createCapabilityResolver,
  type CapabilityInvocation,
  type ResolutionResult,
} from "@motion/capability-runtime/resolution";
import {
  evaluateCaptionDelivery,
  evaluateDeliveryContainer,
  registerCaptionGateRun,
  registerDeliveryGateRun,
  type CheckConfidence,
  type CheckGate,
  type CheckLayerTag,
  type CheckRegistryEntry,
  type DeliveryGateResult,
  type DeliveryGateRun,
  type FrameRate,
  type GateDiagnostic,
} from "@motion/verifier";

import { createProjectCommandApi } from "../commands/index.js";
import {
  CommandValidationError,
  ProjectNotFoundError,
  StaleRevisionError,
} from "../commands/errors.js";
import { readCommittedProject, readProjectEntity, readShotEntity } from "../commands/read-model.js";
import { assertPatchKeys, executeUpdateShotBody } from "../commands/update-shot.js";
import { carrySceneBindings } from "../motion-scene/carry-forward.js";
import { getCommandLock } from "../serialize-lock.js";
import type {
  AcceptanceRefEntity,
  CapabilityInvocationEntity,
  Composition,
  ProjectEntity,
  RendererBindingEntity,
  ShotEntity,
} from "../commands/types.js";
import {
  LIBRARY_P0_READY_KINDS,
  applyLibraryPlanIfHead,
  isLibraryEnvelopeV2,
  type AnyLibraryPublicationEnvelope,
  type LibraryInstallRecord,
  type LibraryInstallStatus,
  type LibraryItemPin,
  type LibraryParameterSlot,
  type LibraryScope,
  type LibraryViewerScope,
  type LocalAssetLibrary,
} from "../library/index.js";
import {
  UnsupportedCapabilityBindingError,
  createEffectModuleRegistry,
  resolveCapabilityEffects,
} from "../capability-effect/index.js";
import {
  CONTENT_COMPONENT_VERSION,
  VCG_COMPONENT_VERSION,
  isContentComponentId,
  isVcgComponentId,
  validateContentComponentParams,
  validateVcgComponentParams,
} from "../frame-component/index.js";
import type { AtomicExportOptions, ExportFailure } from "../export-orchestration/index.js";
import {
  performAtomicExport,
  readExportReceipt,
  readStructuredErrorCode,
} from "../export-orchestration/index.js";
import type {
  AudioDeliveryRequest,
  CaptionDeliveryRequest,
} from "../export-orchestration/contract.js";
import {
  NARRATION_DELIVERY_CAPABILITY_IDS,
  NarrationDeliveryError,
  deriveNarrationDelivery,
  isNarrationCapabilityId,
  narrationSegmentsOf,
  validateNarrationCapabilityPatch,
  type NarrationDeliveryPort,
  type ResolvedNarrationSegment,
} from "../narration-delivery/index.js";
import {
  MOTION_SCENE_CAPABILITY_ID,
  MOTION_SCENE_CAPABILITY_VERSION,
  MOTION_SCENE_EFFECT_PROP,
  MotionSceneDeliveryError,
  MotionSceneError,
  canonicalizeSceneJson,
  isSceneReferenceLike,
  validateMotionSceneValue,
  validateSceneMarker,
  validateSceneReference,
  type MotionScene,
  type SceneMarker,
} from "../motion-scene/index.js";
import {
  bumpEpochs,
  diffScene,
  epochKey,
  initialEpochs,
  threeWayMerge,
  type Epochs,
  type Rec,
} from "../scene-studio/index.js";
import { TtsError as ImportedTtsError } from "../tts/errors.js";
import { exportProject as exportProjectAssembly } from "../sequence/index.js";
import { normalizeSequence } from "../sequence/index.js";
import { runManagedProduction } from "../production-lifecycle/index.js";
import { prepareProceduralSfxAudio, shotHasProceduralSfx } from "../sfx/delivery.js";
import { DEFAULT_PREVIEW_MODE } from "../renderer-adapter/index.js";
import {
  PREVIEW_ARTIFACT_CLASS,
  PreviewSessionError,
  discardPreviewSession,
  runPreviewSession,
  type PreviewFrame,
  type PreviewOutcome,
} from "../preview-session/index.js";
import {
  selectRenderer,
  type CapabilityRendererOverride,
  type RendererDerivedInputs,
  type RendererRequirement,
} from "../renderer-selection/index.js";
import type {
  AgentFacade,
  AgentFacadeConfig,
  AssetGapAction,
  AssetGapKind,
  AssetGapTicket,
  DeliverySpecPolicy,
  LibraryRecipeCandidate,
  MeasuredShotCheck,
  RenderToolInput,
  SessionContext,
} from "./contract.js";
import {
  CapabilityRejectedError,
  CapabilityFamilyUnavailableError,
  FacadeTargetNotFoundError,
  RendererUnavailableError,
  TargetRefError,
  UnsupportedFacadeInputError,
} from "./errors.js";
import { assertSingleInstanceFamilies, replaceFamilyInvocation } from "./capability-families.js";
import { resolveTargetRef } from "./target-ref.js";
import type { ProjectCommandName } from "../commands/errors.js";

/** Core's deterministic default requirement when a shot carries no signal. */
const DEFAULT_RENDERER_REQUIREMENT: RendererRequirement = { assetForm: "procedural-2d" };

const DEFAULT_VIDEO_CODEC = "h264";

/** The N03-02 primitive family ids the B-group tools map onto. */
const CAMERA_MOVE_CAPABILITY_ID = "camera.move";
const TRANSITION_CAPABILITY_ID = "transition";

/* ------------------------------------------------- FP48 content-layer wiring */

/** The capability-id prefixes that mark visual display-layer invocations (`FP48` + `ACR-HOST-COMPOSITE-001`). */
const CONTENT_CAPABILITY_PREFIX = "content.";
const VCG_CAPABILITY_PREFIX = "vcg.";
/** The most content/vcg layers one shot may carry (FP48 node §6 item 2). */
const MAX_CONTENT_LAYERS_PER_SHOT = 16;
/** Serialized content-params byte ceiling (FP48 node §6 item 2; S0 bound). */
const MAX_CONTENT_PARAMS_BYTES = 8 * 1024 * 1024;
/** The typed refusal code for a content shot bound to a non-host document. */
const CONTENT_HOST_DOCUMENT_REQUIRED = "content-host-document-required";

/** True when a capability id names a display-content or `vcg.*` layer family. */
function isContentCapabilityId(capabilityId: string): boolean {
  return (
    capabilityId.startsWith(CONTENT_CAPABILITY_PREFIX) ||
    capabilityId.startsWith(VCG_CAPABILITY_PREFIX)
  );
}

/**
 * FP48 + ACR-HOST-COMPOSITE-001: validate every `content.*` and `vcg.*` invocation
 * in a `patch.capability` BEFORE the write. A well-formed patch writes nothing on
 * refusal (the caller throws a {@link CommandValidationError} of JSON-pointer
 * paths). A non-content capability id is left untouched.
 */
function validateContentCapabilityPatch(
  allowList: ReadonlySet<string> | undefined,
  capability: readonly CapabilityInvocationEntity[] | undefined,
  shotDurationFrames: number,
): void {
  if (capability === undefined) {
    return;
  }
  const paths: string[] = [];
  let layerCount = 0;
  let contentBytes = 0;
  capability.forEach((invocation, index) => {
    if (!isContentCapabilityId(invocation.capabilityId)) {
      return;
    }
    layerCount += 1;
    const base = `/capability/${index}`;
    const isVcg = invocation.capabilityId.startsWith(VCG_CAPABILITY_PREFIX);
    const knownComponent = isVcg
      ? isVcgComponentId(invocation.capabilityId)
      : isContentComponentId(invocation.capabilityId);
    if (!knownComponent) {
      paths.push(
        `${base}/capabilityId: CONTENT_PARAM_UNKNOWN_COMPONENT: ` +
          `${JSON.stringify(invocation.capabilityId)} is not a registered content/vcg component`,
      );
      return;
    }
    if (allowList === undefined || !allowList.has(invocation.capabilityId)) {
      paths.push(
        `${base}/capabilityId: CONTENT_PARAM_UNKNOWN_COMPONENT: content component ` +
          `${JSON.stringify(invocation.capabilityId)} is not installed at this root`,
      );
      return;
    }
    const expectedVersion = isVcg ? VCG_COMPONENT_VERSION : CONTENT_COMPONENT_VERSION;
    if (invocation.version !== expectedVersion) {
      paths.push(
        `${base}/version: CONTENT_PARAM_UNKNOWN_COMPONENT: content component version must be ` +
          `${JSON.stringify(expectedVersion)}, got ${JSON.stringify(invocation.version)}`,
      );
    }
    const validation = isVcg
      ? validateVcgComponentParams(invocation.capabilityId, invocation.params)
      : validateContentComponentParams(invocation.capabilityId, invocation.params);
    for (const issue of validation.issues) {
      paths.push(`${base}/${issue.path}: ${issue.code}: ${issue.message}`);
    }
    const time = invocation.time;
    if (time !== undefined) {
      const atFrame = time.atFrame;
      const duration = time.durationInFrames;
      if (typeof atFrame !== "number" || !Number.isInteger(atFrame) || atFrame < 0) {
        paths.push(
          `${base}/time/atFrame: CONTENT_PARAM_OUT_OF_RANGE: atFrame must be a non-negative integer`,
        );
      } else if (
        duration !== undefined &&
        (typeof duration !== "number" ||
          !Number.isInteger(duration) ||
          duration < 1 ||
          atFrame + duration > shotDurationFrames)
      ) {
        paths.push(
          `${base}/time/durationInFrames: CONTENT_PARAM_OUT_OF_RANGE: window ` +
            `[${atFrame}, ${atFrame + (typeof duration === "number" ? duration : 0)}] is outside the ` +
            `shot's ${shotDurationFrames} frames`,
        );
      }
    }
    contentBytes += new TextEncoder().encode(JSON.stringify(invocation.params ?? {})).length;
  });
  if (layerCount > MAX_CONTENT_LAYERS_PER_SHOT) {
    paths.push(
      `/capability: CONTENT_PARAM_TOO_MANY: ${layerCount} content layers exceed the ` +
        `${MAX_CONTENT_LAYERS_PER_SHOT} layer cap`,
    );
  }
  if (contentBytes > MAX_CONTENT_PARAMS_BYTES) {
    paths.push(
      `/capability: CONTENT_PARAM_TEXT_TOO_LONG: serialized content params ${contentBytes} bytes ` +
        `exceed the ${MAX_CONTENT_PARAMS_BYTES} byte cap`,
    );
  }
  if (paths.length > 0) {
    throw new CommandValidationError("updateShot", paths);
  }
}

/** Map a measurement check verdict to the FP07 confidence vocabulary. */
function measuredConfidence(verdict: "pass" | "fail" | "n/a"): CheckConfidence {
  return verdict === "pass" ? "clean" : verdict === "fail" ? "suspect" : "n/a";
}

const CHECK_LAYER_TAG_VALUES: readonly CheckLayerTag[] = [
  "delivery-container",
  "motion",
  "perceptual",
  "semantic",
];

/**
 * FP48 item 9: turn one FP12 measurement verdict into an advisory registry
 * entry. An `n/a` verdict maps to `confidence: "n/a"` �?an UNMEASURED check is
 * never reported as a pass (FP12 §6 item 3).
 */
function measuredCheckToEntry(
  check: MeasuredShotCheck,
  evidenceRef: CheckRegistryEntry["evidence-ref"],
): CheckRegistryEntry {
  const layerTag: CheckLayerTag = CHECK_LAYER_TAG_VALUES.includes(check.layerTag as CheckLayerTag)
    ? (check.layerTag as CheckLayerTag)
    : "delivery-container";
  return {
    id: check.checkId,
    "layer-tag": layerTag,
    measurement: "program",
    gate: "advisory",
    confidence: measuredConfidence(check.verdict),
    "evidence-ref": {
      casRef: evidenceRef.casRef,
      ...(check.reason !== undefined ? { note: check.reason } : {}),
    },
  };
}

/**
 * Raised when the FP12 measurement port reports facts about an artifact other
 * than the one the probe resolved. FP51: a mismatch is a typed failure, never a
 * silently measured different file.
 */
export class MeasurementArtifactMismatchError extends Error {
  public readonly code = "measurement-artifact-mismatch";
  public readonly probedRef: string;
  public readonly measuredRef: string;

  public constructor(probedRef: string, measuredRef: string) {
    super(
      `measurement port read artifact ${JSON.stringify(measuredRef)} but the probe ` +
        `resolved ${JSON.stringify(probedRef)}; refusing to report facts from a different file.`,
    );
    this.name = "MeasurementArtifactMismatchError";
    this.probedRef = probedRef;
    this.measuredRef = measuredRef;
  }
}

/** FP51-FIX-01 part A: why an `artifact:` target's producing shot is unresolved. */
export type ArtifactProducerUnresolvedReason =
  | "no-receipt"
  | "no-producing-shot"
  | "multiple-producing-shots"
  | "revision-missing"
  | "foreign-project"
  | "shot-not-in-revision"
  | "conflicting-specs";

/**
 * FP51-FIX-01 part A: an `artifact:` target is judged against the shot that
 * produced it, resolved through the export receipt. When that resolution is
 * impossible the target is refused with this typed error; it is NEVER judged
 * against the project's default composition.
 */
export class ArtifactProducerUnresolvedError extends Error {
  public readonly code = "artifact-producer-unresolved";
  public readonly artifactRef: string;
  public readonly reason: ArtifactProducerUnresolvedReason;

  public constructor(artifactRef: string, reason: ArtifactProducerUnresolvedReason) {
    super(
      `validate: the producing shot of artifact ${JSON.stringify(artifactRef)} could not be ` +
        `resolved (${reason}); refusing to judge it against the project default composition.`,
    );
    this.name = "ArtifactProducerUnresolvedError";
    this.artifactRef = artifactRef;
    this.reason = reason;
  }
}

/** Normalize `artifact:<hash>` to the `sha256:<64 hex>` final-artifact node id. */
function normalizedFinalArtifactId(artifactRef: string): string | null {
  const hex = artifactRef.startsWith("sha256:") ? artifactRef.slice("sha256:".length) : artifactRef;
  return /^[0-9a-f]{64}$/.test(hex) ? `sha256:${hex}` : null;
}

/** A snapshot's shot facts needed by an `artifact:` target's expected spec. */
interface SnapshotProducingShot {
  readonly shot: ShotEntity;
  readonly compositionKey: string;
}

/**
 * FP51-FIX-01 part A: resolve the one shot that produced a final artifact from
 * the persisted export receipt. Every distinct `shot -> render_job` edge is
 * collected (never just the first), the publication revision must exist in this
 * session project and carry the shot, and a single duration/composition is
 * required. Any ambiguity is a typed refusal, never a fallback.
 */
function resolveArtifactProducer(
  connection: ProjectStoreConnection,
  projectId: string,
  artifactRef: string,
): { readonly shot: ShotEntity; readonly revisionId: string } {
  const finalArtifactId = normalizedFinalArtifactId(artifactRef);
  if (finalArtifactId === null) {
    throw new ArtifactProducerUnresolvedError(artifactRef, "no-receipt");
  }
  const trace = readExportReceipt(connection, finalArtifactId);
  if (trace.edges.length === 0) {
    throw new ArtifactProducerUnresolvedError(artifactRef, "no-receipt");
  }

  const shotEdges = trace.edges.filter(
    (edge) => edge.fromNodeKind === "shot" && edge.toNodeKind === "render_job",
  );
  const shotIds = [...new Set(shotEdges.map((edge) => edge.fromNodeId))];
  if (shotIds.length === 0) {
    throw new ArtifactProducerUnresolvedError(artifactRef, "no-producing-shot");
  }
  if (shotIds.length > 1) {
    throw new ArtifactProducerUnresolvedError(artifactRef, "multiple-producing-shots");
  }
  const shotId = shotIds[0] as string;

  const producing: SnapshotProducingShot[] = [];
  const revisionIds = [...new Set(shotEdges.map((edge) => edge.revisionId))];
  for (const revisionId of revisionIds) {
    const revision = getRevision(connection, revisionId);
    if (revision === null) {
      throw new ArtifactProducerUnresolvedError(artifactRef, "revision-missing");
    }
    if (revision.projectId !== projectId) {
      throw new ArtifactProducerUnresolvedError(artifactRef, "foreign-project");
    }
    const snapshot = revision.snapshot as {
      readonly composition?: unknown;
      readonly shots?: unknown;
    };
    const shots = Array.isArray(snapshot.shots) ? snapshot.shots : [];
    const shot = shots.find(
      (candidate): candidate is ShotEntity =>
        typeof candidate === "object" &&
        candidate !== null &&
        (candidate as { readonly id?: unknown }).id === shotId,
    );
    if (shot === undefined) {
      throw new ArtifactProducerUnresolvedError(artifactRef, "shot-not-in-revision");
    }
    producing.push({
      shot,
      compositionKey: JSON.stringify(snapshot.composition ?? null),
    });
  }

  const specKeys = new Set(
    producing.map((entry) => `${entry.shot.time.durationInFrames}|${entry.compositionKey}`),
  );
  if (specKeys.size > 1) {
    throw new ArtifactProducerUnresolvedError(artifactRef, "conflicting-specs");
  }
  const first = producing[0] as SnapshotProducingShot;
  const firstRevisionId = revisionIds[0] as string;
  return { shot: first.shot, revisionId: firstRevisionId };
}

/**
 * FP51 item 3: one entry per check id. A measured failure wins over `check`,
 * then `clean`; `n/a` loses to any measured entry and two `n/a` entries stay one.
 * FP51-FIX-01 part B: between two `n/a` entries the one carrying a reason note
 * wins, so an unavailable measurement's reason is never dropped by the probe's
 * unreasoned `n/a`.
 * Probe entries come first so a tie keeps the probe's own entry. This function
 * only merges entries; the aggregate `verdict`/`blockedBy` are judged again after
 * the merge by `rejudgeVerdictAfterMeasurement` (FP51-FIX-02 part V).
 */
function mergeEntriesByCheckId(
  probeEntries: readonly CheckRegistryEntry[],
  measuredEntries: readonly CheckRegistryEntry[],
): readonly CheckRegistryEntry[] {
  const rank = (entry: CheckRegistryEntry): number =>
    entry.confidence === "suspect"
      ? 4
      : entry.confidence === "check"
        ? 3
        : entry.confidence === "clean"
          ? 2
          : entry["evidence-ref"]?.note !== undefined
            ? 1
            : 0;
  const merged = new Map<string, CheckRegistryEntry>();
  for (const entry of [...probeEntries, ...measuredEntries]) {
    const existing = merged.get(entry.id);
    const preferMeasuredNa =
      existing !== undefined &&
      entry.confidence === "n/a" &&
      existing.confidence === "n/a" &&
      rank(entry) === rank(existing);
    if (existing === undefined || rank(entry) > rank(existing) || preferMeasuredNa) {
      merged.set(entry.id, entry);
    }
  }
  return [...merged.values()];
}

/**
 * Split an entry's evidence note into a gate diagnostic. Probe notes read
 * `<id> <CODE>: <message>`, measurement notes read `<CODE>: <message>`. A note that
 * does not follow either form is carried over verbatim under a neutral code; an
 * entry without a note says so. Nothing is invented beyond what the entry holds.
 */
function diagnosticFromEntry(entry: CheckRegistryEntry): GateDiagnostic {
  const note = entry["evidence-ref"]?.note;
  if (note === undefined) {
    return {
      code: "MEASURED_NO_NOTE",
      message: `${entry.confidence}: the measurement gave no reason note`,
    };
  }
  const match = /^(?:[^\s:]+ )?([A-Z][A-Z0-9_]+): ([\s\S]+)$/.exec(note);
  return match === null
    ? { code: "MEASURED_NOTE", message: note }
    : { code: match[1] as string, message: match[2] as string };
}

/**
 * FP51-FIX-02 (ACR-FACTORY-FP51-FIX-02-001 option A): the per-check verdict of a
 * `results` row whose entry came from the merge. Same rule as the probe's: only a
 * `suspect` on a check whose delivery gate is fail-closed fails, `n/a` is
 * not-applicable, anything else passes. Advisory checks never fail (AI-15).
 */
function mergedRowVerdict(
  gate: CheckGate,
  confidence: CheckConfidence,
): DeliveryGateResult["verdict"] {
  if (confidence === "n/a") {
    return "not-applicable";
  }
  return confidence === "suspect" && gate === "fail-closed" ? "fail" : "pass";
}

/**
 * FP51-FIX-02 option A: after the caption and measurement merge, rebuild each
 * `results` row for a check id that `entries` carries from the merged real entry,
 * so both arrays agree. A row whose merged winner is the probe's own entry is
 * returned unchanged. Rows keep their fields and the D-check row set; the
 * diagnostic comes from the winning entry's own note and `errorClass` is never
 * invented. `n/a` and `suspect` are never promoted to `clean`.
 */
export function alignResultsWithEntries(
  results: readonly DeliveryGateResult[],
  mergedEntries: readonly CheckRegistryEntry[],
): readonly DeliveryGateResult[] {
  const byId = new Map(mergedEntries.map((entry) => [entry.id, entry]));
  return Object.freeze(
    results.map((row): DeliveryGateResult => {
      const winner = byId.get(row.checkId);
      if (winner === undefined || winner === row.entry) {
        return row;
      }
      return Object.freeze({
        checkId: row.checkId,
        entry: winner,
        verdict: mergedRowVerdict(row.entry.gate, winner.confidence),
        confidence: winner.confidence,
        diagnostic: diagnosticFromEntry(winner),
      });
    }),
  );
}

/**
 * FP51-FIX-02 part V (ACR-FACTORY-FP51-FIX-02-001 section 6, V1 to V4): judge the
 * aggregate `verdict` and `blockedBy` again once the measurements are merged, so a
 * fail-closed check that is measured after the probe cannot be ignored.
 *
 * Same function the probe run uses: a check blocks only when the delivery gate
 * declared it fail-closed (the gate of the PRE-merge row, never the advisory gate
 * a measurement entry carries) and its merged value is a failure. Advisory
 * checks and `n/a` never change the outcome. The earlier `blockedBy` (probe and
 * caption ids) is kept in order; the rule only appends newly failing ids, so a
 * run that was blocked stays blocked.
 */
export function rejudgeVerdictAfterMeasurement(
  before: Pick<DeliveryGateRun, "results" | "verdict" | "blockedBy">,
  alignedResults: readonly DeliveryGateResult[],
): Pick<DeliveryGateRun, "verdict" | "blockedBy"> {
  const gateById = new Map(before.results.map((row) => [row.checkId, row.entry.gate]));
  const alreadyBlocked = new Set<string>(before.blockedBy);
  const newlyBlocked = alignedResults
    .filter(
      (row) =>
        row.verdict === "fail" &&
        gateById.get(row.checkId) === "fail-closed" &&
        !alreadyBlocked.has(row.checkId),
    )
    .map((row) => row.checkId);
  const blockedBy = [...before.blockedBy, ...newlyBlocked];
  return {
    verdict: before.verdict === "fail" || newlyBlocked.length > 0 ? "fail" : "pass",
    blockedBy: Object.freeze(blockedBy),
  };
}

/**
 * FP07 (ACR-FACTORY-FP07-001 §6 item 2): a fail-closed `renderTarget` refusal for
 * an unsupported capability × binding pair. The refusal names the pair through
 * {@link UnsupportedCapabilityBindingError} and is returned BEFORE any frame is
 * rendered (the effect seam resolves the Shot's invocations above the render).
 */
function capabilityEffectRefusal(
  error: UnsupportedCapabilityBindingError | MotionSceneDeliveryError,
): ExportFailure {
  return {
    ok: false,
    stage: "selection",
    reason: error.code,
    diagnostics: [
      createDiagnostic({
        phase: "encode",
        severity: "error",
        code: error.code,
        message: error.message,
      }),
    ],
  };
}

/**
 * Ensure the N03 built-in self-check families/recipes exist. Registration is
 * fail-closed and non-idempotent, so it is guarded by a live-registry check.
 */
function ensureBuiltinCapabilities(): void {
  if (listPrimitiveIds().length === 0) {
    registerBuiltinPrimitives();
  }
  if (listPatternIds().length === 0) {
    registerBuiltinPatterns();
  }
  if (listRecipeIds().length === 0) {
    registerBuiltinRecipes();
  }
}

function documentKindForRenderer(rendererId: string): string {
  return rendererId === "remotion" ? "remotion-composition" : "canvas-scene";
}

function gcd(left: number, right: number): number {
  let a = Math.abs(left);
  let b = Math.abs(right);
  while (b !== 0) {
    const next = a % b;
    a = b;
    b = next;
  }
  return a === 0 ? 1 : a;
}

/** Convert a numeric fps into the exact rational the delivery spec uses. */
function toFrameRate(fps: number): FrameRate {
  if (Number.isInteger(fps)) {
    return { numerator: fps, denominator: 1 };
  }
  const scaled = Math.round(fps * 1000);
  const divisor = gcd(scaled, 1000);
  return { numerator: scaled / divisor, denominator: 1000 / divisor };
}

/** The default delivery-spec policy: derive the target from composition truth. */
function makeDefaultDeliverySpec(videoCodec: string): DeliverySpecPolicy {
  return (context) => {
    // FP49 item 9: a shot that declares narration MUST deliver an audio stream, so
    // D5 fails a narrated artifact with no audio; a shot with no narration keeps
    // the video-only policy (`required: false`).
    const narrated =
      context.shot !== null &&
      (context.shot.capability ?? []).some((invocation) =>
        isNarrationCapabilityId(invocation.capabilityId),
      );
    return {
      width: context.composition.width,
      height: context.composition.height,
      frameRate: toFrameRate(context.composition.fps),
      frameCount: context.durationInFrames,
      video: { codec: videoCodec },
      audio: narrated ? { required: true, expectedTrackCount: 1 } : { required: false },
      durationSeconds: context.durationInFrames / context.composition.fps,
    };
  };
}

/** Mint the next deterministic `shot-<n>` id for a project (Core-side identity). */
function mintShotId(projectId: string, shots: readonly ShotEntity[]): string {
  const prefix = `${projectId}:shot-`;
  let max = 0;
  for (const shot of shots) {
    if (!shot.id.startsWith(prefix)) {
      continue;
    }
    const suffix = Number(shot.id.slice(prefix.length));
    if (Number.isSafeInteger(suffix) && suffix > max) {
      max = suffix;
    }
  }
  return `${prefix}${max + 1}`;
}

/** Derive a new shot's `startFrame` from the shots it is placed after. */
function deriveStartFrame(shots: readonly ShotEntity[], order: number): number {
  return shots
    .filter((shot) => shot.order < order)
    .reduce((sum, shot) => sum + shot.time.durationInFrames, 0);
}

/* ------------------------------------------------ S4 scope-aware retrieval */

const P0_READY_KINDS: ReadonlySet<string> = new Set(LIBRARY_P0_READY_KINDS);

/** Larger = more specific; -1 = not visible to this viewer. */
function scopeRank(scope: LibraryScope, viewer: LibraryViewerScope): number {
  if (scope.kind === "global") return 0;
  if (scope.kind === "workspace") {
    return viewer.workspaceId !== undefined && viewer.workspaceId === scope.workspaceId ? 1 : -1;
  }
  return viewer.projectId !== undefined && viewer.projectId === scope.projectId ? 2 : -1;
}

/** The most specific scope-visible install record for one pin, if any. */
function selectInstallRecord(
  library: LocalAssetLibrary,
  pin: LibraryItemPin,
  viewer: LibraryViewerScope,
): LibraryInstallRecord | undefined {
  let best: { record: LibraryInstallRecord; rank: number } | undefined;
  for (const record of library.listInstallRecords({ pin })) {
    const rank = scopeRank(record.scope, viewer);
    if (rank < 0) continue;
    if (best === undefined || rank > best.rank) best = { record, rank };
  }
  return best?.record;
}

/** Honest status projection: only a `ready` record is really usable. */
function candidateStatus(record: LibraryInstallRecord | undefined): {
  readonly status: LibraryRecipeCandidate["status"];
  readonly installStatus?: LibraryInstallStatus;
} {
  if (record === undefined) return { status: "missing-dependency" };
  switch (record.status) {
    case "ready":
      return { status: "ready", installStatus: record.status };
    case "review-pending":
      return { status: "review-pending", installStatus: record.status };
    case "incompatible":
      return { status: "incompatible", installStatus: record.status };
    default:
      return { status: "missing-dependency", installStatus: record.status };
  }
}

/** The declared parameter schema + default values of one envelope. */
function parameterFactsOf(envelope: AnyLibraryPublicationEnvelope): {
  readonly parameters: readonly LibraryParameterSlot[];
  readonly defaults: Readonly<Record<string, unknown>>;
} {
  if (isLibraryEnvelopeV2(envelope)) {
    const parameters = envelope.payload.parameters;
    const defaults: Record<string, unknown> = {};
    for (const slot of parameters) {
      if (slot.defaultValue !== undefined) defaults[slot.name] = slot.defaultValue;
    }
    return { parameters, defaults: Object.freeze(defaults) };
  }
  return {
    parameters: [],
    defaults: Object.freeze({ ...envelope.payload.defaultParams }),
  };
}

/** Build the typed, scope-visible library candidates for a `find_recipe` query. */
function libraryCandidatesFor(
  library: LocalAssetLibrary,
  viewer: LibraryViewerScope,
  query: string,
): readonly LibraryRecipeCandidate[] {
  const q = query.trim();
  const catalog = library.listCatalog({
    viewerScope: viewer,
    ...(q.length > 0 ? { query: q } : {}),
  });
  return Object.freeze(
    catalog.map((envelope) => {
      const facts = parameterFactsOf(envelope);
      const status = candidateStatus(selectInstallRecord(library, envelope.pin, viewer));
      const libraryItem = {
        pin: envelope.pin,
        parameters: facts.defaults,
        mode: "append" as const,
        ...(envelope.kind === "style-pack" ? { template: "starter" as const } : {}),
      };
      return {
        pin: envelope.pin,
        kind: envelope.kind,
        title: envelope.title,
        description: envelope.description,
        ...status,
        parameters: facts.parameters,
        defaults: facts.defaults,
        usage: {
          tool: "update_shot" as const,
          arguments: {
            shotId: "<shotId>",
            op: "patch" as const,
            patch: { libraryItem },
          },
        },
      } satisfies LibraryRecipeCandidate;
    }),
  );
}

/** The typed capability gap produced when nothing usable matches. */
function buildAssetGap(
  candidates: readonly LibraryRecipeCandidate[],
  requestedQuery: string,
): AssetGapTicket {
  let gapKind: AssetGapKind = "missing-asset";
  if (candidates.length > 0) {
    if (candidates.some((candidate) => candidate.status === "incompatible")) {
      gapKind = "incompatible-runtime";
    } else if (candidates.some((candidate) => candidate.status === "missing-dependency")) {
      gapKind = "missing-dependency";
    } else if (candidates.some((candidate) => !P0_READY_KINDS.has(candidate.kind))) {
      gapKind = "unsupported-feature";
    }
  }
  let action: AssetGapAction = "escalate-to-director-model";
  switch (gapKind as AssetGapKind) {
    case "missing-dependency":
      action = "install-dependency";
      break;
    case "incompatible-runtime":
      action = "upgrade-runtime";
      break;
    case "unsupported-feature":
      action = "controlled-source-adaptation";
      break;
    case "needs-native-adapter":
      // Reachable once a native-adaptation diagnosis exists; kept explicit so a
      // future classifier cannot silently fall back to "escalate".
      action = "controlled-source-adaptation";
      break;
    default:
      action = "escalate-to-director-model";
  }
  return {
    status: "asset-gap-detected",
    gapKind,
    requestedQuery,
    recommendedAction: action,
    requiredCapability: {
      acceptedFormats: [
        "LibraryPublicationEnvelope V2 (recipe | style-pack | media)",
        "LibraryPublicationEnvelope V1 (single capabilityId + defaultParams)",
      ],
    },
    referenceResources: candidates.map((candidate) => candidate.pin.id),
    acceptanceInputs: ["same shot dimensions/fps as the target composition"],
  };
}

export function createAgentFacade(config: AgentFacadeConfig): AgentFacade {
  const connection: ProjectStoreConnection = config.connection;
  const commandApi = config.commandApi ?? createProjectCommandApi(connection);
  const adapters = config.adapters ?? [];
  const defaultRequirement = config.defaultRendererRequirement ?? DEFAULT_RENDERER_REQUIREMENT;
  const defaultAcceptance: readonly AcceptanceRefEntity[] = config.defaultAcceptance ?? [];
  const deliverySpecFor =
    config.deliverySpecFor ?? makeDefaultDeliverySpec(config.videoCodec ?? DEFAULT_VIDEO_CODEC);
  const cursors = new Map<string, number>();

  ensureBuiltinCapabilities();

  function assertHead(ctx: SessionContext, command: ProjectCommandName): void {
    const head = getProjectHead(connection, ctx.projectId);
    const actualHeadRevisionId = head === null ? null : head.revisionId;
    if (actualHeadRevisionId !== ctx.headRevisionId) {
      throw new StaleRevisionError(
        command,
        ctx.projectId,
        ctx.headRevisionId,
        actualHeadRevisionId,
      );
    }
  }

  function shotProjectId(shotId: string): string | undefined {
    const row = connection.db
      .prepare("SELECT project_id FROM shots WHERE id = ?")
      .get(shotId) as unknown as { project_id: string } | undefined;
    return row?.project_id;
  }

  function requireSessionShot(ctx: SessionContext, shotId: string, owner: string): void {
    const projectId = shotProjectId(shotId);
    if (projectId !== ctx.projectId) {
      throw new FacadeTargetNotFoundError("shot", shotId, owner);
    }
  }

  function requireSessionProject(ctx: SessionContext, owner: string): ProjectEntity {
    const project = readProjectEntity(connection, ctx.projectId);
    if (project === null) {
      throw new FacadeTargetNotFoundError("project", ctx.projectId, owner);
    }
    return project;
  }

  function capabilityVersionFor(capabilityId: string, owner: string): string {
    const definition = getPrimitive(capabilityId);
    if (definition === undefined) {
      throw new CapabilityFamilyUnavailableError(capabilityId, owner);
    }
    return definition.version;
  }

  /**
   * Build and validate the frame-domain `time` binding of a capability
   * invocation (ACR-FACTORY-FP08-001 §6 item 3, MF002-11).
   *
   * The one time rule ({@link resolveFrameRange}) converts the frame-denominated
   * tool input into the ABSOLUTE frame range the FP07 seam normalizes and the
   * host composition consumes as the effect's range; the range is checked against
   * the Shot's own length before anything is written, so an invalid or
   * out-of-range time is rejected fail-closed BEFORE render. A wall-clock input
   * that does not land on a frame boundary is rejected rather than rounded.
   */
  function buildCapabilityTime(
    ctx: SessionContext,
    shotId: string,
    durationFrames: number,
    owner: string,
    easing: string | undefined,
  ): { atFrame: number; durationInFrames: number; easing?: { type: string } } {
    const project = requireSessionProject(ctx, owner);
    const shot = readShotEntity(connection, shotId);
    const resolved = resolveFrameRange({
      fps: project.composition.fps,
      atFrame: 0,
      durationInFrames: durationFrames,
    });
    if (!resolved.ok) {
      throw new UnsupportedFacadeInputError(
        "time",
        `invalid time binding for ${owner}: ${resolved.issues.map((i) => i.message).join("; ")}`,
      );
    }
    const outOfRange = validateFrameRangeAgainstShot(
      resolved.range,
      shot === null ? resolved.range.durationInFrames : shot.time.durationInFrames,
    );
    if (outOfRange.length > 0) {
      throw new UnsupportedFacadeInputError(
        "time",
        `out-of-range time binding for ${owner}: ${outOfRange.map((i) => i.message).join("; ")}`,
      );
    }
    return {
      atFrame: resolved.range.atFrame,
      durationInFrames: resolved.range.durationInFrames,
      ...(easing !== undefined ? { easing: { type: easing } } : {}),
    };
  }

  async function commitAfterWrite(ctx: SessionContext): Promise<string> {
    // FP50-FIX-02 Part A: a write that changed nothing leaves the canonical
    // snapshot equal to the current head's. The revision id is the content hash
    // of that snapshot, so appending it would collide with the head's own row
    // (a raw UNIQUE error). Treat exactly that case as an idempotent no-op and
    // return the existing head id. Guards: the actual head must still be the
    // session's expected head (a stale session still reaches
    // `commitRevisionIfHead` and is rejected there with `stale-revision`), and
    // only an exact equality with the HEAD is special-cased. A snapshot equal to
    // an EARLIER non-head revision (Part B, ACR pending) and every other database
    // error still propagate unchanged.
    const head = getProjectHead(connection, ctx.projectId);
    if (head !== null && head.revisionId === ctx.headRevisionId) {
      const project = readProjectEntity(connection, ctx.projectId);
      if (project !== null && computeSnapshotHash(project) === head.revisionId) {
        return head.revisionId;
      }
    }
    const revision = await commandApi.commitRevisionIfHead({
      projectId: ctx.projectId,
      expectedHeadRevisionId: ctx.headRevisionId,
    });
    return revision.revisionId;
  }

  function buildBinding(rendererId: string, shotId: string): RendererBindingEntity {
    return {
      rendererId,
      document: {
        kind: documentKindForRenderer(rendererId),
        ref: sha256Prefixed(`core-agent-facade:initial-document:${shotId}:${rendererId}`),
      },
    };
  }

  /** True when a shot carries at least one `content.*` display-content layer. */
  function shotHasContentLayers(shot: ShotEntity): boolean {
    return (shot.capability ?? []).some((invocation) =>
      isContentCapabilityId(invocation.capabilityId),
    );
  }

  /**
   * FP48 (ACR-FACTORY-FP48-001 §6 item 6): a shot that carries a `content.*`
   * invocation but whose declared document ref differs from the currently
   * admitted host document would render the layers SILENTLY IGNORED, so it is
   * refused fail-closed with the typed `content-host-document-required` code.
   */
  function contentHostDocumentMismatch(ctx: SessionContext, shot: ShotEntity): boolean {
    if (!shotHasContentLayers(shot) && !shotHasNarration(shot) && !shotHasMotionScene(shot)) {
      return false;
    }
    const admitted = config.defaultRendererBindingFor?.({
      projectId: ctx.projectId,
      rendererId: shot.renderer.rendererId,
      shotId: shot.id,
    });
    if (admitted === undefined || admitted === null) {
      return true;
    }
    return admitted.document.ref !== shot.renderer.document.ref;
  }

  /**
   * FP49 (ACR-FACTORY-FP49-001 §6 item 1): the internal burn-in effect the
   * shared helper injects for a narrated shot. Its id/version match the FP25
   * `caption.burn-in` component registered in the host document; it is never
   * model-writable (model-authored copies are stripped).
   */
  const CAPTION_BURN_IN_EFFECT_ID = "caption.burn-in";
  const CAPTION_BURN_IN_EFFECT_VERSION = "1";

  /** True when a shot carries at least one `narration.speak` invocation. */
  function shotHasNarration(shot: ShotEntity): boolean {
    return (shot.capability ?? []).some((invocation) =>
      isNarrationCapabilityId(invocation.capabilityId),
    );
  }

  /**
   * FP49 item 7: build the ONE internal burn-in effect for a narrated shot from
   * its DECLARED windows and texts (shot-relative frames). Preview and export
   * therefore resolve identical burn-in props without any synthesis.
   */
  function buildBurnInInvocation(
    shot: ShotEntity,
    composition: Composition,
  ): CapabilityInvocationEntity | undefined {
    const segments = narrationSegmentsOf(shot);
    if (segments.length === 0) {
      return undefined;
    }
    return {
      capabilityId: CAPTION_BURN_IN_EFFECT_ID,
      version: CAPTION_BURN_IN_EFFECT_VERSION,
      params: {
        width: composition.width,
        height: composition.height,
        cues: segments.map((segment) => ({
          startFrame: segment.atFrame,
          endFrame: segment.atFrame + segment.windowFrames,
          text: segment.params.text,
        })),
      },
      time: { atFrame: 0, durationInFrames: shot.time.durationInFrames },
    };
  }

  /**
   * FP48 (ACR-FACTORY-FP48-001 §6 item 5) + FP49 item 7: the ONE effect
   * resolution shared by the preview, single-export and project-export paths.
   *
   * Delivery invocations (`narration.speak`) and any model-authored burn-in are
   * partitioned out so they never reach a renderer effect module; for a narrated
   * shot the helper injects exactly ONE derived `caption.burn-in` effect. A shot
   * with no narration resolves exactly as FP48 did.
   */
  /* ----------------------------------------------------- FP52 motion scene */

  function isMotionSceneCapabilityId(capabilityId: string): boolean {
    return capabilityId === MOTION_SCENE_CAPABILITY_ID;
  }

  /** True when a shot carries at least one `motion.scene` invocation or marker. */
  function shotHasMotionScene(shot: ShotEntity): boolean {
    return (shot.capability ?? []).some((invocation) =>
      isMotionSceneCapabilityId(invocation.capabilityId),
    );
  }

  /** The validated marker of a shot, or `null` when absent or malformed. */
  function motionSceneMarkerOf(shot: ShotEntity): SceneMarker | null {
    const invocation = (shot.capability ?? []).find((entry) =>
      isMotionSceneCapabilityId(entry.capabilityId),
    );
    if (invocation === undefined) {
      return null;
    }
    try {
      return validateSceneMarker(invocation.params);
    } catch {
      return null;
    }
  }

  /** Map a validator path (`$.a.b[0]`) onto a JSON-pointer-style issue path. */
  function sceneIssuePath(base: string, path: string): string {
    if (path === "$") {
      return base;
    }
    return `${base}/${path.slice(1).replace(/\./g, "/")}`;
  }

  function sceneBytesOf(canonicalBytes: string): Uint8Array {
    return new TextEncoder().encode(canonicalBytes);
  }

  function decodeSceneFromCas(casRoot: string, sceneRef: string): MotionScene | null {
    try {
      const bytes = createCasByteStore(connection, casRoot).readObject(sceneRef);
      return validateMotionSceneValue(JSON.parse(new TextDecoder().decode(bytes)) as unknown).scene;
    } catch {
      return null;
    }
  }

  function deserializeEpochs(raw: string | null | undefined, fallbackScene: MotionScene): Epochs {
    if (typeof raw === "string" && raw.length > 0) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          const map: Epochs = new Map();
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === "number" && Number.isInteger(v) && v >= 0) {
              map.set(k, v);
            }
          }
          if (map.size > 0) {
            return map;
          }
        }
      } catch {
        // Fall through to initialEpochs.
      }
    }
    return initialEpochs(fallbackScene);
  }

  function serializeEpochs(epochs: Epochs): string {
    const obj: Record<string, number> = {};
    for (const [k, v] of [...epochs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      obj[k] = v;
    }
    return JSON.stringify(obj);
  }

  interface PreparedSceneJournalSync {
    readonly aiBaseRef: string | null;
    readonly epochsJson: string;
    readonly redoStackJson: string;
    readonly recs: readonly Rec[] | null;
    readonly touchedEpochsJson: string | null;
    readonly overridden: readonly string[];
  }

  /**
   * FP52 §6 item 5.2 + ACR-SCENE-STUDIO-001 (ST-05/ST-08): handle every
   * `motion.scene` invocation in a `patch.capability` BEFORE the write, under the
   * existing single-writer lock. When an AI sends a whole-document replacement on
   * a shot that already has a live head Scene and a recorded `scene_ai_bases`
   * entry, performs a field-level 3-way merge (`prefer: "mine"`) so untouched
   * Studio human edits survive while AI changes land cleanly.
   */
  function prepareSceneCapabilityPatch(
    ctx: SessionContext,
    shot: ShotEntity,
    headRevisionId: string | null,
    durationFrames: number,
    capability: readonly CapabilityInvocationEntity[],
  ): {
    readonly capability: readonly CapabilityInvocationEntity[];
    readonly binding: {
      readonly revisionId: string;
      readonly sceneRef: string;
      readonly sceneVersion: string;
      readonly sceneBytes: number;
    } | null;
    readonly studioSync: PreparedSceneJournalSync | null;
  } {
    const indices = capability
      .map((invocation, index) => ({ invocation, index }))
      .filter((entry) => isMotionSceneCapabilityId(entry.invocation.capabilityId));
    if (indices.length === 0) {
      return { capability, binding: null, studioSync: null };
    }
    if (indices.length > 1) {
      throw new CommandValidationError("updateShot", [
        `/capability: MOTION_SCENE_DUPLICATE: a shot may carry at most one motion.scene invocation`,
      ]);
    }
    const first = indices[0];
    if (first === undefined) {
      return { capability, binding: null, studioSync: null };
    }
    const { invocation, index } = first;
    const base = `/capability/${index}`;
    if (invocation.version !== MOTION_SCENE_CAPABILITY_VERSION) {
      throw new CommandValidationError("updateShot", [
        `${base}/version: MOTION_SCENE_VERSION: version must be ` +
          `${JSON.stringify(MOTION_SCENE_CAPABILITY_VERSION)}, got ${JSON.stringify(invocation.version)}`,
      ]);
    }
    const host = config.motionScene;
    if (host === undefined) {
      throw new CommandValidationError("updateShot", [
        `${base}: MOTION_SCENE_HOST_UNAVAILABLE: this root has no Scene host configured, ` +
          `so a motion.scene invocation cannot be accepted`,
      ]);
    }
    if (headRevisionId === null) {
      throw new MotionSceneDeliveryError(
        "motion-scene-no-head-revision",
        `shot ${JSON.stringify(shot.id)} has no head revision to bind a Scene to`,
        shot.id,
      );
    }

    const params = invocation.params;
    let marker: SceneMarker;
    let studioSync: PreparedSceneJournalSync | null = null;

    if (isSceneReferenceLike(params)) {
      let reference: string;
      try {
        reference = validateSceneReference(params).sceneRef;
      } catch (error) {
        throw new CommandValidationError("updateShot", [
          sceneIssuePath(base, error instanceof MotionSceneError ? error.path : "$") +
            `: MOTION_SCENE_REF_INVALID: ${error instanceof Error ? error.message : String(error)}`,
        ]);
      }
      const rows = connection.db
        .prepare(
          "SELECT scene_ref, scene_version, scene_bytes FROM shot_scene_bindings " +
            "WHERE project_id = ? AND shot_id = ? AND scene_ref = ? ORDER BY id LIMIT 1",
        )
        .get(ctx.projectId, shot.id, reference) as unknown as
        { scene_ref: string; scene_version: string; scene_bytes: number } | undefined;
      if (rows === undefined) {
        throw new MotionSceneDeliveryError(
          "motion-scene-binding-missing",
          `shot ${JSON.stringify(shot.id)} references Scene ${JSON.stringify(reference)}, ` +
            `but no binding names it at any revision of this shot`,
          shot.id,
        );
      }
      marker = {
        kind: "scene-ref",
        sceneRef: rows.scene_ref,
        sceneBytes: rows.scene_bytes,
        sceneVersion: rows.scene_version as "1",
      };
    } else {
      let validated: { readonly canonicalBytes: string; readonly scene: MotionScene };
      try {
        validated = validateMotionSceneValue(params);
      } catch (error) {
        throw new CommandValidationError("updateShot", [
          error instanceof MotionSceneError
            ? `${sceneIssuePath(base, error.path)}: MOTION_SCENE_INVALID: ${error.message}`
            : `${base}: MOTION_SCENE_INVALID: ${error instanceof Error ? error.message : String(error)}`,
        ]);
      }
      const incomingScene = validated.scene;
      const project = requireSessionProject(ctx, "updateShot");
      if (incomingScene.fps !== project.composition.fps) {
        throw new CommandValidationError("updateShot", [
          `${base}/params/fps: MOTION_SCENE_FPS: Scene fps ${incomingScene.fps} must equal the shot's ` +
            `${project.composition.fps}`,
        ]);
      }
      const main = incomingScene.compositions.main;
      if (main === undefined) {
        throw new CommandValidationError("updateShot", [
          `${base}/params/compositions: MOTION_SCENE_INVALID: the Scene has no "main" composition`,
        ]);
      }
      if (main.durationFrames !== durationFrames) {
        throw new CommandValidationError("updateShot", [
          `${base}/params/compositions/main/durationFrames: MOTION_SCENE_DURATION: ` +
            `Scene duration ${main.durationFrames} must equal the shot's ${durationFrames} frames`,
        ]);
      }
      if (main.width !== project.composition.width || main.height !== project.composition.height) {
        throw new CommandValidationError("updateShot", [
          `${base}/params/compositions/main: MOTION_SCENE_SIZE: Scene main composition must be ` +
            `${project.composition.width}x${project.composition.height}`,
        ]);
      }

      const store = createCasByteStore(connection, host.casRoot);
      const incomingBytes = sceneBytesOf(validated.canonicalBytes);
      store.putObject(incomingBytes);
      const aiBaseRef = computeContentHash(incomingBytes);

      const currentMarker = motionSceneMarkerOf(shot);
      const currentHeadScene =
        currentMarker !== null ? decodeSceneFromCas(host.casRoot, currentMarker.sceneRef) : null;
      const aiBaseRow = readSceneAiBase(connection, ctx.projectId, shot.id);
      const aiBaseScene =
        aiBaseRow !== null ? decodeSceneFromCas(host.casRoot, aiBaseRow.sceneRef) : null;

      let effectiveScene = incomingScene;
      let effectiveCanonical = validated.canonicalBytes;
      let overridden: readonly string[] = [];

      if (currentHeadScene !== null && aiBaseScene !== null) {
        const merged = threeWayMerge(aiBaseScene, currentHeadScene, incomingScene, {
          prefer: "mine",
        });
        const mergedMain = merged.merged.compositions.main;
        if (
          merged.merged.fps === project.composition.fps &&
          mergedMain !== undefined &&
          mergedMain.durationFrames === durationFrames &&
          mergedMain.width === project.composition.width &&
          mergedMain.height === project.composition.height
        ) {
          try {
            const revalidated = validateMotionSceneValue(merged.merged);
            effectiveScene = revalidated.scene;
            effectiveCanonical = revalidated.canonicalBytes;
            overridden = merged.overridden;
          } catch {
            effectiveScene = incomingScene;
            effectiveCanonical = validated.canonicalBytes;
          }
        }
      }

      const effectiveBytes =
        effectiveCanonical === validated.canonicalBytes
          ? incomingBytes
          : sceneBytesOf(effectiveCanonical);
      if (effectiveBytes !== incomingBytes) {
        store.putObject(effectiveBytes);
      }
      const sceneRef = computeContentHash(effectiveBytes);
      marker = {
        kind: "scene-ref",
        sceneRef,
        sceneBytes: effectiveBytes.byteLength,
        sceneVersion: "1",
      };

      const existingState = readSceneShotState(connection, ctx.projectId, shot.id);
      const redoStackJson = existingState?.redoStackJson ?? "[]";
      if (currentHeadScene !== null) {
        const epochs = deserializeEpochs(existingState?.epochsJson, currentHeadScene);
        const diff = diffScene(currentHeadScene, effectiveScene);
        bumpEpochs(epochs, diff.presenceTransitions);
        const touched: Record<string, number> = {};
        for (const rec of diff.recs) {
          if ("layerId" in rec) {
            const key = epochKey(rec.comp, rec.layerId);
            touched[key] = epochs.get(key) ?? 1;
          }
        }
        studioSync = {
          aiBaseRef,
          epochsJson: serializeEpochs(epochs),
          redoStackJson,
          recs: diff.recs.length > 0 ? diff.recs : null,
          touchedEpochsJson: diff.recs.length > 0 ? JSON.stringify(touched) : null,
          overridden,
        };
      } else {
        const epochs = initialEpochs(effectiveScene);
        studioSync = {
          aiBaseRef,
          epochsJson: serializeEpochs(epochs),
          redoStackJson,
          recs: null,
          touchedEpochsJson: null,
          overridden: [],
        };
      }
    }

    const nextCapability = capability.slice();
    nextCapability[index] = {
      ...invocation,
      params: marker as unknown as Record<string, unknown>,
    };
    return {
      capability: nextCapability,
      binding: {
        revisionId: headRevisionId,
        sceneRef: marker.sceneRef,
        sceneVersion: marker.sceneVersion,
        sceneBytes: marker.sceneBytes,
      },
      studioSync,
    };
  }

  /**
   * FP52 §6 item 7: resolve a shot's Scene at EXACTLY one revision. Never reads
   * the newest row or an earlier revision. Returns the canonical Scene.
   */
  function resolveShotScene(
    ctx: SessionContext,
    shot: ShotEntity,
    revisionId: string,
  ): { readonly scene: MotionScene; readonly sceneRef: string } {
    const marker = motionSceneMarkerOf(shot);
    if (marker === null) {
      throw new MotionSceneDeliveryError(
        "motion-scene-binding-missing",
        `shot ${JSON.stringify(shot.id)} carries no valid motion.scene marker`,
        shot.id,
      );
    }
    const host = config.motionScene;
    if (host === undefined) {
      throw new MotionSceneDeliveryError(
        "motion-scene-host-unavailable",
        `shot ${JSON.stringify(shot.id)} declares a Scene but this root has no Scene host configured`,
        shot.id,
      );
    }
    const rows = readShotSceneBindings(connection, ctx.projectId, shot.id, revisionId);
    if (rows.length === 0) {
      throw new MotionSceneDeliveryError(
        "motion-scene-binding-missing",
        `shot ${JSON.stringify(shot.id)} has no Scene binding at revision ${JSON.stringify(revisionId)}`,
        shot.id,
      );
    }
    if (!rows.some((row) => row.sceneRef === marker.sceneRef)) {
      throw new MotionSceneDeliveryError(
        "motion-scene-binding-mismatch",
        `shot ${JSON.stringify(shot.id)} declares Scene ${JSON.stringify(marker.sceneRef)} but ` +
          `revision ${JSON.stringify(revisionId)} binds only ` +
          `${rows.map((row) => JSON.stringify(row.sceneRef)).join(", ")}`,
        shot.id,
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = createCasByteStore(connection, host.casRoot).readObject(marker.sceneRef);
    } catch (error) {
      throw new MotionSceneDeliveryError(
        "motion-scene-bytes-unavailable",
        `shot ${JSON.stringify(shot.id)} Scene ${JSON.stringify(marker.sceneRef)} cannot be read: ` +
          `${error instanceof Error ? error.message : String(error)}`,
        shot.id,
      );
    }
    try {
      const validated = validateMotionSceneValue(
        JSON.parse(new TextDecoder().decode(bytes)) as unknown,
      );
      return { scene: validated.scene, sceneRef: marker.sceneRef };
    } catch (error) {
      throw new MotionSceneDeliveryError(
        "motion-scene-bytes-unavailable",
        `shot ${JSON.stringify(shot.id)} Scene ${JSON.stringify(marker.sceneRef)} failed re-validation: ` +
          `${error instanceof Error ? error.message : String(error)}`,
        shot.id,
      );
    }
  }

  type ShotEffectResolution =
    | {
        readonly ok: true;
        readonly resolved: ReturnType<typeof resolveCapabilityEffects>;
        readonly casAssetHashes: readonly string[];
      }
    | {
        readonly ok: false;
        readonly error: UnsupportedCapabilityBindingError | MotionSceneDeliveryError;
      };

  type InlineAsset = NonNullable<
    ReturnType<NonNullable<AgentFacadeConfig["resolveCasImageAsset"]>>
  >;

  function collectShotCasAssets(projectId: string, shot: ShotEntity) {
    const images = new Map<string, InlineAsset>();
    const brandAssets = new Map<string, InlineAsset>();
    function collect(rawHash: unknown, role?: "logo" | "font") {
      const target = role ? brandAssets : images;
      if (
        typeof rawHash !== "string" ||
        !/^sha256:[0-9a-f]{64}$/.test(rawHash) ||
        target.has(rawHash)
      )
        return;
      const asset = config.resolveCasImageAsset?.({
        projectId,
        assetRef: rawHash,
        ...(role ? { brandRole: role } : {}),
      });
      if (asset) target.set(asset.hash, asset);
    }
    for (const invocation of shot.capability ?? []) {
      const params = invocation.params;
      if (
        invocation.capabilityId === "content.image" ||
        invocation.capabilityId === "vcg.ui.showcase"
      ) {
        collect(params?.["assetHash"]);
      }
      if (invocation.capabilityId === "vcg.type.kinetic") {
        collect(params?.["logoAssetHash"], "logo");
        collect(params?.["fontAssetHash"], "font");
      }
    }
    const byHash = (a: InlineAsset, b: InlineAsset) => a.hash.localeCompare(b.hash);
    return {
      images: [...images.values()].sort(byHash),
      brand: [...brandAssets.values()].sort(byHash),
      hashes: [...new Set([...images.keys(), ...brandAssets.keys()])].sort(),
    };
  }

  function resolveShotEffects(
    ctx: SessionContext,
    shot: ShotEntity,
    composition: Composition,
    revisionId: string,
    projectSeed: number,
  ): ShotEffectResolution {
    const registry = createEffectModuleRegistry(config.effectModules ?? []);
    const modelInvocations = (shot.capability ?? []).filter(
      (invocation) =>
        !NARRATION_DELIVERY_CAPABILITY_IDS.includes(invocation.capabilityId) &&
        invocation.capabilityId !== CAPTION_BURN_IN_EFFECT_ID &&
        !isMotionSceneCapabilityId(invocation.capabilityId),
    );
    const burnIn = buildBurnInInvocation(shot, composition);
    const invocations = burnIn === undefined ? modelInvocations : [...modelInvocations, burnIn];
    const assets = collectShotCasAssets(ctx.projectId, shot);
    try {
      const baseResolved = resolveCapabilityEffects({
        invocations,
        bindingId: shot.renderer.rendererId,
        registry,
        projectSeed,
        shotId: shot.id,
      });
      const resolvedScene = shotHasMotionScene(shot)
        ? resolveShotScene(ctx, shot, revisionId)
        : null;
      const clipAssets =
        resolvedScene !== null && config.motionScene !== undefined
          ? resolveSceneMedia(
              connection,
              config.motionScene.casRoot,
              ctx.projectId,
              resolvedScene.scene,
            )
          : {};
      const nextProps: Record<string, unknown> = {
        ...baseResolved.inputProps,
        ...(assets.images.length > 0 ? { motionCasAssets: assets.images } : {}),
        ...(assets.brand.length > 0 ? { motionBrandAssets: assets.brand } : {}),
        ...(resolvedScene !== null
          ? {
              [MOTION_SCENE_EFFECT_PROP]: {
                id: "main",
                scene: resolvedScene.scene,
                ...(Object.keys(clipAssets).length ? { assets: clipAssets } : {}),
              },
            }
          : {}),
      };
      const mergedInputProps =
        assets.hashes.length > 0 || resolvedScene !== null
          ? Object.freeze(nextProps)
          : baseResolved.inputProps;
      const assetHashes =
        resolvedScene !== null
          ? [
              ...new Set([...assets.hashes, resolvedScene.sceneRef, ...Object.keys(clipAssets)]),
            ].sort()
          : assets.hashes;
      return {
        ok: true,
        resolved: {
          ...baseResolved,
          inputProps: mergedInputProps,
        },
        casAssetHashes: assetHashes,
      };
    } catch (error) {
      if (
        error instanceof UnsupportedCapabilityBindingError ||
        error instanceof MotionSceneDeliveryError
      ) {
        return { ok: false, error };
      }
      throw error;
    }
  }

  /**
   * FP49 item 5: refuse a revision whose exact snapshot carries an attached
   * audio or caption ref (only reachable through trusted app-side code today) �?
   * the facade never delivers different audio than the revision declares.
   */
  function revisionCarriesAttachedRefs(ctx: SessionContext): boolean {
    if (ctx.headRevisionId.length === 0) {
      return false;
    }
    try {
      const audioRef = getAudioDocumentRef(connection, ctx.projectId, ctx.headRevisionId);
      const captionRef = getCaptionTrackRef(connection, ctx.projectId, ctx.headRevisionId);
      return audioRef !== null || captionRef !== null;
    } catch {
      // A revision that cannot be read carries no ref we can honour.
      return false;
    }
  }

  /** Map a narration-delivery failure onto an export failure of the given stage. */
  function narrationFailure(
    error: unknown,
    stage: "validate" | "selection" | "render" | "export" | "publish" | "commit",
  ): ExportFailure {
    const code =
      error instanceof NarrationDeliveryError || error instanceof MotionSceneDeliveryError
        ? error.code
        : error instanceof ImportedTtsError
          ? error.code
          : "NARRATION_RUNTIME_UNAVAILABLE";
    return {
      ok: false,
      stage,
      reason: code,
      diagnostics: [
        createDiagnostic({
          phase: "encode",
          severity: "error",
          code,
          message: error instanceof Error ? error.message : String(error),
        }),
      ],
    };
  }

  /**
   * FP49 item 5 / item 6: synthesize the declared narration of `shots`, measure
   * each clip (fail closed when longer than its window), derive the AudioDocument
   * and CaptionTrack, store them through the shared CAS byte writer and build the
   * delivery requests. `null` means the shots carry no narration (the caller then
   * leaves the export unchanged). Throws a typed error otherwise.
   */
  async function prepareNarrationDelivery(
    ctx: SessionContext,
    shots: readonly ShotEntity[],
    scope: "shot" | "project",
    deliveryStartFrames: ReadonlyMap<string, number>,
    durationInFrames: number,
    fps: number,
  ): Promise<{
    readonly audio: AudioDeliveryRequest;
    readonly captions: CaptionDeliveryRequest;
  } | null> {
    const narrated = shots.filter((shot) => shotHasNarration(shot));
    if (narrated.length === 0) {
      return null;
    }
    const port: NarrationDeliveryPort | undefined = config.narrationDelivery;
    if (port === undefined || !port.isConfigured()) {
      throw new NarrationDeliveryError(
        "NARRATION_DELIVERY_NOT_CONFIGURED",
        "the shot declares narration but no narration delivery port is configured at this root; " +
          "refusing to deliver silently video-only (ACR-FACTORY-FP49-001 §6 item 3).",
      );
    }
    if (revisionCarriesAttachedRefs(ctx)) {
      throw new NarrationDeliveryError(
        "NARRATION_REVISION_REF_UNSUPPORTED",
        `revision ${JSON.stringify(ctx.headRevisionId)} carries an attached audio or caption ref; ` +
          "the derived-view path refuses to deliver different audio than the revision declares " +
          "(ACR-FACTORY-FP49-001 §6 item 2).",
      );
    }
    const resolved: ResolvedNarrationSegment[] = [];
    // One synthesis at a time, strictly before any render (I-4, FP22 producer slot).
    for (const shot of narrated) {
      const segments = narrationSegmentsOf(shot);
      for (const segment of segments) {
        const clip = await port.synthesize(
          {
            text: segment.params.text,
            voiceId: segment.params.voiceId,
            language: segment.params.language,
            ...(segment.params.speed !== undefined ? { speed: segment.params.speed } : {}),
          },
          {
            projectId: ctx.projectId,
            revisionId: ctx.headRevisionId,
            shotId: shot.id,
            segmentIndex: segment.index,
          },
        );
        let durationSeconds: number;
        try {
          durationSeconds = await port.probeAudioDurationSeconds(clip.audioAssetRef);
        } catch (error) {
          throw new NarrationDeliveryError(
            "NARRATION_ASSET_UNRESOLVED",
            `the synthesized clip ${clip.audioAssetRef} of shot ${JSON.stringify(shot.id)} could not ` +
              `be measured through kinocut: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        const clipDurationInFrames = Math.max(1, Math.round(durationSeconds * fps));
        if (clipDurationInFrames > segment.windowFrames) {
          throw new NarrationDeliveryError(
            "NARRATION_EXCEEDS_WINDOW",
            `the narration clip of shot ${JSON.stringify(shot.id)} measures ${durationSeconds.toFixed(3)}s ` +
              `(${clipDurationInFrames} frames), longer than its declared window of ${segment.windowFrames} ` +
              "frames; widen the window (nothing is truncated or time-stretched).",
          );
        }
        resolved.push({
          shotId: shot.id,
          atFrame: segment.atFrame,
          windowFrames: segment.windowFrames,
          text: segment.params.text,
          language: segment.params.language,
          audioAssetRef: clip.audioAssetRef,
          clipDurationInFrames,
        });
      }
    }

    const derived = deriveNarrationDelivery({
      fps,
      scope,
      shots: shots.map((shot) => ({
        shotId: shot.id,
        deliveryStartFrame: deliveryStartFrames.get(shot.id) ?? 0,
      })),
      segments: resolved,
      durationInFrames,
    });
    const audioAdmission = putAudioDocument(connection, port.casRoot, {
      projectId: ctx.projectId,
      document: derived.audioDocument,
    });
    const captionAdmission = putCaptionTrack(connection, port.casRoot, {
      projectId: ctx.projectId,
      document: derived.captionTrack,
    });
    const tracks = derived.audioDocument.tracks.flatMap((track) =>
      track.clips.map((clip) => ({
        casRef: clip.sourceRef,
        path: port.resolveAssetPath(clip.sourceRef),
        startSeconds: clip.startFrame / fps,
        gain: clip.gain,
      })),
    );
    return {
      audio: { audioDocumentRef: audioAdmission.ref, tracks, keepSourceAudio: false },
      captions: {
        captionTrackRef: captionAdmission.ref,
        track: derived.captionTrack,
        format: port.captionFormat,
        casRoot: port.casRoot,
      },
    };
  }

  async function prepareTimelineDelivery(
    ctx: SessionContext,
    shots: readonly ShotEntity[],
    scope: "shot" | "project",
    offsets: ReadonlyMap<string, number>,
    duration: number,
    fps: number,
  ): Promise<{
    audio: AudioDeliveryRequest;
    captions?: CaptionDeliveryRequest;
    mixAndMuxInvoker: NonNullable<AtomicExportOptions["mixAndMuxInvoker"]>;
  } | null> {
    const narration = await prepareNarrationDelivery(ctx, shots, scope, offsets, duration, fps);
    const host = config.motionScene;
    let combinedAudio: AudioDeliveryRequest | undefined = narration?.audio;
    let resolvedMixer: NonNullable<AtomicExportOptions["mixAndMuxInvoker"]> | undefined =
      narration && config.narrationDelivery ? config.narrationDelivery.mixAndMuxInvoker : undefined;

    if (host !== undefined) {
      const scenes = shots.filter(shotHasMotionScene).map((shot) => ({
        id: shot.id,
        offset: offsets.get(shot.id) ?? 0,
        scene: resolveShotScene(ctx, shot, ctx.headRevisionId).scene,
      }));
      let clipAudio: AudioDeliveryRequest | null;
      try {
        clipAudio = prepareClipAudio(
          connection,
          host.casRoot,
          ctx.projectId,
          ctx.headRevisionId,
          scenes,
          fps,
          combinedAudio,
        );
      } catch (error) {
        throw new MotionSceneDeliveryError(
          "motion-scene-audio-delivery-failed",
          error instanceof Error ? error.message : String(error),
        );
      }
      if (clipAudio !== null) {
        if (!host.mixAndMuxInvoker)
          throw new MotionSceneDeliveryError(
            "motion-scene-audio-delivery-failed",
            "Timeline audio mixer unavailable",
          );
        combinedAudio = clipAudio;
        resolvedMixer = host.mixAndMuxInvoker;
      }
      // Stage 4: deterministic procedural SFX track synthesis & mix+mux.
      if (host.mixAndMuxInvoker !== undefined && shots.some(shotHasProceduralSfx)) {
        const sfxAudio = prepareProceduralSfxAudio(
          connection,
          host.casRoot,
          ctx.projectId,
          shots,
          offsets,
          duration,
          fps,
          combinedAudio,
        );
        if (sfxAudio !== null) {
          combinedAudio = sfxAudio;
          resolvedMixer = host.mixAndMuxInvoker;
        }
      }
    }
    if (combinedAudio !== undefined) {
      return {
        audio: combinedAudio,
        ...(narration ? { captions: narration.captions } : {}),
        mixAndMuxInvoker: resolvedMixer as NonNullable<AtomicExportOptions["mixAndMuxInvoker"]>,
      };
    }
    return null;
  }

  /**
   * FP49 item 9: re-read the delivered captions of one published artifact from
   * the provenance edges (the CaptionTrack and sidecar are `asset ->
   * final_artifact` edges, registered with their `cas_assets.kind`). Returns
   * `null` when the artifact carries no captions at all.
   */
  function deliveredCaptionRefs(
    finalArtifactRef: string,
  ): { readonly trackRef: string | null; readonly sidecarRef: string | null } | null {
    const kinds = new Map<string, string>();
    for (const edge of getEdgesTo(connection, "final_artifact", finalArtifactRef)) {
      if (edge.fromNodeKind !== "asset") continue;
      const row = connection.db
        .prepare("SELECT kind FROM cas_assets WHERE content_hash = ?")
        .get(edge.fromNodeId) as { readonly kind?: unknown } | undefined;
      if (typeof row?.kind === "string") {
        kinds.set(edge.fromNodeId, row.kind);
      }
    }
    let trackRef: string | null = null;
    let sidecarRef: string | null = null;
    for (const [ref, kind] of kinds) {
      if (kind === "caption-track" && trackRef === null) trackRef = ref;
      if (kind === "caption-sidecar" && sidecarRef === null) sidecarRef = ref;
    }
    return trackRef === null && sidecarRef === null ? null : { trackRef, sidecarRef };
  }

  /**
   * FP49 item 9: run the FP25 caption delivery gate over a delivered caption
   * block. A missing track/sidecar, a missing host CAS root or an unreadable
   * object yields the gate's own fail-closed outcome (never a skipped check).
   */
  function evaluateDeliveredCaptionGate(
    refs: { readonly trackRef: string | null; readonly sidecarRef: string | null },
    durationInFrames: number,
    fps: number,
  ): ReturnType<typeof evaluateCaptionDelivery> {
    const emptyRef = `sha256:${"0".repeat(64)}`;
    const captionTrackRef = { casRef: refs.trackRef ?? emptyRef };
    const sidecarRef = { casRef: refs.sidecarRef ?? emptyRef };
    const casRoot = config.captionEvidence?.casRoot;
    let track: {
      readonly language: string;
      readonly cues: readonly { startFrame: number; endFrame: number; text: string }[];
    } = { language: "und", cues: [] };
    let sidecarText = "";
    let format: "srt" | "webvtt" = "srt";
    if (casRoot !== undefined && refs.trackRef !== null && refs.sidecarRef !== null) {
      try {
        const store = createCasByteStore(connection, casRoot);
        track = JSON.parse(
          new TextDecoder().decode(store.readObject(refs.trackRef)),
        ) as typeof track;
        sidecarText = new TextDecoder().decode(store.readObject(refs.sidecarRef));
        format = sidecarText.trimStart().startsWith("WEBVTT") ? "webvtt" : "srt";
      } catch {
        track = { language: "und", cues: [] };
        sidecarText = "";
      }
    }
    return evaluateCaptionDelivery({
      captionTrackRef,
      sidecarRef,
      format,
      fps,
      durationInFrames,
      track,
      sidecarText,
    });
  }

  /**
   * FP50-FIX-01 §6 item 1: an invocation the N03 resolver does NOT own �?a
   * `content.*` layer (FP48) or a `narration.speak` segment (FP49). Both are
   * validated at their own write time (`validateContentCapabilityPatch`,
   * `validateNarrationCapabilityPatch`), so the tool path carries an invocation
   * already stored on the shot through the single write unchanged instead of
   * handing it to the N03 resolver. Every other id �?an unknown one included �?
   * stays in the N03 batch and is refused there; there is no blanket pass-through.
   */
  function isCarriedThroughCapability(entry: CapabilityInvocation): boolean {
    return (
      isContentCapabilityId(entry.capabilityId) ||
      isNarrationCapabilityId(entry.capabilityId) ||
      isMotionSceneCapabilityId(entry.capabilityId)
    );
  }

  async function applyCapability(
    ctx: SessionContext,
    shotId: string,
    invocation: CapabilityInvocation,
  ): Promise<{ shot: ShotEntity; resolution: ResolutionResult; headRevisionId: string }> {
    requireSessionShot(ctx, shotId, "capability");
    assertHead(ctx, "updateShot");

    const current = readShotEntity(connection, shotId);
    if (current === null) {
      throw new FacadeTargetNotFoundError("shot", shotId, "capability");
    }
    // FP50 §6 item 4 (B4b): `camera.move` / `transition` are single-instance
    // families, so a second call REPLACES the existing invocation in place (its
    // array position preserved) instead of appending a silently-dead duplicate.
    // Every other invocation is passed through byte-for-byte.
    const batch: CapabilityInvocation[] = replaceFamilyInvocation(
      current.capability ?? [],
      invocation,
    );

    // FP50-FIX-01 §6 item 1: the N03 resolver owns only the single-instance
    // families (`camera.move` / `transition`). Any `content.*` / `narration.speak`
    // invocation already on the shot was validated at its own write time and is
    // CARRIED THROUGH the write unchanged (same object, same array position), so
    // it never reaches the N03 resolver (which knows no such family). An unknown
    // id is NOT carried through �?it stays in the N03 batch and is refused.
    const n03Batch = batch.filter((entry) => !isCarriedThroughCapability(entry));

    const resolver = createCapabilityResolver({
      writePort: {
        // One all-or-nothing write under the head guard: the carried-through
        // invocations keep their object content and position, and a rejected
        // family invocation writes nothing at all.
        updateShot: () =>
          commandApi.updateShot({
            shotId,
            patch: { capability: batch as readonly CapabilityInvocationEntity[] },
            expectedHeadRevisionId: ctx.headRevisionId,
          }),
      },
    });

    // The resolver validates the N03 batch and only writes when every invocation
    // resolves (all-or-nothing); a rejected invocation writes nothing.
    const results = await resolver.resolveBatchSerialized(shotId, n03Batch);
    const rejected = results.find((result) => result.status === "rejected");
    if (rejected !== undefined) {
      throw new CapabilityRejectedError(results);
    }

    const headRevisionId = await commitAfterWrite(ctx);
    const shot = readShotEntity(connection, shotId);
    if (shot === null) {
      throw new FacadeTargetNotFoundError("shot", shotId, "capability");
    }
    const last = results[n03Batch.lastIndexOf(invocation)];
    if (last === undefined) {
      throw new CapabilityRejectedError(results);
    }
    const resolution = last;
    return { shot, resolution, headRevisionId };
  }

  /** Build a structured preview failure (never an N05-05 success receipt). */
  function previewFailure(
    stage: "validate" | "render" | "preview",
    reason: string,
    message: string,
  ): PreviewOutcome {
    return {
      ok: false,
      mode: "preview",
      stage,
      reason,
      diagnostics: [
        createDiagnostic({ phase: "capture", severity: "error", code: reason, message }),
      ],
    };
  }

  /** Monotonic per-process preview session discriminator (Session state, not Project). */
  let previewSequence = 0;

  /**
   * FP16 preview path (node §6.1–�?.5, ACR-FACTORY-FP16-001 §6 item 1): produce cheap
   * preview frames in-process through the frozen N05-06 preview session, WITHOUT the N05-05
   * atomic export stage. This branch NEVER calls `performAtomicExport`, the export invoker,
   * the publication commit or a content-addressed delivery write.
   *
   * The preview render port is injected ({@link AgentFacadeConfig.previewRender}); when it is
   * absent the preview fails closed �?the export path is never used as a preview fallback.
   */
  async function renderPreviewTarget(
    ctx: SessionContext,
    shotId: string,
    input: RenderToolInput,
  ): Promise<PreviewOutcome> {
    requireSessionShot(ctx, shotId, "render");
    const project =
      readCommittedProject(connection, ctx.projectId) ?? requireSessionProject(ctx, "render");
    const shot = project.shots.find((candidate) => candidate.id === shotId);
    if (!shot) {
      throw new FacadeTargetNotFoundError("shot", shotId, "render");
    }

    // Node §6: preview invalidation keyed on revision �?a preview anchored to a revision
    // that is no longer the canonical head is refused fail-closed, never shown as current.
    const headRevisionId = getProjectHead(connection, ctx.projectId)?.revisionId ?? "";
    if (ctx.headRevisionId.length > 0 && ctx.headRevisionId !== headRevisionId) {
      return previewFailure(
        "validate",
        "PREVIEW_SESSION_REVISION_VIOLATION",
        `the preview session is anchored to revision ${JSON.stringify(ctx.headRevisionId)} but the ` +
          `canonical head is ${JSON.stringify(headRevisionId)}; refusing a stale preview.`,
      );
    }
    if (config.previewRender === undefined) {
      return previewFailure(
        "preview",
        "PREVIEW_RENDER_UNAVAILABLE",
        "no in-process preview render port is wired; a preview must never run the export path.",
      );
    }

    const requirement = config.requirementForShot?.(shot, project) ?? defaultRequirement;
    const capabilityOverride: CapabilityRendererOverride =
      input.renderer !== undefined
        ? { renderer: input.renderer, source: "render-tool-override" }
        : { renderer: shot.renderer.rendererId, source: "shot.renderer.binding" };
    const previewConfig: FrameClockConfig = {
      fps: project.composition.fps,
      width: project.composition.width,
      height: project.composition.height,
      durationInFrames: shot.time.durationInFrames,
    };
    const preview_mode = DEFAULT_PREVIEW_MODE;
    previewSequence += 1;
    const sessionId = `preview:${ctx.projectId}:${shotId}:${headRevisionId}:${previewSequence}`;

    // FP48 item 6: a content-layer shot bound to a non-host document is refused
    // before any render rather than rendering with the layers silently ignored.
    if (contentHostDocumentMismatch(ctx, shot)) {
      return previewFailure(
        "validate",
        CONTENT_HOST_DOCUMENT_REQUIRED,
        `shot ${JSON.stringify(shotId)} carries content.*, narration.speak or motion.scene invocations but is bound to document ` +
          `${JSON.stringify(shot.renderer.document.ref)}; rebind it to the admitted host document.`,
      );
    }

    // FP18-mcp-app-workbench-ui + FP48: resolve the Shot's persisted invocations
    // through the SAME shared effect seam the delivery path uses, so a preview
    // reflects the CURRENT revision's adjusted parameters (a dynamic-adjustment
    // preview must show the change or the frame hash cannot move). An unsupported
    // capability × binding pair fails closed here, naming the pair, before any
    // frame �?exactly like the delivery path. A Shot with no invocation resolves
    // to empty effects and the preview is unchanged.
    const previewResolution = resolveShotEffects(
      ctx,
      shot,
      project.composition,
      headRevisionId,
      project.seed,
    );
    if (!previewResolution.ok) {
      return previewFailure(
        "render",
        previewResolution.error.code,
        previewResolution.error.message,
      );
    }
    const previewEffects =
      previewResolution.resolved.effects.length > 0 || shotHasMotionScene(shot)
        ? previewResolution.resolved.inputProps
        : undefined;

    let rendered;
    try {
      rendered = await config.previewRender({
        projectId: ctx.projectId,
        shotId,
        revisionId: headRevisionId,
        sessionId,
        declaredDocument: { ref: shot.renderer.document.ref, kind: shot.renderer.document.kind },
        config: previewConfig,
        seed: project.seed,
        durationInFrames: shot.time.durationInFrames,
        preview_mode,
        requirement,
        capabilityOverride,
        ...(previewEffects !== undefined ? { effectInputProps: previewEffects } : {}),
      });
    } catch (error) {
      return previewFailure(
        "render",
        readStructuredErrorCode(error) ?? "PREVIEW_RENDER_FAILED",
        `the in-process preview render refused for shot ${JSON.stringify(shotId)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    try {
      const output = rendered.output;
      if (output.kind !== "frames" || output.frames.length === 0) {
        return previewFailure(
          "render",
          "PREVIEW_RENDER_NO_ARTIFACT",
          `the in-process preview render produced no frame sequence for shot ${JSON.stringify(shotId)}.`,
        );
      }
      // Drive the frozen N05-06 lifecycle (created �?active �?record �?ended) and close it;
      // the artifact handle is captured before the terminal discard releases it.
      const { session, diagnostics } = runPreviewSession({
        sessionId,
        projectId: ctx.projectId,
        config: previewConfig,
        seed: project.seed,
        preview_mode,
        output,
      });
      const frames: PreviewFrame[] = output.frames.map((frame) => ({
        frame: frame.frame,
        contentHash: frame.contentHash,
        format: frame.format,
      }));
      discardPreviewSession(session);
      return {
        ok: true,
        mode: "preview",
        preview: true,
        artifactClass: PREVIEW_ARTIFACT_CLASS,
        shotId,
        sessionId,
        revisionId: headRevisionId,
        preview_mode,
        reference_eligible: false,
        frameCount: frames.length,
        frames,
        diagnostics,
      };
    } catch (error) {
      return previewFailure(
        "preview",
        error instanceof PreviewSessionError ? error.code : "PREVIEW_RENDER_FAILED",
        `the preview session refused for shot ${JSON.stringify(shotId)}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    } finally {
      // Ephemeral preview frames are removed on success, failure and timeout alike
      // (node §6.1: preview artifacts live in a temp directory and are cleaned).
      await rm(rendered.workDirectory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  return {
    async createShot(ctx, input) {
      const project = requireSessionProject(ctx, "createShot");
      assertHead(ctx, "createShot");

      const order = input.order ?? project.shots.length;
      const startFrame = deriveStartFrame(project.shots, order);
      const shotId = mintShotId(ctx.projectId, project.shots);

      const selection = await selectRenderer(defaultRequirement, { adapters });
      if (!selection.matched || selection.rendererId === null) {
        throw new RendererUnavailableError(
          `createShot: no v1 CORE renderer matched the default requirement for ${JSON.stringify(shotId)}`,
          selection.diagnostics,
        );
      }

      // ACR-FACTORY-FP04-001 §6 item 4: when the production default-document
      // seam supplies a binding, a new Shot binds to the admitted document and
      // creation refuses any binding whose document is not admitted for the
      // project (the FP02 `updateShot` check, extended to creation). Without the
      // seam the legacy synthetic-ref binding is kept for harness/test seams
      // (non-proof).
      const admittedBinding = config.defaultRendererBindingFor?.({
        projectId: ctx.projectId,
        rendererId: selection.rendererId,
        shotId,
      });
      let binding: RendererBindingEntity;
      if (admittedBinding !== undefined && admittedBinding !== null) {
        assertRendererDocumentAdmitted(connection, {
          projectId: ctx.projectId,
          rendererId: admittedBinding.rendererId,
          kind: admittedBinding.document.kind,
          ref: admittedBinding.document.ref,
        });
        binding = admittedBinding;
      } else {
        binding = buildBinding(selection.rendererId, shotId);
      }

      const shot = await commandApi.createShot({
        projectId: ctx.projectId,
        id: shotId,
        order,
        time: { startFrame, durationInFrames: input.durationFrames },
        renderer: binding,
        acceptance: defaultAcceptance,
        expectedHeadRevisionId: ctx.headRevisionId,
      });
      const headRevisionId = await commitAfterWrite(ctx);
      return { shot, headRevisionId };
    },

    async updateShot(ctx, input) {
      requireSessionShot(ctx, input.shotId, "updateShot");
      const op = input.op ?? "patch";

      if (op === "remove") {
        assertHead(ctx, "updateShot");
        if (input.patch !== undefined) {
          throw new CommandValidationError("updateShot", [
            '/patch: must be absent when op is "remove"',
          ]);
        }
        await commandApi.removeShot({
          projectId: ctx.projectId,
          shotId: input.shotId,
          expectedHeadRevisionId: ctx.headRevisionId,
        });
        // FP50 §6 item 5 (B4c): the advisory session cursor of a removed Shot is
        // dropped, so no stale frame is left behind.
        cursors.delete(`${ctx.projectId}:${input.shotId}`);
        const headRevisionId = await commitAfterWrite(ctx);
        return { shot: null, removed: true, headRevisionId };
      }

      if (input.patch === undefined) {
        throw new CommandValidationError("updateShot", ['/patch: is required when op is "patch"']);
      }

      // S4 (A07): a `libraryItem` request is a typed command at the update_shot
      // boundary. In P0 it may not be mixed with any other shot patch field;
      // Core materializes it and applies it through the SAME atomic entry the
      // Workbench uses. The request object is never persisted on the shot.
      const libraryItem = input.patch.libraryItem;
      if (libraryItem !== undefined) {
        const mixed = Object.keys(input.patch).filter((key) => key !== "libraryItem");
        if (mixed.length > 0) {
          throw new CommandValidationError("updateShot", [
            `/patch: libraryItem is a complete command request and cannot be mixed with other patch fields (${mixed.join(
              ", ",
            )}); put parameter changes inside libraryItem.parameters`,
          ]);
        }
        if (config.library === undefined) {
          throw new CommandValidationError("updateShot", [
            "/patch/libraryItem: this runtime has no Asset Library configured; a library pin cannot be applied.",
          ]);
        }
        const application = await applyLibraryPlanIfHead(
          {
            connection,
            assetLibrary: config.library.assetLibrary,
            casRoot: config.library.casRoot,
            ...(config.now !== undefined ? { now: config.now } : {}),
          },
          {
            projectId: ctx.projectId,
            targetShotId: input.shotId,
            itemPin: libraryItem.pin,
            expectedHeadRevisionId: ctx.headRevisionId,
            ...(libraryItem.parameters !== undefined ? { parameters: libraryItem.parameters } : {}),
            ...(libraryItem.mode !== undefined ? { mode: libraryItem.mode } : {}),
            ...(libraryItem.targetGroupId !== undefined
              ? { targetGroupId: libraryItem.targetGroupId }
              : {}),
            ...(libraryItem.template !== undefined ? { template: libraryItem.template } : {}),
            ...(ctx.applicationToken !== undefined
              ? { applicationToken: ctx.applicationToken }
              : {}),
            viewerScope: config.library.viewerScope ?? { projectId: ctx.projectId },
          },
        );
        return {
          shot: readShotEntity(connection, input.shotId),
          removed: false,
          headRevisionId: application.headRevisionId,
          libraryApplication: application,
        };
      }

      assertPatchKeys(input.patch);
      assertHead(ctx, "updateShot");

      // When `input.patch.capability` is absent, no Scene write or Studio sync can occur;
      // keep the existing command path unchanged.
      if (input.patch.capability === undefined) {
        const shot = await commandApi.updateShot({
          shotId: input.shotId,
          patch: input.patch,
          expectedHeadRevisionId: ctx.headRevisionId,
        });
        const headRevisionId = await commitAfterWrite(ctx);
        return { shot, removed: false, headRevisionId };
      }

      // FP52 §6 item 5.2 + ACR-SCENE-STUDIO-001 (Audit Finding 1): serialize the entire
      // Scene capability preparation + CAS write + Shot update + Revision commit + Studio
      // journal sync inside `getCommandLock(connection)` and a SINGLE `BEGIN IMMEDIATE`
      // SQLite transaction so concurrent commands cannot interleave and partial commits
      // are impossible.
      return getCommandLock(connection).runExclusive(() => {
        requireSessionShot(ctx, input.shotId, "updateShot");
        assertHead(ctx, "updateShot");

        const current = readShotEntity(connection, input.shotId);
        if (current === null) {
          throw new FacadeTargetNotFoundError("shot", input.shotId, "updateShot");
        }
        const durationFrames = input.patch!.time?.durationInFrames ?? current.time.durationInFrames;
        validateContentCapabilityPatch(
          config.contentComponentAllowList,
          input.patch!.capability,
          durationFrames,
        );
        // FP49 item 2: validate every `narration.speak` invocation before the
        // write. A refusal persists nothing (all-or-nothing).
        const narrationPaths = validateNarrationCapabilityPatch(
          input.patch!.capability,
          durationFrames,
        );
        if (narrationPaths.length > 0) {
          throw new CommandValidationError("updateShot", narrationPaths);
        }
        const declaresNarration = input.patch!.capability!.some((invocation) =>
          isNarrationCapabilityId(invocation.capabilityId),
        );
        if (
          declaresNarration &&
          (config.narrationDelivery === undefined || !config.narrationDelivery.isConfigured())
        ) {
          throw new CommandValidationError("updateShot", [
            "/capability: NARRATION_DELIVERY_NOT_CONFIGURED: this root has no narration delivery " +
              "port configured, so a narration.speak invocation cannot be accepted " +
              "(ACR-FACTORY-FP49-001 §6 item 3).",
          ]);
        }
        // FP50 §6 item 4 (B4b): refuse a patch that carries two or more
        // invocations of one single-instance family (camera.move / transition)
        // before any write; the issue names every offending index.
        assertSingleInstanceFamilies(input.patch!.capability);

        const head = getProjectHead(connection, ctx.projectId);
        const actualHeadRevisionId = head === null ? null : head.revisionId;
        if (actualHeadRevisionId !== ctx.headRevisionId) {
          throw new StaleRevisionError(
            "updateShot",
            ctx.projectId,
            ctx.headRevisionId,
            actualHeadRevisionId,
          );
        }

        // CAS writes inside `prepareSceneCapabilityPatch` execute BEFORE `BEGIN IMMEDIATE`
        // (FP52 §6 item 5.2 CAS-first ordering).
        const prepared = prepareSceneCapabilityPatch(
          ctx,
          current,
          actualHeadRevisionId,
          durationFrames,
          input.patch!.capability!,
        );
        const patch = { ...input.patch!, capability: prepared.capability };
        const bindingToWrite = prepared.binding;
        const studioSync = prepared.studioSync;
        const baseRevisionId = ctx.headRevisionId;

        connection.db.exec("BEGIN IMMEDIATE");
        try {
          const shot = executeUpdateShotBody(
            connection,
            {
              shotId: input.shotId,
              patch,
              expectedHeadRevisionId: ctx.headRevisionId,
            },
            { manageTransaction: false },
          );

          const updatedProject = readProjectEntity(connection, ctx.projectId);
          if (updatedProject === null) {
            throw new ProjectNotFoundError("commitRevisionIfHead", ctx.projectId);
          }

          let audioRef: string | null = null;
          let captionRef: string | null = null;
          try {
            audioRef = getAudioDocumentRef(connection, ctx.projectId, baseRevisionId);
            captionRef = getCaptionTrackRef(connection, ctx.projectId, baseRevisionId);
          } catch {
            audioRef = null;
            captionRef = null;
          }

          const candidateRevisionId = computeRevisionId(
            updatedProject as unknown as ProjectSnapshot,
            audioRef,
            captionRef,
          );
          let headRevisionId: string;
          if (candidateRevisionId === baseRevisionId) {
            headRevisionId = baseRevisionId;
          } else if (getRevision(connection, candidateRevisionId) !== null) {
            upsertProjectHead(connection, {
              projectId: ctx.projectId,
              revisionId: candidateRevisionId,
            });
            carrySceneBindings(
              connection,
              ctx.projectId,
              baseRevisionId,
              candidateRevisionId,
              updatedProject,
            );
            headRevisionId = candidateRevisionId;
          } else {
            const record = insertRevision(connection, {
              projectId: ctx.projectId,
              snapshot: updatedProject as unknown as ProjectSnapshot,
              parentRevisionId: baseRevisionId,
              audioDocumentRef: audioRef,
              captionTrackRef: captionRef,
            });
            carrySceneBindings(
              connection,
              ctx.projectId,
              baseRevisionId,
              record.revisionId,
              updatedProject,
            );
            headRevisionId = record.revisionId;
          }

          if (bindingToWrite !== null) {
            bindShotScene(connection, {
              projectId: ctx.projectId,
              shotId: input.shotId,
              revisionId: headRevisionId,
              sceneRef: bindingToWrite.sceneRef,
              sceneVersion: bindingToWrite.sceneVersion,
              sceneBytes: bindingToWrite.sceneBytes,
            });
          }

          if (studioSync !== null) {
            const nowIso =
              config.now !== undefined
                ? new Date(config.now()).toISOString()
                : new Date().toISOString();
            if (studioSync.aiBaseRef !== null) {
              upsertSceneAiBase(connection, {
                projectId: ctx.projectId,
                shotId: input.shotId,
                revisionId: headRevisionId,
                sceneRef: studioSync.aiBaseRef,
                updatedAt: nowIso,
              });
            }
            upsertSceneShotState(connection, {
              projectId: ctx.projectId,
              shotId: input.shotId,
              epochsJson: studioSync.epochsJson,
              redoStackJson: studioSync.redoStackJson,
              updatedAt: nowIso,
            });
            if (
              studioSync.recs !== null &&
              studioSync.touchedEpochsJson !== null &&
              headRevisionId !== baseRevisionId
            ) {
              // Fold monotonic `MAX(seq) + 1` into `opId` so repeating an identical
              // `R1 -> R2` content-addressed transition after rollback/undo never
              // collides on `UNIQUE(project_id, op_id)`.
              const seqRow = connection.db
                .prepare(
                  "SELECT COALESCE(MAX(seq), 0) + 1 AS nextSeq FROM scene_edit_journal WHERE project_id = ?",
                )
                .get(ctx.projectId) as unknown as { readonly nextSeq: number };
              const opSeed = canonicalizeSceneJson({
                shotId: input.shotId,
                baseRevisionId,
                resultRevisionId: headRevisionId,
                aiBaseRef: studioSync.aiBaseRef,
                nextSeq: seqRow.nextSeq,
              });
              const opHash = computeContentHash(sceneBytesOf(opSeed)).slice(
                "sha256:".length,
                "sha256:".length + 16,
              );
              const opId = `ai-${seqRow.nextSeq}-${opHash}`;
              appendSceneJournalEntry(connection, {
                projectId: ctx.projectId,
                shotId: input.shotId,
                compositionId: "main",
                opId,
                actor: "ai",
                groupId: opId,
                baseRevisionId,
                resultRevisionId: headRevisionId,
                recsJson: JSON.stringify(studioSync.recs),
                epochsJson: studioSync.touchedEpochsJson,
                overriddenJson:
                  studioSync.overridden.length > 0 ? JSON.stringify(studioSync.overridden) : null,
                createdAt: nowIso,
              });
            }
          }

          connection.db.exec("COMMIT");
          return { shot, removed: false, headRevisionId };
        } catch (error) {
          connection.db.exec("ROLLBACK");
          throw error;
        }
      });
    },

    async listShots(ctx) {
      // ACR-FACTORY-FP01-001 §6.1/§6.2: the read path must not serve current
      // state labelled with the caller's claimed head. A stale session fails
      // closed here exactly like a stale write (same `stale-revision` code).
      assertHead(ctx, "listShots");
      const shots = await commandApi.listShots({ projectId: ctx.projectId });
      return { shots, headRevisionId: ctx.headRevisionId };
    },

    readSessionHead(ctx) {
      const head = getProjectHead(connection, ctx.projectId);
      return head === null ? null : head.revisionId;
    },

    async renderTarget(ctx, input) {
      const target = resolveTargetRef(input.targetRef, ctx);
      if (target.kind === "project" && input.mode === "export") {
        if (this.exportProject === undefined) {
          throw new TargetRefError(
            input.targetRef,
            "project export is not configured on this facade",
          );
        }
        return this.exportProject(ctx);
      }
      if (target.kind !== "shot") {
        throw new TargetRefError(
          input.targetRef,
          `render requires a "shot:" target (or "project:" with mode="export"), got "${target.kind}"`,
        );
      }
      // FP16 (ACR-FACTORY-FP16-001 §6 items 1/2): the `mode` field selects exactly one of the
      // two wired paths. `preview` runs the in-process preview session and NEVER the atomic
      // export; `export` keeps the FP06/N05-05 delivery semantics unchanged.
      if (input.mode === "preview") {
        return renderPreviewTarget(ctx, target.shotId, input);
      }
      requireSessionShot(ctx, target.shotId, "render");
      const project =
        readCommittedProject(connection, ctx.projectId) ?? requireSessionProject(ctx, "render");
      const shot = project.shots.find((candidate) => candidate.id === target.shotId);
      if (!shot) {
        throw new FacadeTargetNotFoundError("shot", target.shotId, "render");
      }

      const requirement = config.requirementForShot?.(shot, project) ?? defaultRequirement;
      const capabilityOverride: CapabilityRendererOverride =
        input.renderer !== undefined
          ? { renderer: input.renderer, source: "render-tool-override" }
          : { renderer: shot.renderer.rendererId, source: "shot.renderer.binding" };
      const outputSpec = config.outputSpecForMode?.(input.mode) ?? config.outputSpec;

      // FP48 item 6: refuse a content-layer shot bound to a non-host document
      // before any export work begins.
      if (contentHostDocumentMismatch(ctx, shot)) {
        return {
          ok: false,
          stage: "validate",
          reason: CONTENT_HOST_DOCUMENT_REQUIRED,
          diagnostics: [
            createDiagnostic({
              phase: "encode",
              severity: "error",
              code: CONTENT_HOST_DOCUMENT_REQUIRED,
              message:
                `shot ${JSON.stringify(target.shotId)} carries content.*, narration.speak or motion.scene invocations but is bound to ` +
                `document ${JSON.stringify(shot.renderer.document.ref)}; rebind it to the admitted host document.`,
            }),
          ],
        };
      }

      // FP07 effect seam (ACR-FACTORY-FP07-001 §6 items 1�?): normalize the
      // Shot's persisted invocations and dispatch them through the renderer
      // module registry. An unsupported capability × binding pair fails closed
      // NOW, naming the pair, before any render/export work begins. The render
      // binding is the Shot's renderer id.
      const head = getProjectHead(connection, ctx.projectId);
      const effectResolution = resolveShotEffects(
        ctx,
        shot,
        project.composition,
        head === null ? "" : head.revisionId,
        project.seed,
      );
      if (!effectResolution.ok) {
        return capabilityEffectRefusal(effectResolution.error);
      }
      const resolvedEffects = effectResolution.resolved;

      // FP07 (ACR §6 item 4): populate the existing AI-11 derived-cache-key
      // components (no component added, AI-11 text unchanged) so the derived key
      // is no longer constant null and reflects the invocation params.
      const derivedInputs: RendererDerivedInputs = {
        renderedInputs: {
          assetHashes: [...effectResolution.casAssetHashes],
          rendererDocumentHash: shot.renderer.document.ref,
          projectRevisionHash: head === null ? "" : head.revisionId,
          capabilityParamsHashes: [...resolvedEffects.capabilityParamsHashes],
        },
        toolchainVersion: config.toolchainVersion,
        params: {
          mode: input.mode,
          width: project.composition.width,
          height: project.composition.height,
          fps: project.composition.fps,
          durationInFrames: shot.time.durationInFrames,
        },
        seed: project.seed,
      };

      // ACR-FACTORY-FP03-001 §6.2: the `sourceAssets = []` downgrade is removed.
      // The orchestrator independently resolves the Shot's declared document ref
      // from Project truth; the facade no longer guesses an asset list from
      // `cas_assets` and never passes an empty fallback.
      //
      // FP49 item 5: for a narrated shot, synthesize + measure + derive the audio
      // and caption documents BEFORE `performAtomicExport` (strictly before the
      // Remotion render), then thread them into the existing FP24/FP25 stages.
      const runShotExportCore = async (
        delivery: {
          readonly audio: AudioDeliveryRequest;
          readonly captions?: CaptionDeliveryRequest;
          readonly mixAndMuxInvoker: NonNullable<AtomicExportOptions["mixAndMuxInvoker"]>;
        } | null,
      ) => {
        const options: AtomicExportOptions = {
          requirement,
          adapters,
          exportInvoker: config.exportInvoker,
          toolchainVersion: config.toolchainVersion,
          outputSpec,
          finalArtifactDirectory: config.finalArtifactDirectory,
          capabilityOverride,
          derivedInputs,
          ...(resolvedEffects.effects.length > 0 || shotHasMotionScene(shot)
            ? { effectInputProps: resolvedEffects.inputProps }
            : {}),
          ...(delivery !== null
            ? {
                audio: delivery.audio,
                ...(delivery.captions ? { captions: delivery.captions } : {}),
                mixAndMuxInvoker: delivery.mixAndMuxInvoker,
              }
            : {}),
          ...(config.renderStep !== undefined ? { renderStep: config.renderStep } : {}),
          ...(config.exportOptions !== undefined ? { exportOptions: config.exportOptions } : {}),
          ...(config.now !== undefined ? { recordedAt: new Date(config.now()).toISOString() } : {}),
        };
        return performAtomicExport(connection, target.projectId, target.shotId, options);
      };

      const managedCasRoot = config.motionScene?.casRoot ?? config.narrationDelivery?.casRoot;
      if (managedCasRoot === undefined) {
        let narrationDelivery: {
          readonly audio: AudioDeliveryRequest;
          readonly captions?: CaptionDeliveryRequest;
          readonly mixAndMuxInvoker: NonNullable<AtomicExportOptions["mixAndMuxInvoker"]>;
        } | null = null;
        try {
          narrationDelivery = await prepareTimelineDelivery(
            ctx,
            [shot],
            "shot",
            new Map([[shot.id, 0]]),
            shot.time.durationInFrames,
            project.composition.fps,
          );
        } catch (error) {
          return narrationFailure(error, "validate");
        }
        return runShotExportCore(narrationDelivery);
      }

      // M2 unified production lifecycle: persist run BEFORE prepare/render, archive receipt & retention closure.
      let preparedDelivery: {
        readonly audio: AudioDeliveryRequest;
        readonly captions?: CaptionDeliveryRequest;
        readonly mixAndMuxInvoker: NonNullable<AtomicExportOptions["mixAndMuxInvoker"]>;
      } | null = null;
      let prepareError: unknown = null;
      let lastOutcome: Awaited<ReturnType<typeof performAtomicExport>> | undefined;
      const casStore = createCasByteStore(connection, managedCasRoot);
      const managed = await runManagedProduction(
        { connection, casRoot: managedCasRoot },
        {
          projectId: target.projectId,
          operation: "shot_export",
          context: { callerScope: "agent-facade.render" },
          requestPayload: {
            targetRef: input.targetRef,
            mode: input.mode,
            shotId: target.shotId,
            revisionId: ctx.headRevisionId,
          },
          baseRevisionId: ctx.headRevisionId,
        },
        {
          prepare: async () => {
            try {
              preparedDelivery = await prepareTimelineDelivery(
                ctx,
                [shot],
                "shot",
                new Map([[shot.id, 0]]),
                shot.time.durationInFrames,
                project.composition.fps,
              );
            } catch (error) {
              prepareError = error;
              throw error;
            }
            const deps: ProductionRetentionEntry[] = [];
            const addDependency = (ref: string | null | undefined) => {
              if (ref === undefined || ref === null || !isCasHash(ref)) return;
              if (deps.some((entry) => entry.objectRef === ref)) return;
              deps.push({
                objectRef: ref,
                role: "dependency",
                retentionClass: "required_original",
              });
            };
            if (preparedDelivery !== null) {
              // Narration / Scene delivery assets may be produced by a host port
              // outside the project CAS root; only objects this CAS really holds
              // are declared as retained dependencies.
              if (casStore.statObject(preparedDelivery.audio.audioDocumentRef) !== null) {
                addDependency(preparedDelivery.audio.audioDocumentRef);
              }
              for (const track of preparedDelivery.audio.tracks) {
                if (casStore.statObject(track.casRef) !== null) addDependency(track.casRef);
              }
              const captionTrackRef = preparedDelivery.captions?.captionTrackRef;
              if (captionTrackRef !== undefined && casStore.statObject(captionTrackRef) !== null) {
                addDependency(captionTrackRef);
              }
            }
            // The library binding document is a retained CAS object written by
            // the atomic application path; it belongs in the declared closure.
            addDependency(shot.libraryBindingRef);
            // Frozen execution plan (RA-13/RA-14): everything `execute` needs is
            // captured here and persisted in CAS before any render starts.
            const frozenPlan = {
              schemaVersion: 1,
              planKind: "shot_export",
              projectId: target.projectId,
              shotId: target.shotId,
              revisionId: ctx.headRevisionId,
              mode: input.mode,
              composition: { ...project.composition },
              projectSeed: project.seed,
              time: { ...shot.time },
              renderer: {
                rendererId: shot.renderer.rendererId,
                documentRef: shot.renderer.document.ref,
              },
              libraryBindingRef: shot.libraryBindingRef ?? null,
              capability: (shot.capability ?? []).map((invocation) => ({
                capabilityId: invocation.capabilityId,
                version: invocation.version,
                instanceId: invocation.instanceId ?? null,
                groupId: invocation.groupId ?? null,
                seedPolicy: invocation.seedPolicy ?? "legacy-index",
                target: invocation.target ?? null,
                params: invocation.params,
                time: invocation.time ?? null,
                seed: invocation.seed ?? null,
              })),
              hasAudio: preparedDelivery !== null,
              audioDocumentRef: preparedDelivery?.audio.audioDocumentRef ?? null,
              audioTrackRefs: preparedDelivery?.audio.tracks.map((track) => track.casRef) ?? [],
              captionTrackRef: preparedDelivery?.captions?.captionTrackRef ?? null,
              hostBuild: config.toolchainVersion,
            };
            return {
              resolvedSnapshot: frozenPlan,
              requiredDependencies: deps,
            };
          },
          execute: async (frozenPlan) => {
            // The executor consumes the persisted frozen plan. It never re-reads
            // the live project head: a head mutation after `prepare` cannot change
            // this attempt's inputs.
            if (
              frozenPlan["shotId"] !== target.shotId ||
              frozenPlan["revisionId"] !== ctx.headRevisionId
            ) {
              throw new Error("frozen shot plan identity mismatch");
            }
            const frozenAudioRef = frozenPlan["audioDocumentRef"] ?? null;
            if (frozenAudioRef !== (preparedDelivery?.audio.audioDocumentRef ?? null)) {
              throw new Error("frozen shot plan audio mismatch");
            }
            const outcome = await runShotExportCore(preparedDelivery);
            lastOutcome = outcome;
            if (!outcome.ok) {
              throw new Error(`${outcome.stage}:${outcome.reason}`);
            }
            const retentionEntries: ProductionRetentionEntry[] = [];
            let deliverableRef = outcome.receipt.finalArtifact.contentHash;
            if (existsSync(outcome.receipt.finalArtifact.path)) {
              const archived = casStore.putObject(readFileSync(outcome.receipt.finalArtifact.path));
              deliverableRef = archived.contentHash;
              retentionEntries.push({
                objectRef: deliverableRef,
                role: "deliverable",
                retentionClass: "required_original",
              });
            }
            if (outcome.receipt.audio !== undefined) {
              // Record declared dependencies held by this CAS; host-port assets
              // outside it are not retention objects of this production.
              if (casStore.statObject(outcome.receipt.audio.audioDocumentRef) !== null) {
                retentionEntries.push({
                  objectRef: outcome.receipt.audio.audioDocumentRef,
                  role: "dependency",
                  retentionClass: "required_original",
                });
              }
              for (const audioInput of outcome.receipt.audio.audioInputs) {
                if (casStore.statObject(audioInput.casRef) !== null) {
                  retentionEntries.push({
                    objectRef: audioInput.casRef,
                    role: "dependency",
                    retentionClass: "required_original",
                  });
                }
              }
            }
            return {
              value: outcome,
              executedIdentity: {
                compositionId: outcome.receipt.compositionId,
                executedDocumentRef: outcome.receipt.executedDocumentRef,
                rendererId: outcome.receipt.renderer.selectedRendererId,
              },
              resultManifest: {
                finalArtifactRef: deliverableRef,
                finalArtifactPath: outcome.receipt.finalArtifact.path,
                sizeBytes: outcome.receipt.finalArtifact.sizeBytes,
                durationSeconds: outcome.receipt.finalArtifact.durationSeconds,
                audioTrackCount: outcome.receipt.audio?.outputAudioTrackCount ?? 0,
              },
              receipt: outcome.receipt as unknown as Readonly<Record<string, unknown>>,
              retentionEntries,
            };
          },
        },
      );
      if (prepareError !== null) {
        return narrationFailure(prepareError, "validate");
      }
      if (managed.value !== undefined && managed.value.ok) {
        return {
          ...managed.value,
          receipt: {
            ...managed.value.receipt,
            productionRunId: managed.run.runId,
          },
        };
      }
      if (lastOutcome !== undefined) {
        return lastOutcome;
      }
      return {
        ok: false,
        stage: "export",
        reason: "EXPORT_KINOCUT_FAILED",
        diagnostics: [
          createDiagnostic({
            phase: "encode",
            severity: "error",
            code: "EXPORT_KINOCUT_FAILED",
            message: managed.error?.message ?? "managed shot export failed",
          }),
        ],
      };
    },

    async exportProject(ctx) {
      const project =
        readCommittedProject(connection, ctx.projectId) ??
        requireSessionProject(ctx, "exportProject");

      // FP48 items 5�?: resolve every Shot's effects ONCE and refuse fail-closed
      // (naming the shot / the unsupported pair) before any render, so a
      // project-level export keeps every effect instead of silently dropping it.
      const resolvedByShot = new Map<string, ReturnType<typeof resolveCapabilityEffects>>();
      const casHashesByShot = new Map<string, readonly string[]>();
      for (const shot of project.shots) {
        if (contentHostDocumentMismatch(ctx, shot)) {
          return {
            ok: false,
            stage: "validate",
            reason: CONTENT_HOST_DOCUMENT_REQUIRED,
            diagnostics: [
              createDiagnostic({
                phase: "encode",
                severity: "error",
                code: CONTENT_HOST_DOCUMENT_REQUIRED,
                message:
                  `shot ${JSON.stringify(shot.id)} carries content.*, narration.speak or motion.scene invocations but is bound to ` +
                  `document ${JSON.stringify(shot.renderer.document.ref)}; rebind it to the admitted host document.`,
              }),
            ],
          };
        }
        const resolution = resolveShotEffects(
          ctx,
          shot,
          project.composition,
          ctx.headRevisionId,
          project.seed,
        );
        if (!resolution.ok) {
          return {
            ok: false,
            stage: "selection",
            reason: resolution.error.code,
            diagnostics: [
              createDiagnostic({
                phase: "encode",
                severity: "error",
                code: resolution.error.code,
                message: resolution.error.message,
              }),
            ],
          };
        }
        if (resolution.resolved.effects.length > 0 || shotHasMotionScene(shot)) {
          resolvedByShot.set(shot.id, resolution.resolved);
        }
        if (resolution.casAssetHashes.length > 0) {
          casHashesByShot.set(shot.id, resolution.casAssetHashes);
        }
      }

      const head = getProjectHead(connection, ctx.projectId);
      // FP49 item 6: synthesize + derive the project-level narration over the
      // delivery timeline (scope `project`) BEFORE any render. A project with no
      // `narration.speak` invocation takes none of these steps: the FP26
      // assembly path (and its own sequence validation/failure code) is
      // untouched, so a no-narration project is byte-identical to the baseline.
      const runProjectAssemblyCore = async (
        delivery: {
          readonly audio: AudioDeliveryRequest;
          readonly captions?: CaptionDeliveryRequest;
          readonly mixAndMuxInvoker: NonNullable<AtomicExportOptions["mixAndMuxInvoker"]>;
        } | null,
      ) =>
        exportProjectAssembly(connection, ctx.projectId, ctx.headRevisionId, {
          requirement: defaultRequirement,
          adapters,
          exportInvoker: config.exportInvoker,
          toolchainVersion: config.toolchainVersion,
          outputSpec: config.outputSpec,
          finalArtifactDirectory: config.finalArtifactDirectory,
          ...(delivery !== null
            ? {
                audio: delivery.audio,
                ...(delivery.captions ? { captions: delivery.captions } : {}),
                mixAndMuxInvoker: delivery.mixAndMuxInvoker,
              }
            : {}),
          effectInputPropsForShot: (shot) => resolvedByShot.get(shot.id)?.inputProps,
          derivedInputsForShot: (shot) => ({
            renderedInputs: {
              assetHashes: [...(casHashesByShot.get(shot.id) ?? [])],
              rendererDocumentHash: shot.renderer.document.ref,
              projectRevisionHash: head === null ? "" : head.revisionId,
              capabilityParamsHashes: [
                ...(resolvedByShot.get(shot.id)?.capabilityParamsHashes ?? []),
              ],
            },
            toolchainVersion: config.toolchainVersion,
            params: {
              mode: "export",
              width: project.composition.width,
              height: project.composition.height,
              fps: project.composition.fps,
              durationInFrames: shot.time.durationInFrames,
            },
            seed: project.seed,
          }),
          ...(config.renderStep !== undefined ? { renderStep: config.renderStep } : {}),
          ...(config.exportOptions !== undefined ? { exportOptions: config.exportOptions } : {}),
          ...(config.now !== undefined ? { recordedAt: new Date(config.now()).toISOString() } : {}),
        });

      const needsTimelineAudio = project.shots.some(
        (shot) =>
          shotHasNarration(shot) ||
          shotHasMotionScene(shot) ||
          (config.motionScene?.mixAndMuxInvoker !== undefined && shotHasProceduralSfx(shot)),
      );
      const managedCasRoot = config.motionScene?.casRoot ?? config.narrationDelivery?.casRoot;
      if (managedCasRoot === undefined) {
        let projectNarration: {
          readonly audio: AudioDeliveryRequest;
          readonly captions?: CaptionDeliveryRequest;
          readonly mixAndMuxInvoker: NonNullable<AtomicExportOptions["mixAndMuxInvoker"]>;
        } | null = null;
        if (needsTimelineAudio) {
          try {
            const normalized = normalizeSequence(connection, ctx.projectId);
            if (!normalized.ok) {
              return {
                ok: false,
                stage: "validate",
                reason: "EXPORT_PROJECT_SEQUENCE_REJECTED",
                diagnostics: [
                  createDiagnostic({
                    phase: "encode",
                    severity: "error",
                    code: "EXPORT_PROJECT_SEQUENCE_REJECTED",
                    message: `${normalized.code}: ${normalized.message}`,
                  }),
                ],
              };
            }
            projectNarration = await prepareTimelineDelivery(
              ctx,
              project.shots,
              "project",
              new Map(
                normalized.sequence.spans.map((span) => [span.shotId, span.deliveryStartFrame]),
              ),
              normalized.sequence.totalFrames,
              project.composition.fps,
            );
          } catch (error) {
            return narrationFailure(error, "validate");
          }
        }
        return runProjectAssemblyCore(projectNarration);
      }

      // M2 unified production lifecycle for whole-project sequence assembly.
      let preparedProjectDelivery: {
        readonly audio: AudioDeliveryRequest;
        readonly captions?: CaptionDeliveryRequest;
        readonly mixAndMuxInvoker: NonNullable<AtomicExportOptions["mixAndMuxInvoker"]>;
      } | null = null;
      let sequenceRejection: { readonly code: string; readonly message: string } | null = null;
      let prepareError: unknown = null;
      let lastOutcome: Awaited<ReturnType<typeof exportProjectAssembly>> | undefined;
      const casStore = createCasByteStore(connection, managedCasRoot);
      const managed = await runManagedProduction(
        { connection, casRoot: managedCasRoot },
        {
          projectId: ctx.projectId,
          operation: "sequence_export",
          context: { callerScope: "agent-facade.exportProject" },
          requestPayload: {
            projectId: ctx.projectId,
            revisionId: ctx.headRevisionId,
            shotIds: project.shots.map((s) => s.id),
          },
          baseRevisionId: ctx.headRevisionId,
        },
        {
          prepare: async () => {
            if (needsTimelineAudio) {
              const normalized = normalizeSequence(connection, ctx.projectId);
              if (!normalized.ok) {
                sequenceRejection = normalized;
                throw new Error(`EXPORT_PROJECT_SEQUENCE_REJECTED: ${normalized.message}`);
              }
              try {
                preparedProjectDelivery = await prepareTimelineDelivery(
                  ctx,
                  project.shots,
                  "project",
                  new Map(
                    normalized.sequence.spans.map((span) => [span.shotId, span.deliveryStartFrame]),
                  ),
                  normalized.sequence.totalFrames,
                  project.composition.fps,
                );
              } catch (error) {
                prepareError = error;
                throw error;
              }
            }
            const deps: ProductionRetentionEntry[] = [];
            const addDependency = (ref: string | null | undefined) => {
              if (ref === undefined || ref === null || !isCasHash(ref)) return;
              if (deps.some((entry) => entry.objectRef === ref)) return;
              deps.push({
                objectRef: ref,
                role: "dependency",
                retentionClass: "required_original",
              });
            };
            if (preparedProjectDelivery !== null) {
              // Host-port narration assets outside the project CAS root are not
              // retention objects of this production.
              if (casStore.statObject(preparedProjectDelivery.audio.audioDocumentRef) !== null) {
                addDependency(preparedProjectDelivery.audio.audioDocumentRef);
              }
              for (const track of preparedProjectDelivery.audio.tracks) {
                if (casStore.statObject(track.casRef) !== null) addDependency(track.casRef);
              }
              const captionTrackRef = preparedProjectDelivery.captions?.captionTrackRef;
              if (captionTrackRef !== undefined && casStore.statObject(captionTrackRef) !== null) {
                addDependency(captionTrackRef);
              }
            }
            for (const projectShot of project.shots) {
              // Library binding documents are retained CAS objects of the shot.
              addDependency(projectShot.libraryBindingRef);
            }
            const frozenPlan = {
              schemaVersion: 1,
              planKind: "sequence_export",
              projectId: ctx.projectId,
              revisionId: ctx.headRevisionId,
              composition: { ...project.composition },
              projectSeed: project.seed,
              shotCount: project.shots.length,
              shots: project.shots.map((projectShot) => ({
                shotId: projectShot.id,
                order: projectShot.order,
                time: { ...projectShot.time },
                renderer: {
                  rendererId: projectShot.renderer.rendererId,
                  documentRef: projectShot.renderer.document.ref,
                },
                libraryBindingRef: projectShot.libraryBindingRef ?? null,
                capability: (projectShot.capability ?? []).map((invocation) => ({
                  capabilityId: invocation.capabilityId,
                  version: invocation.version,
                  instanceId: invocation.instanceId ?? null,
                  groupId: invocation.groupId ?? null,
                  seedPolicy: invocation.seedPolicy ?? "legacy-index",
                  params: invocation.params,
                  time: invocation.time ?? null,
                  seed: invocation.seed ?? null,
                })),
              })),
              hasAudio: preparedProjectDelivery !== null,
              audioDocumentRef: preparedProjectDelivery?.audio.audioDocumentRef ?? null,
              audioTrackRefs:
                preparedProjectDelivery?.audio.tracks.map((track) => track.casRef) ?? [],
              captionTrackRef: preparedProjectDelivery?.captions?.captionTrackRef ?? null,
              hostBuild: config.toolchainVersion,
            };
            return {
              resolvedSnapshot: frozenPlan,
              requiredDependencies: deps,
            };
          },
          execute: async (frozenPlan) => {
            // Consume the persisted frozen plan only; never re-resolve from head.
            if (
              frozenPlan["projectId"] !== ctx.projectId ||
              frozenPlan["revisionId"] !== ctx.headRevisionId
            ) {
              throw new Error("frozen sequence plan identity mismatch");
            }
            const frozenShotIds = frozenPlan["shots"];
            if (
              !Array.isArray(frozenShotIds) ||
              frozenShotIds.length !== project.shots.length ||
              frozenShotIds.some((entry, index) => {
                const shotEntry = entry as { readonly shotId?: unknown };
                return shotEntry.shotId !== project.shots[index]?.id;
              })
            ) {
              throw new Error("frozen sequence plan shot list mismatch");
            }
            const frozenAudioRef = frozenPlan["audioDocumentRef"] ?? null;
            if (frozenAudioRef !== (preparedProjectDelivery?.audio.audioDocumentRef ?? null)) {
              throw new Error("frozen sequence plan audio mismatch");
            }
            const outcome = await runProjectAssemblyCore(preparedProjectDelivery);
            lastOutcome = outcome;
            if (!outcome.ok) {
              throw new Error(`${outcome.stage}:${outcome.reason}`);
            }
            const retentionEntries: ProductionRetentionEntry[] = [];
            let deliverableRef = outcome.receipt.finalArtifact.contentHash;
            if (existsSync(outcome.receipt.finalArtifact.path)) {
              const archived = casStore.putObject(readFileSync(outcome.receipt.finalArtifact.path));
              deliverableRef = archived.contentHash;
              retentionEntries.push({
                objectRef: deliverableRef,
                role: "deliverable",
                retentionClass: "required_original",
              });
            }
            if (outcome.receipt.audio !== undefined) {
              if (casStore.statObject(outcome.receipt.audio.audioDocumentRef) !== null) {
                retentionEntries.push({
                  objectRef: outcome.receipt.audio.audioDocumentRef,
                  role: "dependency",
                  retentionClass: "required_original",
                });
              }
              for (const audioInput of outcome.receipt.audio.audioInputs) {
                if (casStore.statObject(audioInput.casRef) !== null) {
                  retentionEntries.push({
                    objectRef: audioInput.casRef,
                    role: "dependency",
                    retentionClass: "required_original",
                  });
                }
              }
            }
            return {
              value: outcome,
              executedIdentity: {
                projectId: outcome.receipt.projectId,
                revisionId: outcome.receipt.revisionId,
                shotCount: outcome.receipt.shots.length,
                totalFrames: outcome.receipt.totalFrames,
              },
              resultManifest: {
                finalArtifactRef: deliverableRef,
                finalArtifactPath: outcome.receipt.finalArtifact.path,
                sizeBytes: outcome.receipt.finalArtifact.sizeBytes,
                durationSeconds: outcome.receipt.finalArtifact.durationSeconds,
                audioTrackCount: outcome.receipt.audio?.outputAudioTrackCount ?? 0,
              },
              receipt: outcome.receipt as unknown as Readonly<Record<string, unknown>>,
              retentionEntries,
            };
          },
        },
      );
      const rejectedSequence = sequenceRejection as {
        readonly code: string;
        readonly message: string;
      } | null;
      if (rejectedSequence !== null) {
        return {
          ok: false,
          stage: "validate",
          reason: "EXPORT_PROJECT_SEQUENCE_REJECTED",
          diagnostics: [
            createDiagnostic({
              phase: "encode",
              severity: "error",
              code: "EXPORT_PROJECT_SEQUENCE_REJECTED",
              message: `${rejectedSequence.code}: ${rejectedSequence.message}`,
            }),
          ],
        };
      }
      if (prepareError !== null) {
        return narrationFailure(prepareError, "validate");
      }
      if (managed.value !== undefined && managed.value.ok) {
        return {
          ...managed.value,
          receipt: {
            ...managed.value.receipt,
            productionRunId: managed.run.runId,
          },
        };
      }
      if (lastOutcome !== undefined) {
        return lastOutcome;
      }
      return {
        ok: false,
        stage: "export",
        reason: "EXPORT_PROJECT_KINOCUT_FAILED",
        diagnostics: [
          createDiagnostic({
            phase: "encode",
            severity: "error",
            code: "EXPORT_PROJECT_KINOCUT_FAILED",
            message: managed.error?.message ?? "managed sequence export failed",
          }),
        ],
      };
    },

    async validateTarget(ctx, input): Promise<DeliveryGateRun> {
      const target = resolveTargetRef(input.targetRef, ctx);
      const project = requireSessionProject(ctx, "validate");

      let shot: ShotEntity | null = null;
      let durationInFrames = project.composition.durationInFrames;
      // FP51-FIX-01 part A: an `artifact:` target is measured against the
      // publication revision of the shot that produced it, never the default
      // composition. `shot:` targets keep the current head revision.
      let measurementRevisionId = ctx.headRevisionId;
      if (target.kind === "shot") {
        requireSessionShot(ctx, target.shotId, "validate");
        const loaded = readShotEntity(connection, target.shotId);
        if (loaded === null) {
          throw new FacadeTargetNotFoundError("shot", target.shotId, "validate");
        }
        shot = loaded;
        durationInFrames = loaded.time.durationInFrames;
      } else if (target.kind === "project") {
        const normalized = normalizeSequence(connection, ctx.projectId);
        if (normalized.ok && normalized.sequence.totalFrames > 0) {
          durationInFrames = normalized.sequence.totalFrames;
        }
      } else if (target.kind === "artifact") {
        const producer = resolveArtifactProducer(connection, ctx.projectId, target.artifactRef);
        shot = producer.shot;
        durationInFrames = producer.shot.time.durationInFrames;
        measurementRevisionId = producer.revisionId;
      }

      const expectedSpec = deliverySpecFor({
        projectId: ctx.projectId,
        shotId: shot === null ? null : shot.id,
        composition: project.composition,
        durationInFrames,
        shot,
      });

      const probe = await config.artifactProbe({
        targetRef: input.targetRef,
        projectId: ctx.projectId,
        shotId: shot === null ? null : shot.id,
        expectedSpec,
      });

      const run = evaluateDeliveryContainer({
        renderedArtifactRef: probe.renderedArtifactRef,
        expectedSpec,
        facts: probe.facts,
      });
      if (config.registry !== undefined) {
        registerDeliveryGateRun(config.registry, run);
      }

      // FP49 item 9: when the delivered artifact carries a caption block, run
      // the FP25 caption delivery gate on the published sidecar and the
      // CaptionTrack (re-read from CAS). Missing/unreadable evidence is the
      // gate's own fail-closed result, never a silently skipped check.
      const captionRefs = deliveredCaptionRefs(probe.renderedArtifactRef.casRef);
      let mergedRun = run;
      if (captionRefs !== null) {
        const captionRun = evaluateDeliveredCaptionGate(
          captionRefs,
          durationInFrames,
          project.composition.fps,
        );
        if (config.registry !== undefined) {
          registerCaptionGateRun(config.registry, captionRun);
        }
        mergedRun = {
          ...run,
          entries: [...run.entries, ...captionRun.entries],
          verdict: run.verdict === "fail" || captionRun.verdict === "fail" ? "fail" : "pass",
          blockedBy: [
            ...run.blockedBy,
            ...captionRun.blockedBy,
          ] as unknown as DeliveryGateRun["blockedBy"],
        };
      }

      // FP48 item 9: on the default path, also run the FP12 measurement
      // producers over the rendered shot artifact and merge their typed checks
      // alongside the container facts. An unmeasured check is reported `n/a`,
      // NEVER as a pass (the "measured nothing but reported pass" defect).
      if (
        (shot !== null || target.kind === "project") &&
        config.measureShotArtifact !== undefined
      ) {
        const measured = await config.measureShotArtifact({
          projectId: ctx.projectId,
          shotId: shot !== null ? shot.id : `project:${ctx.projectId}`,
          revisionId: measurementRevisionId,
          renderedArtifactRef: probe.renderedArtifactRef,
          expectedSpec,
        });
        const measuredEntries = measured.checks.map((check) =>
          measuredCheckToEntry(check, probe.renderedArtifactRef),
        );
        if (measured.artifactRef !== undefined) {
          if (measured.artifactRef.casRef !== probe.renderedArtifactRef.casRef) {
            throw new MeasurementArtifactMismatchError(
              probe.renderedArtifactRef.casRef,
              measured.artifactRef.casRef,
            );
          }
        }
        if (measuredEntries.length > 0 && config.registry !== undefined) {
          config.registry.register(measuredEntries);
        }
        // FP51-FIX-02 option A: `results` follows the merged real entries, so the two
        // arrays of one response agree on every shared check id.
        const mergedEntries = mergeEntriesByCheckId(mergedRun.entries, measuredEntries);
        const alignedResults = alignResultsWithEntries(mergedRun.results, mergedEntries);
        // FP51-FIX-02 part V: judge the aggregate again after the measurements.
        const judged = rejudgeVerdictAfterMeasurement(mergedRun, alignedResults);
        return {
          ...mergedRun,
          results: alignedResults,
          entries: mergedEntries,
          verdict: judged.verdict,
          blockedBy: judged.blockedBy,
        };
      }
      return mergedRun;
    },

    async cameraMove(ctx, input) {
      const invocation: CapabilityInvocation = {
        capabilityId: CAMERA_MOVE_CAPABILITY_ID,
        version: capabilityVersionFor(CAMERA_MOVE_CAPABILITY_ID, "camera_move"),
        params: {
          direction: input.direction,
          durationInFrames: input.durationFrames,
          // FP08: `amount` is a registered closed-range optional ratio; include
          // it only when supplied so the registry default applies otherwise.
          ...(input.amount !== undefined ? { amount: input.amount } : {}),
        },
        time: buildCapabilityTime(
          ctx,
          input.shotId,
          input.durationFrames,
          "camera_move",
          input.easing,
        ),
      };
      return applyCapability(ctx, input.shotId, invocation);
    },

    async transition(ctx, input) {
      const invocation: CapabilityInvocation = {
        capabilityId: TRANSITION_CAPABILITY_ID,
        version: capabilityVersionFor(TRANSITION_CAPABILITY_ID, "transition"),
        params: { style: input.kind, durationInFrames: input.durationFrames },
        time: buildCapabilityTime(
          ctx,
          input.shotId,
          input.durationFrames,
          "transition",
          input.easing,
        ),
      };
      return applyCapability(ctx, input.shotId, invocation);
    },

    async findRecipe(ctx, input) {
      if (ctx.projectId.length === 0) {
        throw new FacadeTargetNotFoundError("project", ctx.projectId, "find_recipe");
      }
      const recipes = findRecipe({ freeText: input.query });
      // S4 (A07/RA-09): query BOTH the recipe registry and the exact-pin Asset
      // Library visible to this project/workspace. Pins come from the store
      // itself — never parsed out of a description string.
      const libraryItems =
        config.library !== undefined
          ? libraryCandidatesFor(
              config.library.assetLibrary,
              config.library.viewerScope ?? { projectId: ctx.projectId },
              input.query,
            )
          : [];
      const hasUsableLibraryItem = libraryItems.some(
        (candidate) => candidate.status === "ready" || candidate.status === "review-pending",
      );
      if (recipes.length > 0 || hasUsableLibraryItem) {
        return { recipes, libraryItems };
      }
      // A typed capability gap: what is missing is honestly classified instead
      // of always demanding `vcg.vector.scene`.
      return {
        recipes,
        libraryItems,
        assetGap: buildAssetGap(libraryItems, input.query),
      };
    },

    /**
     * FP50 §6 item 5 (B4c): `set_time` is an ADVISORY, session-scoped cursor.
     * It is held in memory only, changes no render, validate or export output, is
     * lost on restart and is not part of any revision or Project truth. The
     * removed-shot path drops the entry so no stale frame survives.
     */
    async setTime(ctx, input) {
      cursors.set(`${ctx.projectId}:${input.shotId}`, input.frame);
      return { cursor: { shotId: input.shotId, frame: input.frame } };
    },

    /**
     * FP50 §6 item 5 (B4c): reads the advisory session cursor for a shot, or
     * `undefined` when unset (including after the shot was removed).
     */
    currentTime(ctx, shotId) {
      return cursors.get(`${ctx.projectId}:${shotId}`);
    },
  };
}

/** Re-exported for tests/proofs: the default requirement Core selects from. */
export { DEFAULT_RENDERER_REQUIREMENT as CORE_DEFAULT_RENDERER_REQUIREMENT };
