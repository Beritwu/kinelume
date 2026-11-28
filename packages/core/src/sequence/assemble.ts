// FP26-sequence-assembly-transitions — project-level assembly and export.
//
// Authority:
//   - ACR-FACTORY-FP26-001 (APPROVED 2026-10-15) §6 item 2 and owner decisions
//     (c)/(d): the whole project is composed into ONE delivery inside the single
//     Remotion host, one project-level receipt records every shot composition and
//     the sequence order, invalid sequences fail closed BEFORE any render, and no
//     second FFmpeg call point is introduced.
//   - docs/construction/VM-FACTORY-001/FP26-sequence-assembly-transitions.md
//     §6/§9/§10/§11.
//
// `exportProject(projectId, revisionId)`:
//   1. `normalizeSequence` (a pure derived view) runs FIRST. A typed sequence
//      error fails the whole export closed before a single frame is rendered.
//   2. Every shot in the normalized order is rendered through the injected
//      document-driven RenderStep (real Remotion in production).
//   3. The overlap region declared by each `transitionOut` is composited by the
//      frame-pure transition component (./transition-component.js), producing the
//      assembled delivery frame list.
//   4. ONE kinocut invocation (the sole FFmpeg call point, I-13) encodes the
//      delivery as a single MP4.
//   5. A project-level receipt records every shot composition id and the order,
//      and the AI-12 edges (shot → render_job → composition → final_artifact) are
//      committed atomically with one publication revision.
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

import { createDiagnostic, type DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import {
  computeSnapshotHash,
  getProjectHead,
  getRevision,
  isKnownAssetReference,
  putCaptionSidecar,
  recordEdge,
  traceLineage,
  type ProjectStoreConnection,
  type RevisionRecord,
} from "@motion/project-store";

import { createProjectCommandApi } from "../commands/index.js";
import { readProjectEntity, readShotEntity } from "../commands/read-model.js";
import type { ShotEntity } from "../commands/types.js";
import { isContentHash, type RendererAdapter } from "../renderer-adapter/index.js";
import {
  selectRenderer,
  type CapabilityRendererOverride,
  type RendererDerivedInputs,
  type RendererProbe,
  type RendererRequirement,
} from "../renderer-selection/index.js";
import type {
  AudioDeliveryRequest,
  AudioMixMuxInvoker,
  CaptionDeliveryRequest,
  ExportArtifactRef,
  ExportFailureStage,
  ExportInvocationRequest,
  ExportInvocationSummary,
  ExportInvoker,
  ExportInvokerOptions,
  ExportOutputSpec,
  ExportReceiptAudio,
  ExportReceiptCaptions,
  ExportReceiptChainNode,
  RenderedArtifact,
  RenderStep,
  RenderStepContext,
  RenderStepResult,
} from "../export-orchestration/index.js";
import {
  readStructuredErrorCode,
  sha256OfFile,
  sha256OfText,
} from "../export-orchestration/index.js";
import {
  captionReceiptFromPlan,
  planCaptionStage,
  publishCaptionSidecar,
  runAudioStage,
  type CaptionStagePlan,
} from "../export-orchestration/delivery-stages.js";
import { assertPreviewNotDeliverable } from "../preview-session/index.js";
import type { SequenceSpan } from "./normalize.js";
import { normalizeSequence } from "./normalize.js";
import { decodePng, encodePng, SequenceImageError } from "./png.js";
import { blendRgbaFrames, transitionOverlapWeight } from "./transition-component.js";

/** The stable diagnostic codes emitted by the project assembly. */
export const EXPORT_PROJECT_DIAGNOSTIC_CODES = [
  "EXPORT_PROJECT_INVALID_OPTIONS",
  "EXPORT_PROJECT_SEQUENCE_REJECTED",
  "EXPORT_PROJECT_ARTIFACT_MISSING",
  "EXPORT_PROJECT_ARTIFACT_INTEGRITY_MISMATCH",
  "EXPORT_PROJECT_TRANSITION_FAILED",
  "EXPORT_PROJECT_KINOCUT_FAILED",
  "EXPORT_PROJECT_PUBLISH_FAILED",
  "EXPORT_PROJECT_COMMIT_FAILED",
  "EXPORT_PROJECT_COMPLETED",
] as const;

/** One member of {@link EXPORT_PROJECT_DIAGNOSTIC_CODES}. */
export type ExportProjectDiagnosticCode = (typeof EXPORT_PROJECT_DIAGNOSTIC_CODES)[number];

/** One shot's entry in the project-level receipt (composition + order). */
export interface ProjectReceiptShotEntry {
  readonly shotId: string;
  readonly order: number;
  readonly compositionId: string;
  readonly renderJobId: string;
  readonly executionDocumentRef: string;
  readonly renderedArtifacts: readonly string[];
  readonly transitionOut: SequenceSpan["transitionOut"];
  readonly overlapWithNextFrames: number;
  readonly deliveryStartFrame: number;
  readonly deliveryFrameCount: number;
}

/** The project-level receipt (AI-12 edges to the final artifact, AI-13 atomic publication). */
export interface ProjectReceipt {
  readonly projectId: string;
  readonly revisionId: string;
  readonly fps: number;
  readonly totalFrames: number;
  /** One entry per shot, in normalized order. */
  readonly shots: readonly ProjectReceiptShotEntry[];
  /** The AI-12 chain: the ordered shots → final_artifact. */
  readonly chain: readonly ExportReceiptChainNode[];
  readonly kinocut: ExportInvocationSummary;
  readonly finalArtifact: ExportArtifactRef;
  readonly diagnostics: readonly DiagnosticEnvelope[];
  /** FP49 additive audio block: present only when project audio was delivered. */
  readonly audio?: ExportReceiptAudio;
  /** FP49 additive caption block: present only when project captions were delivered. */
  readonly captions?: ExportReceiptCaptions;
  /** M2 persistent production run ID when executed through `runManagedProduction`. */
  readonly productionRunId?: string;
}

/** A successful project export. */
export interface ExportProjectSuccess {
  readonly ok: true;
  readonly receipt: ProjectReceipt;
}

/** A failed project export (no Project-state change). */
export interface ExportProjectFailure {
  readonly ok: false;
  readonly stage: ExportFailureStage;
  readonly reason: string;
  readonly diagnostics: readonly DiagnosticEnvelope[];
}

/** The discriminated project-export outcome. */
export type ExportProjectOutcome = ExportProjectSuccess | ExportProjectFailure;

/** Options for {@link exportProject}. */
export interface ExportProjectOptions {
  readonly requirement: RendererRequirement;
  readonly adapters: readonly RendererAdapter[];
  readonly exportInvoker: ExportInvoker;
  readonly toolchainVersion: string;
  readonly outputSpec: ExportOutputSpec;
  readonly finalArtifactDirectory: string;
  readonly renderStep?: RenderStep;
  readonly capabilityOverrideForShot?: (shot: ShotEntity) => CapabilityRendererOverride;
  readonly derivedInputsForShot?: (shot: ShotEntity) => RendererDerivedInputs;
  /**
   * FP48 (ACR-FACTORY-FP48-001 §6 item 5): the renderer-neutral capability-effect
   * input contribution for one Shot, resolved by the caller through the FP07
   * effect seam. Forwarded into the per-shot {@link RenderStepContext}; without it
   * project-level export silently drops every effect.
   */
  readonly effectInputPropsForShot?: (
    shot: ShotEntity,
  ) => Readonly<Record<string, unknown>> | undefined;
  readonly probe?: RendererProbe;
  readonly exportOptions?: ExportInvokerOptions;
  readonly recordedAt?: string;
  /**
   * FP49 (ACR-FACTORY-FP49-001 §6 item 6): the additive project-level audio
   * delivery. When present the shared FP24 mix+mux stage runs after the single
   * kinocut encode and before the atomic publish; the mixed artifact becomes the
   * delivered artifact and `ProjectReceipt.audio` is recorded.
   */
  readonly audio?: AudioDeliveryRequest;
  /** The injected FP24 mix+mux seam (required when {@link audio} is present). */
  readonly mixAndMuxInvoker?: AudioMixMuxInvoker;
  /** FP49: the additive project-level caption sidecar delivery. */
  readonly captions?: CaptionDeliveryRequest;
}

function diagnostic(
  code: ExportProjectDiagnosticCode,
  severity: "error" | "warning" | "info",
  message: string,
): DiagnosticEnvelope {
  return createDiagnostic({ phase: "encode", severity, code, message });
}

function failure(
  stage: ExportFailureStage,
  reason: ExportProjectDiagnosticCode | string,
  message: string,
): ExportProjectFailure {
  return {
    ok: false,
    stage,
    reason,
    diagnostics: [diagnostic(reason as ExportProjectDiagnosticCode, "error", message)],
  };
}

function tryUnlink(path: string): void {
  try {
    if (existsSync(path)) {
      unlinkSync(path);
    }
  } catch {
    // best-effort cleanup only
  }
}

/** One frame of the assembled delivery. */
interface DeliveryFrame {
  readonly path: string;
  readonly contentHash: string;
}

/** Render one shot through the injected document-driven render step. */
async function renderShot(
  connection: ProjectStoreConnection,
  projectId: string,
  revisionId: string,
  seed: number,
  composition: { readonly width: number; readonly height: number; readonly fps: number },
  requirement: RendererRequirement,
  adapters: readonly RendererAdapter[],
  renderStep: RenderStep,
  shot: ShotEntity,
  options: ExportProjectOptions,
): Promise<
  | {
      ok: true;
      artifacts: readonly RenderedArtifact[];
      executedDocumentRef: string;
      renderJobId: string;
      compositionId: string;
    }
  | ExportProjectFailure
> {
  const declaredDocumentRef = shot.renderer.document.ref;
  if (!isKnownAssetReference(connection, declaredDocumentRef)) {
    return failure(
      "validate",
      "EXPORT_PROJECT_SEQUENCE_REJECTED",
      `The Shot's declared renderer document ${JSON.stringify(declaredDocumentRef)} is not a known asset reference.`,
    );
  }
  const capabilityOverride: CapabilityRendererOverride = options.capabilityOverrideForShot?.(
    shot,
  ) ?? {
    renderer: shot.renderer.rendererId,
    source: "shot.renderer.binding",
  };
  const selection = await selectRenderer(requirement, {
    adapters,
    capabilityOverride,
    ...(options.derivedInputsForShot !== undefined
      ? { derivedInputs: options.derivedInputsForShot(shot) }
      : {}),
    ...(options.probe !== undefined ? { probe: options.probe } : {}),
  });
  if (
    !selection.matched ||
    selection.adapter === null ||
    selection.rendererId === null ||
    selection.selectionProvenance === null
  ) {
    return failure(
      "selection",
      "EXPORT_PROJECT_ARTIFACT_MISSING",
      `No renderer matched for shot ${JSON.stringify(shot.id)}.`,
    );
  }
  // FP48 item 5: forward the Shot's resolved effect contribution so the project
  // path renders exactly what the single-shot path renders.
  const effectInputProps = options.effectInputPropsForShot?.(shot);
  const context: RenderStepContext = {
    projectId,
    shotId: shot.id,
    revisionId,
    declaredDocument: { ref: declaredDocumentRef, kind: shot.renderer.document.kind },
    time: { startFrame: shot.time.startFrame, durationInFrames: shot.time.durationInFrames },
    config: {
      fps: composition.fps,
      width: composition.width,
      height: composition.height,
      durationInFrames: shot.time.durationInFrames,
    },
    seed,
    ...(effectInputProps !== undefined ? { effectInputProps } : {}),
  };
  let result: RenderStepResult | readonly RenderedArtifact[];
  try {
    result = await renderStep(selection, context);
  } catch (error) {
    const reason = readStructuredErrorCode(error) ?? "EXPORT_PROJECT_ARTIFACT_MISSING";
    return failure(
      "render",
      "EXPORT_PROJECT_ARTIFACT_MISSING",
      `Render step refused (${reason}): ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (Array.isArray(result)) {
    return failure(
      "render",
      "EXPORT_PROJECT_ARTIFACT_MISSING",
      "Render step returned bare artifacts with no executed-document evidence.",
    );
  }
  const stepResult = result as RenderStepResult;
  const executedDocumentRef = stepResult.executedDocument?.ref;
  if (typeof executedDocumentRef !== "string" || executedDocumentRef.length === 0) {
    return failure(
      "render",
      "EXPORT_PROJECT_ARTIFACT_MISSING",
      "Render step returned no executed-document evidence.",
    );
  }
  if (executedDocumentRef !== declaredDocumentRef) {
    return failure(
      "render",
      "EXPORT_PROJECT_ARTIFACT_MISSING",
      `Executed document ${JSON.stringify(executedDocumentRef)} != declared ${JSON.stringify(declaredDocumentRef)}.`,
    );
  }
  const artifacts = stepResult.artifacts;
  if (artifacts.length !== shot.time.durationInFrames) {
    return failure(
      "render",
      "EXPORT_PROJECT_ARTIFACT_MISSING",
      `Shot ${JSON.stringify(shot.id)} rendered ${artifacts.length} frames but declares ${shot.time.durationInFrames}.`,
    );
  }
  for (const artifact of artifacts) {
    if (!existsSync(artifact.path) || !artifactIntegrityOk(artifact)) {
      return failure(
        "render",
        "EXPORT_PROJECT_ARTIFACT_INTEGRITY_MISMATCH",
        `Rendered artifact ${artifact.path} is missing or does not match its content hash.`,
      );
    }
    try {
      assertPreviewNotDeliverable({
        lifetime: "persistent",
        class: "delivery-artifact",
        preview: artifact.preview === true,
      });
    } catch (error) {
      return failure(
        "publish",
        "EXPORT_PROJECT_SEQUENCE_REJECTED",
        `preview-classed artifact refused: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const compositionId = sha256OfText(
    JSON.stringify({
      projectId,
      shotId: shot.id,
      executedDocumentRef,
      renderedArtifacts: artifacts.map((a) => a.contentHash),
      rendererId: selection.rendererId,
      rendererVersion: selection.rendererVersion ?? "",
      toolchainVersion: options.toolchainVersion,
      seed,
    }),
  );
  const renderJobId = `render-job:${projectId}:${shot.id}:${compositionId}`;
  return { ok: true, artifacts, executedDocumentRef, renderJobId, compositionId };
}

function artifactIntegrityOk(artifact: RenderedArtifact): boolean {
  return (
    isContentHash(artifact.contentHash) &&
    existsSync(artifact.path) &&
    sha256OfFile(artifact.path) === artifact.contentHash
  );
}

/**
 * Compose the assembled delivery frame list from the per-shot rendered frames and
 * the declared transitions. Every overlap frame is produced by the frame-pure
 * transition component and written to `blendDir` as a PNG.
 */
function assembleDeliveryFrames(
  spans: readonly SequenceSpan[],
  perShot: readonly (readonly RenderedArtifact[])[],
  blendDir: string,
): DeliveryFrame[] {
  const frames: DeliveryFrame[] = [];
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i] as SequenceSpan;
    const own = perShot[i] as readonly RenderedArtifact[];
    const incomingOverlap = i === 0 ? 0 : (spans[i - 1] as SequenceSpan).overlapWithNextFrames;
    const outgoingOverlap = span.overlapWithNextFrames;
    const ownEnd = own.length - outgoingOverlap;
    for (let f = incomingOverlap; f < ownEnd; f += 1) {
      frames.push(own[f] as RenderedArtifact);
    }
    if (outgoingOverlap > 0 && span.transitionOut !== null) {
      const transition = span.transitionOut;
      const next = perShot[i + 1] as readonly RenderedArtifact[];
      for (let j = 0; j < outgoingOverlap; j += 1) {
        const outgoingFrame = decodePng(
          readFileSync((own[own.length - outgoingOverlap + j] as RenderedArtifact).path),
        );
        const incomingFrame = decodePng(readFileSync((next[j] as RenderedArtifact).path));
        const blended = blendRgbaFrames(
          outgoingFrame,
          incomingFrame,
          transitionOverlapWeight(transition.kind, j, transition.overlapFrames),
        );
        const path = join(blendDir, `blend-${i}-${j}.png`);
        writeFileSync(path, encodePng(blended));
        frames.push({ path, contentHash: sha256OfFile(path) });
      }
    }
  }
  return frames;
}

/** Build the single-delivery kinocut timeline over the assembled frame list. */
function buildSequenceTimeline(
  frames: readonly DeliveryFrame[],
  composition: { width: number; height: number; fps: number },
  totalFrames: number,
  format: string | undefined,
  quality: string | undefined,
): Record<string, unknown> {
  const frameDurationSeconds = 1 / composition.fps;
  return {
    width: composition.width,
    height: composition.height,
    duration: totalFrames / composition.fps,
    tracks: [
      {
        type: "video",
        clips: frames.map((frame) => ({ source: frame.path, duration: frameDurationSeconds })),
      },
    ],
    export: {
      ...(format !== undefined ? { format } : {}),
      ...(quality !== undefined ? { quality } : {}),
    },
  };
}

async function commitPublicationRevision(
  connection: ProjectStoreConnection,
  projectId: string,
  expectedHeadRevisionId: string | null,
): Promise<RevisionRecord> {
  const commands = createProjectCommandApi(connection);
  if (expectedHeadRevisionId === null) {
    return commands.commitRevision({ projectId });
  }
  const project = readProjectEntity(connection, projectId);
  if (project === null) {
    throw new Error(`Project ${JSON.stringify(projectId)} vanished before its publication commit.`);
  }
  const targetRevisionId = computeSnapshotHash(project);
  if (targetRevisionId === expectedHeadRevisionId) {
    const head = getRevision(connection, expectedHeadRevisionId);
    if (head === null) {
      throw new Error(`Head revision ${expectedHeadRevisionId} could not be read back.`);
    }
    return head;
  }
  const existing = getRevision(connection, targetRevisionId);
  if (existing !== null) {
    await commands.setProjectHeadIfHead({ projectId, expectedHeadRevisionId, targetRevisionId });
    return existing;
  }
  return commands.commitRevisionIfHead({ projectId, expectedHeadRevisionId });
}

function publishArtifact(
  producedPath: string,
  contentHash: string,
  finalArtifactDirectory: string,
  format: string,
): { path: string; createdNew: boolean } {
  const digest = contentHash.slice("sha256:".length);
  const extension = extname(producedPath).replace(/^\./, "") || format;
  const finalPath = join(finalArtifactDirectory, `${digest}.${extension}`);
  if (existsSync(finalPath)) {
    if (sha256OfFile(finalPath) === contentHash) {
      unlinkSync(producedPath);
      return { path: finalPath, createdNew: false };
    }
    throw new Error(
      `content-addressed destination ${finalPath} already holds different content; refusing to overwrite it`,
    );
  }
  renameSync(producedPath, finalPath);
  return { path: finalPath, createdNew: true };
}

/**
 * Compose every Shot of `projectId` into one delivery and commit a project-level
 * receipt. Invalid sequences fail closed before any render.
 */
export async function exportProject(
  connection: ProjectStoreConnection,
  projectId: string,
  revisionId: string,
  options: ExportProjectOptions,
): Promise<ExportProjectOutcome> {
  if (options.toolchainVersion.length === 0) {
    return failure(
      "validate",
      "EXPORT_PROJECT_INVALID_OPTIONS",
      "toolchainVersion must be non-empty.",
    );
  }

  // -- stage: validate (normalize FIRST; fail closed before any render) --------
  const normalized = normalizeSequence(connection, projectId);
  if (!normalized.ok) {
    return failure(
      "validate",
      "EXPORT_PROJECT_SEQUENCE_REJECTED",
      `${normalized.code}: ${normalized.message}`,
    );
  }
  const { sequence } = normalized;

  const project = readProjectEntity(connection, projectId);
  if (project === null) {
    return failure(
      "validate",
      "EXPORT_PROJECT_SEQUENCE_REJECTED",
      `Project ${JSON.stringify(projectId)} does not exist.`,
    );
  }
  const finalArtifactDirectory = resolve(options.finalArtifactDirectory);
  if (!existsSync(finalArtifactDirectory)) {
    return failure(
      "export",
      "EXPORT_PROJECT_KINOCUT_FAILED",
      `finalArtifactDirectory does not exist: ${finalArtifactDirectory}`,
    );
  }

  const blendDir = mkdtempSync(join(finalArtifactDirectory, "sequence-"));
  try {
    // -- stage: render (per shot, in normalized order) --------------------------
    const perShotArtifacts: RenderedArtifact[][] = [];
    const perShotMeta: {
      executedDocumentRef: string;
      renderJobId: string;
      compositionId: string;
    }[] = [];
    for (const span of sequence.spans) {
      const shot = readShotEntity(connection, span.shotId);
      if (shot === null) {
        return failure(
          "validate",
          "EXPORT_PROJECT_SEQUENCE_REJECTED",
          `Shot ${JSON.stringify(span.shotId)} vanished.`,
        );
      }
      if (options.renderStep === undefined) {
        return failure("render", "EXPORT_PROJECT_ARTIFACT_MISSING", "No render step was supplied.");
      }
      const rendered = await renderShot(
        connection,
        projectId,
        revisionId,
        project.seed,
        project.composition,
        options.requirement,
        options.adapters,
        options.renderStep,
        shot,
        options,
      );
      if (!rendered.ok) {
        return rendered;
      }
      // The renderer reuses the same range directory on its next call. Pin the bytes
      // and verify the copy before rendering another shot with the same frame range.
      try {
        const pinned = rendered.artifacts.map((artifact) => {
          const path = join(blendDir, artifact.contentHash.slice(7) + extname(artifact.path));
          if (!existsSync(path)) {
            copyFileSync(artifact.path, path);
            if (sha256OfFile(path) !== artifact.contentHash) {
              throw new Error("Rendered frame changed before assembly.");
            }
          }
          return { ...artifact, path };
        });
        perShotArtifacts.push(pinned);
      } catch (error) {
        return failure("render", "EXPORT_PROJECT_ARTIFACT_MISSING", String(error));
      }
      perShotMeta.push({
        executedDocumentRef: rendered.executedDocumentRef,
        renderJobId: rendered.renderJobId,
        compositionId: rendered.compositionId,
      });
    }

    // -- stage: export (assemble the delivery, ONE kinocut call) -----------------
    const tempDir = options.exportOptions?.tempDir ?? finalArtifactDirectory;
    const requestedOutput = resolve(options.outputSpec.outputPath);
    const format = options.outputSpec.format ?? perShotArtifacts[0]?.[0]?.format ?? "mp4";
    const producedProbe = `${basename(requestedOutput, extname(requestedOutput))}-${process.pid}-${Date.now()}`;
    const tempOutput = join(tempDir, `${producedProbe}.${format}`);
    let producedPath: string | null = null;

    let frames: DeliveryFrame[];
    try {
      frames = assembleDeliveryFrames(sequence.spans, perShotArtifacts, blendDir);
    } catch (error) {
      const code =
        error instanceof SequenceImageError
          ? "EXPORT_PROJECT_TRANSITION_FAILED"
          : "EXPORT_PROJECT_TRANSITION_FAILED";
      return failure(
        "export",
        code,
        `Transition composition failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (frames.length !== sequence.totalFrames) {
      return failure(
        "export",
        "EXPORT_PROJECT_TRANSITION_FAILED",
        `Assembled ${frames.length} frames but the normalized sequence totals ${sequence.totalFrames}.`,
      );
    }

    // Allow every shot's artifact directory plus the blend directory plus the final dir.
    const artifactRoots = new Set<string>([finalArtifactDirectory, blendDir]);
    for (const artifacts of perShotArtifacts) {
      for (const artifact of artifacts) {
        artifactRoots.add(dirname(resolve(artifact.path)));
      }
    }
    const allowedRoots = options.exportOptions?.allowedRoots ?? [...artifactRoots];
    const invokerOptions: ExportInvokerOptions = {
      ...(options.exportOptions ?? {}),
      allowedRoots,
      tempDir,
    };
    const request: ExportInvocationRequest = {
      // Kinocut's still-clip timeline has no frame-rate setting and defaults to 25 fps.
      // Use the existing frame-exact encoder for other supported MP4 project rates.
      ...(format === "mp4" &&
      options.outputSpec.quality === undefined &&
      Number.isInteger(sequence.fps) &&
      sequence.fps >= 1 &&
      sequence.fps <= 60 &&
      sequence.fps !== 25
        ? {
            imageSequence: {
              frames: frames.map(({ path, contentHash }) => ({ path, contentHash })),
              fps: sequence.fps,
            },
          }
        : {
            timeline: buildSequenceTimeline(
              frames,
              project.composition,
              sequence.totalFrames,
              format,
              options.outputSpec.quality,
            ),
          }),
      outputSpec: { ...options.outputSpec, outputPath: tempOutput },
    };

    let exportResult;
    try {
      exportResult = await options.exportInvoker(request, invokerOptions);
    } catch (error) {
      tryUnlink(tempOutput);
      return failure(
        "export",
        "EXPORT_PROJECT_KINOCUT_FAILED",
        `Export invoker threw: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    producedPath = exportResult.output.path;
    if (
      !existsSync(producedPath) ||
      sha256OfFile(producedPath) !== exportResult.output.contentHash
    ) {
      tryUnlink(producedPath);
      tryUnlink(tempOutput);
      return failure(
        "export",
        "EXPORT_PROJECT_KINOCUT_FAILED",
        "Export produced no file or its hash does not match.",
      );
    }

    // -- stage: audio mix+mux (FP49, optional; the SHARED FP24 stage) ----------
    // ACR-FACTORY-FP49-001 §6 item 6: the SAME stage implementation the single-shot
    // atomic export uses, run after the one kinocut encode and before the publish.
    let deliveredPath = producedPath;
    let deliveredHash: string = exportResult.output.contentHash;
    let deliveredDuration = exportResult.output.durationSeconds;
    let audioReceipt: ExportReceiptAudio | undefined;
    if (options.audio !== undefined) {
      const stage = await runAudioStage({
        audio: options.audio,
        ...(options.mixAndMuxInvoker !== undefined
          ? { mixAndMuxInvoker: options.mixAndMuxInvoker }
          : {}),
        producedPath,
        producedHash: exportResult.output.contentHash,
        producedDuration: exportResult.output.durationSeconds,
        producedProbe,
        tempDir,
        tempOutput,
        format,
        invokerOptions,
      });
      if (!stage.ok) {
        return failure("export", stage.reason, stage.message);
      }
      deliveredPath = stage.deliveredPath;
      deliveredHash = stage.deliveredHash;
      deliveredDuration = stage.deliveredDuration;
      audioReceipt = stage.receipt;
      producedPath = null;
    }

    // -- stage: caption sidecar plan (FP49, optional; the SHARED FP25 stage) ---
    let captionPlan: CaptionStagePlan | undefined;
    if (options.captions !== undefined) {
      const captions = options.captions;
      const planned = planCaptionStage({
        captions,
        durationInFrames: sequence.totalFrames,
        fps: sequence.fps,
        finalArtifactDirectory,
        writeSidecar: (bytes) =>
          putCaptionSidecar(connection, captions.casRoot, { projectId, bytes }),
      });
      if (!planned.ok) {
        tryUnlink(deliveredPath);
        tryUnlink(tempOutput);
        return failure("export", planned.reason, planned.message);
      }
      captionPlan = planned.plan;
    }

    // -- stage: publish (atomic rename into content-addressed location) ---------
    let finalPath: string;
    let createdFinalPath: string | null = null;
    try {
      const published = publishArtifact(
        deliveredPath,
        deliveredHash as `sha256:${string}`,
        finalArtifactDirectory,
        format,
      );
      finalPath = published.path;
      producedPath = null;
      if (published.createdNew) {
        createdFinalPath = published.path;
      }
      if (sha256OfFile(finalPath) !== deliveredHash) {
        throw new Error("published file content hash does not match the receipt");
      }
    } catch (error) {
      if (createdFinalPath !== null) {
        tryUnlink(createdFinalPath);
      }
      return failure(
        "publish",
        "EXPORT_PROJECT_PUBLISH_FAILED",
        `Atomic publish failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // FP49: publish the sidecar atomically with the video delivery.
    let createdSidecarPath: string | null = null;
    if (captionPlan !== undefined) {
      try {
        createdSidecarPath = publishCaptionSidecar(captionPlan).createdPath;
      } catch (error) {
        if (createdSidecarPath !== null) {
          tryUnlink(createdSidecarPath);
        }
        if (createdFinalPath !== null) {
          tryUnlink(createdFinalPath);
        }
        tryUnlink(deliveredPath);
        tryUnlink(tempOutput);
        return failure(
          "publish",
          "EXPORT_PROJECT_PUBLISH_FAILED",
          `Caption sidecar publish failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // -- stage: commit (one publication revision + AI-12/AI-13 edges) -----------
    const finalArtifactId = deliveredHash;
    const recordedAt = options.recordedAt ?? new Date().toISOString();
    const expectedHeadRevisionId =
      revisionId.length > 0
        ? revisionId
        : (getProjectHead(connection, projectId)?.revisionId ?? null);
    let committedRevisionId: string;
    try {
      committedRevisionId = (
        await commitPublicationRevision(connection, projectId, expectedHeadRevisionId)
      ).revisionId;
    } catch (error) {
      if (createdFinalPath !== null) {
        tryUnlink(createdFinalPath);
      }
      if (createdSidecarPath !== null) {
        tryUnlink(createdSidecarPath);
      }
      return failure(
        "commit",
        "EXPORT_PROJECT_COMMIT_FAILED",
        `Publication revision commit failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const chain: ExportReceiptChainNode[] = [];
    try {
      connection.db.exec("BEGIN");
      for (let i = 0; i < sequence.spans.length; i += 1) {
        const span = sequence.spans[i] as SequenceSpan;
        const meta = perShotMeta[i] as (typeof perShotMeta)[number];
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "asset",
          fromNodeId: meta.executedDocumentRef,
          toNodeKind: "render_job",
          toNodeId: meta.renderJobId,
          revisionId: committedRevisionId,
          recordedAt,
        });
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "shot",
          fromNodeId: span.shotId,
          toNodeKind: "render_job",
          toNodeId: meta.renderJobId,
          revisionId: committedRevisionId,
          recordedAt,
        });
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "render_job",
          fromNodeId: meta.renderJobId,
          toNodeKind: "composition",
          toNodeId: meta.compositionId,
          revisionId: committedRevisionId,
          recordedAt,
        });
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "composition",
          fromNodeId: meta.compositionId,
          toNodeKind: "final_artifact",
          toNodeId: finalArtifactId,
          revisionId: committedRevisionId,
          recordedAt,
        });
        chain.push({ nodeKind: "asset", nodeId: meta.executedDocumentRef });
        chain.push({ nodeKind: "shot", nodeId: span.shotId });
        chain.push({ nodeKind: "render_job", nodeId: meta.renderJobId });
        chain.push({ nodeKind: "composition", nodeId: meta.compositionId });
      }
      chain.push({ nodeKind: "final_artifact", nodeId: finalArtifactId });
      // FP49: the additive audio + caption lineage edges (same `asset` node kind).
      if (audioReceipt !== undefined) {
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "asset",
          fromNodeId: audioReceipt.audioDocumentRef,
          toNodeKind: "final_artifact",
          toNodeId: finalArtifactId,
          revisionId: committedRevisionId,
          recordedAt,
        });
        for (const input of audioReceipt.audioInputs) {
          recordEdge(connection, {
            edgeKind: "data",
            fromNodeKind: "asset",
            fromNodeId: input.casRef,
            toNodeKind: "final_artifact",
            toNodeId: finalArtifactId,
            revisionId: committedRevisionId,
            recordedAt,
          });
        }
      }
      if (captionPlan !== undefined) {
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "asset",
          fromNodeId: captionPlan.trackRef,
          toNodeKind: "final_artifact",
          toNodeId: finalArtifactId,
          revisionId: committedRevisionId,
          recordedAt,
        });
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "asset",
          fromNodeId: captionPlan.ref,
          toNodeKind: "final_artifact",
          toNodeId: finalArtifactId,
          revisionId: committedRevisionId,
          recordedAt,
        });
      }
      connection.db.exec("COMMIT");
      traceLineage(connection, "final_artifact", finalArtifactId, "upstream");
    } catch (error) {
      try {
        connection.db.exec("ROLLBACK");
      } catch {
        // transaction may already be aborted
      }
      if (createdFinalPath !== null) {
        tryUnlink(createdFinalPath);
      }
      if (createdSidecarPath !== null) {
        tryUnlink(createdSidecarPath);
      }
      return failure(
        "commit",
        "EXPORT_PROJECT_COMMIT_FAILED",
        `Provenance commit failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const receipt: ProjectReceipt = {
      projectId,
      revisionId: committedRevisionId,
      fps: sequence.fps,
      totalFrames: sequence.totalFrames,
      shots: sequence.spans.map((span, index) => {
        const meta = perShotMeta[index] as (typeof perShotMeta)[number];
        return {
          shotId: span.shotId,
          order: span.order,
          compositionId: meta.compositionId,
          renderJobId: meta.renderJobId,
          executionDocumentRef: meta.executedDocumentRef,
          renderedArtifacts: (perShotArtifacts[index] as RenderedArtifact[]).map(
            (a) => a.contentHash,
          ),
          transitionOut: span.transitionOut,
          overlapWithNextFrames: span.overlapWithNextFrames,
          deliveryStartFrame: span.deliveryStartFrame,
          deliveryFrameCount: span.deliveryFrameCount,
        };
      }),
      chain,
      kinocut: exportResult.invocation,
      finalArtifact: {
        ...exportResult.output,
        path: finalPath,
        contentHash: deliveredHash as `sha256:${string}`,
        sizeBytes: statSync(finalPath).size,
        durationSeconds: deliveredDuration,
      },
      diagnostics: [
        ...exportResult.diagnostics,
        diagnostic(
          "EXPORT_PROJECT_COMPLETED",
          "info",
          `Published ${finalArtifactId} for ${sequence.spans.length} shot(s).`,
        ),
      ],
      ...(audioReceipt !== undefined ? { audio: audioReceipt } : {}),
      ...(captionPlan !== undefined ? { captions: captionReceiptFromPlan(captionPlan) } : {}),
    };
    return { ok: true, receipt };
  } finally {
    rmSync(blendDir, { recursive: true, force: true });
  }
}
