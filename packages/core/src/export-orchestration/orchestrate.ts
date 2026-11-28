// N05-05 Atomic Export + Provenance Receipt — the orchestration.
//
// `performAtomicExport` chains, in one call:
//   1. renderer selection   (N05-03, including a real preferred/fallback probe);
//   2. rendering            (N05-01 adapter, via the injected render step);
//   3. export through kinocut (N05-04, via the injected {@link ExportInvoker});
//   4. provenance recording (N02-05 edges + N02-04 content-addressed final ref).
//
// Atomicity (node §6.2, AI-13): nothing is written to Project state until the
// final artifact has been fully produced and verified. The final artifact is
// first written to a temporary file, verified by content hash, then atomically
// renamed into its content-addressed final location; only then does ONE SQLite
// transaction append the publication revision anchor and the receipt edges. Any
// earlier failure performs no DB write at all, so a partially-published export
// can never become visible in Project state ("all or nothing").
//
// I-13 (sole FFmpeg call point): this module never spawns a process and never
// builds an FFmpeg command or filtergraph. Post-processing happens exclusively
// inside the injected N05-04 invoker.
import { existsSync, renameSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";

import { createDiagnostic, type DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";
import {
  computeSnapshotHash,
  getProjectHead,
  getRevision,
  isKnownAssetReference,
  resolveEffectiveShotMediaBindings,
  putCaptionSidecar,
  recordEdge,
  traceLineage,
  type ProjectStoreConnection,
  type RevisionRecord,
} from "@motion/project-store";
import { evaluateLicenseDelivery } from "@motion/verifier";

import { createProjectCommandApi } from "../commands/index.js";
import { readProjectEntity, readShotEntity } from "../commands/read-model.js";
import { isContentHash } from "../renderer-adapter/index.js";
import {
  recordRendererSelectionProvenance,
  selectRenderer,
  type RendererSelectionOptions,
} from "../renderer-selection/index.js";
import type {
  AtomicExportOptions,
  ExportFailure,
  ExportFailureStage,
  ExportInvocationRequest,
  ExportInvokerOptions,
  ExportOrchestrationDiagnosticCode,
  ExportOutcome,
  ExportReceipt,
  ExportReceiptAudio,
  ExportReceiptChainNode,
  ExportReceiptLicense,
  ExportReceiptLicenseCheck,
  ExportReceiptMediaBinding,
  RenderedArtifact,
  RenderStepContext,
  RenderStepResult,
} from "./contract.js";
import { readStructuredErrorCode } from "./render-step-error.js";
import {
  captionReceiptFromPlan,
  planCaptionStage,
  publishCaptionSidecar,
  runAudioStage,
  type CaptionStagePlan,
} from "./delivery-stages.js";
import { assertPreviewNotDeliverable } from "../preview-session/index.js";
import { computeCompositionId, sha256OfFile } from "./receipt.js";

function diagnostic(
  code: ExportOrchestrationDiagnosticCode,
  severity: "error" | "warning" | "info",
  message: string,
): DiagnosticEnvelope {
  return createDiagnostic({ phase: "encode", severity, code, message });
}

function failure(
  stage: ExportFailureStage,
  reason: ExportOrchestrationDiagnosticCode,
  message: string,
  extra: readonly DiagnosticEnvelope[] = [],
): ExportFailure {
  return {
    ok: false,
    stage,
    reason,
    diagnostics: [diagnostic(reason, "error", message), ...extra],
  };
}

/** Best-effort removal of a transient file; never throws. */
function tryUnlink(path: string): void {
  try {
    if (existsSync(path)) {
      unlinkSync(path);
    }
  } catch {
    // best-effort cleanup only
  }
}

/**
 * v1 image-sequence frame-rate policy (ACR-FACTORY-FP04-FIX-01-R2 §6 item 4).
 *
 * The composition rate is passed through unchanged to kinocut's frame-exact
 * image-sequence encode. Only integers in `[1, 60]` are representable in v1
 * (kinocut caps at 60; NTSC rational rates are deferred to v2). A non-integer or
 * out-of-range rate is refused BEFORE selection, render or any kinocut call.
 */
function isSupportedImageSequenceFps(fps: number): boolean {
  return Number.isInteger(fps) && fps >= 1 && fps <= 60;
}

/** Verify one rendered artifact's declared content hash against its file bytes. */
function artifactIntegrityOk(artifact: RenderedArtifact): boolean {
  return (
    isContentHash(artifact.contentHash) &&
    existsSync(artifact.path) &&
    sha256OfFile(artifact.path) === artifact.contentHash
  );
}

/**
 * Commit the export's publication revision through the N02 command channel.
 *
 * N05-05-FIX-02 (audit F1): the pre-fix `ensurePublicationRevision` reused the
 * current tip and never advanced it, so a successful export was not visible as a
 * distinct revision and concurrent writers had no CAS guard. The commit stage
 * now routes through the same single-writer CAS commands the rest of the command
 * layer uses:
 *
 *   - the revision is content-addressed over the Project snapshot (ACR-001 §5),
 *     so an unchanged Project maps to the same revision id — repeating an
 *     identical export is idempotent and never proliferates revision rows;
 *   - a changed snapshot is committed with `commitRevisionIfHead`, which rejects
 *     a concurrently advanced head with `stale-revision`;
 *   - a snapshot whose revision already exists (e.g. an undone edit) is restored
 *     as the head with the CAS pointer move `setProjectHeadIfHead` — no
 *     re-insertion, because `project_heads` is the movable canonical pointer.
 *
 * A lost CAS race throws `StaleRevisionError`; the caller maps it to a commit
 * failure and writes no provenance edges.
 */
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
    // The head already names the current Project state: idempotent no-op.
    const head = getRevision(connection, expectedHeadRevisionId);
    if (head === null) {
      throw new Error(`Head revision ${expectedHeadRevisionId} could not be read back.`);
    }
    return head;
  }
  const existing = getRevision(connection, targetRevisionId);
  if (existing !== null) {
    // Identical content already committed: move the head pointer with CAS
    // instead of colliding on the revision primary key.
    await commands.setProjectHeadIfHead({
      projectId,
      expectedHeadRevisionId,
      targetRevisionId,
    });
    return existing;
  }
  return commands.commitRevisionIfHead({ projectId, expectedHeadRevisionId });
}

/** A published artifact plus whether this round created the final file. */
interface PublishedArtifact {
  readonly path: string;
  /** `true` only when this call wrote the final file, so compensation may remove it. */
  readonly createdNew: boolean;
}

/**
 * Atomically move the produced artifact into its content-addressed destination.
 *
 * If the destination already holds the same bytes (a dedup hit) this round
 * creates nothing and simply discards its transient copy. If the destination is
 * occupied by *different* bytes the invariant is already broken; publishing
 * fails closed rather than deleting or overwriting a file this round did not
 * produce, because a later rename failure could then lose both copies.
 */
function publishArtifact(
  producedPath: string,
  contentHash: string,
  finalArtifactDirectory: string,
  format: string,
): PublishedArtifact {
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
 * Perform one atomic export orchestration for `shotId` in `projectId`.
 *
 * On success the final artifact is published at its content-addressed path and
 * the full provenance receipt is committed to the N02-05 edge store; the receipt
 * is returned. On any failure NO Project-state change is made and a failure
 * event (never a success receipt) is returned.
 */
export async function performAtomicExport(
  connection: ProjectStoreConnection,
  projectId: string,
  shotId: string,
  options: AtomicExportOptions,
): Promise<ExportOutcome> {
  // -- stage: validate -------------------------------------------------------
  if (options.toolchainVersion.length === 0) {
    return failure(
      "validate",
      "EXPORT_INVALID_OPTIONS",
      "toolchainVersion must be a non-empty string for the environment edge.",
    );
  }

  const project = readProjectEntity(connection, projectId);
  if (project === null) {
    return failure(
      "validate",
      "EXPORT_PROJECT_NOT_FOUND",
      `Project ${JSON.stringify(projectId)} does not exist.`,
    );
  }
  let shot;
  try {
    shot = readShotEntity(connection, shotId);
  } catch (error) {
    return failure(
      "validate",
      "EXPORT_SHOT_NOT_FOUND",
      `Shot ${JSON.stringify(shotId)} could not be read: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (shot === null) {
    return failure(
      "validate",
      "EXPORT_SHOT_NOT_FOUND",
      `Shot ${JSON.stringify(shotId)} does not exist.`,
    );
  }

  // -- stage: validate (declared document binding) ----------------------------
  //
  // ACR-FACTORY-FP03-001 §6.1/§6.2: the orchestrator independently resolves the
  // Shot's DECLARED document ref from Project truth (never a caller-supplied
  // list) and refuses a declaration that is not a known asset reference
  // (`cas_assets` or an admitted renderer document). This is the declaration
  // half of N05-05-FIX-03, kept a declaration check and not upgraded to proof;
  // the executed identity is verified separately after the render step.
  const declaredDocumentRef = shot.renderer.document.ref;
  if (!isKnownAssetReference(connection, declaredDocumentRef)) {
    return failure(
      "validate",
      "EXPORT_DECLARED_DOCUMENT_UNREGISTERED",
      `The Shot's declared renderer document ${JSON.stringify(declaredDocumentRef)} is not a ` +
        `known asset reference (no cas_assets row and no admitted renderer document); a legacy ` +
        `or synthetic declaration is refused before any render.`,
    );
  }

  // Capture the canonical head now: the publication commit later CAS-guards
  // against this value, so a concurrent writer that advances the head while this
  // export renders or encodes yields a `stale-revision` commit failure instead of
  // a silently mis-anchored receipt (N05-05-FIX-02).
  const expectedHeadRevisionId = getProjectHead(connection, projectId)?.revisionId ?? null;

  // -- stage: validate (FP29 license/attribution delivery gate) ---------------
  //
  // ACR-FACTORY-FP29-001 §6 item 4: the fail-closed `delivery.license` gate is
  // wired into the real delivery path — a bound asset with no usable license
  // declaration refuses delivery BEFORE any render or Project-state write, and
  // the receipt lists the bindings and their license/attribution records.
  const mediaBindings: ExportReceiptMediaBinding[] = resolveEffectiveShotMediaBindings(
    connection,
    shotId,
    {
      projectId,
      asOfRevisionId: expectedHeadRevisionId,
    },
  ).map((binding) => ({
    shotId: binding.shotId,
    assetRef: binding.assetRef,
    interval: binding.interval,
    license: binding.license,
    attribution: binding.attribution,
    // The verified copy re-hashes to the asset's content address (materializeAsset).
    materializedHash: binding.assetRef,
  }));
  const licenseRun = evaluateLicenseDelivery({
    boundAssets: mediaBindings.map((binding) => ({
      assetRef: binding.assetRef,
      license: binding.license,
      attribution: binding.attribution,
    })),
  });
  const licenseReceipt: ExportReceiptLicense = {
    verdict: licenseRun.verdict,
    results: licenseRun.results.map((result): ExportReceiptLicenseCheck => ({
      checkId: result.checkId,
      gate: result.entry.gate,
      verdict: result.verdict,
      confidence: result.confidence,
      code: result.diagnostic.code,
      message: result.diagnostic.message,
    })),
    blockedBy: [...licenseRun.blockedBy],
  };
  if (licenseRun.verdict === "fail") {
    return failure(
      "validate",
      "EXPORT_LICENSE_GATE_FAILED",
      `the delivery refused: bound asset(s) carry no usable license declaration ` +
        `(blocked by ${licenseRun.blockedBy.join(", ")}) — ACR-FACTORY-FP29-001 §6 item 4.`,
    );
  }

  const composition = project.composition;
  const seed = project.seed;

  // FP04-FIX-01: refuse an unsupported rate before any render/kinocut work.
  if (!isSupportedImageSequenceFps(composition.fps)) {
    return failure(
      "validate",
      "EXPORT_UNSUPPORTED_FRAME_RATE",
      `composition fps ${JSON.stringify(composition.fps)} is not supported: ` +
        "v1 exports integer frame rates in [1, 60] only (ACR-FACTORY-FP04-FIX-01-R2).",
    );
  }

  // -- stage: selection (N05-03, fallback-aware) -----------------------------
  const selectionOptions: RendererSelectionOptions = {
    adapters: options.adapters,
    ...(options.capabilityOverride !== undefined
      ? { capabilityOverride: options.capabilityOverride }
      : {}),
    ...(options.derivedInputs !== undefined ? { derivedInputs: options.derivedInputs } : {}),
    ...(options.probe !== undefined ? { probe: options.probe } : {}),
  };
  const selection = await selectRenderer(options.requirement, selectionOptions);
  if (
    !selection.matched ||
    selection.selectionProvenance === null ||
    selection.adapter === null ||
    selection.rendererId === null
  ) {
    return failure(
      "selection",
      "EXPORT_SELECTION_NO_MATCH",
      `N05-03 could not select a renderer for shot ${JSON.stringify(shotId)}.`,
    );
  }
  const rendererProvenance = selection.selectionProvenance;

  // -- stage: render (N05-01 adapter, via the injected document-driven step) --
  //
  // ACR-FACTORY-FP03-001 §6.1: success requires the executed document identity to
  // equal the declared one. The executed identity comes ONLY from the
  // document-driven RenderStep's `executedDocument` (the FP02 resolver result of
  // this render); a bare-array step (or the `renderedArtifacts` legacy path)
  // yields no executed evidence and is refused, before any render output is
  // accepted. On a render-stage refusal the specific FP02/render code is
  // surfaced unchanged as the failure `reason`.
  let artifacts: readonly RenderedArtifact[];
  let executedDocumentRef: string;
  if (options.renderStep !== undefined) {
    const renderContext: RenderStepContext = {
      projectId,
      shotId,
      revisionId: expectedHeadRevisionId ?? "",
      declaredDocument: {
        ref: declaredDocumentRef,
        kind: shot.renderer.document.kind,
      },
      time: { startFrame: shot.time.startFrame, durationInFrames: shot.time.durationInFrames },
      config: {
        fps: composition.fps,
        width: composition.width,
        height: composition.height,
        durationInFrames: shot.time.durationInFrames,
      },
      seed,
      // FP07: the caller (Core facade) resolves the Shot's invocations through
      // the effect seam and passes the opaque contribution for the step to hand
      // to the adapter. Absent means no capability effect.
      ...(options.effectInputProps !== undefined
        ? { effectInputProps: options.effectInputProps }
        : {}),
    };
    let result: RenderStepResult | readonly RenderedArtifact[];
    try {
      result = await options.renderStep(selection, renderContext);
    } catch (error) {
      const reason = readStructuredErrorCode(error) ?? "EXPORT_RENDER_ARTIFACTS_MISSING";
      return {
        ok: false,
        stage: "render",
        reason,
        diagnostics: [
          diagnostic(
            "EXPORT_RENDER_STEP_FAILED",
            "error",
            `Render step refused (${reason}): ${
              error instanceof Error ? error.message : String(error)
            }`,
          ),
        ],
      };
    }
    if (Array.isArray(result)) {
      return failure(
        "render",
        "EXPORT_EXECUTED_DOCUMENT_MISSING",
        "The render step returned bare rendered artifacts with no executed-document evidence; " +
          "refusing to accept render output that proves only a declaration.",
      );
    }
    const stepResult = result as RenderStepResult;
    artifacts = stepResult.artifacts;
    const executed = stepResult.executedDocument;
    if (executed === undefined || typeof executed.ref !== "string" || executed.ref.length === 0) {
      return failure(
        "render",
        "EXPORT_EXECUTED_DOCUMENT_MISSING",
        "The render step returned no executed-document evidence; refusing to accept render output.",
      );
    }
    executedDocumentRef = executed.ref;
    if (executedDocumentRef !== declaredDocumentRef) {
      return failure(
        "render",
        "EXPORT_EXECUTED_DOCUMENT_MISMATCH",
        `The executed renderer document ${JSON.stringify(executedDocumentRef)} does not match the ` +
          `Shot's declared document ${JSON.stringify(declaredDocumentRef)}; refusing to accept a ` +
          "render that executed a different document than the one it declared.",
      );
    }
  } else {
    // Legacy/harness path: no RenderStep means no executed evidence, so the
    // export is refused fail-closed rather than proceeding on a declaration.
    return failure(
      "render",
      "EXPORT_EXECUTED_DOCUMENT_MISSING",
      "No render step was supplied, so no executed-document evidence exists; refusing to export " +
        "on the declaration alone.",
    );
  }

  if (artifacts.length === 0) {
    return failure(
      "render",
      "EXPORT_RENDER_ARTIFACTS_MISSING",
      "No rendered artifacts were supplied or produced; nothing to export.",
    );
  }
  for (const artifact of artifacts) {
    if (!existsSync(artifact.path)) {
      return failure(
        "render",
        "EXPORT_RENDER_ARTIFACT_MISSING",
        `Rendered artifact file is missing: ${artifact.path}`,
      );
    }
    if (!artifactIntegrityOk(artifact)) {
      return failure(
        "render",
        "EXPORT_RENDER_ARTIFACT_INTEGRITY_MISMATCH",
        `Rendered artifact ${artifact.path} does not match its declared content hash ${artifact.contentHash}.`,
      );
    }
  }

  // -- stage: export (N05-04, sole post-processing call point) ---------------
  const renderedArtifacts = artifacts.map((artifact) => artifact.contentHash);
  const compositionId =
    options.compositionId ??
    computeCompositionId({
      derivedCacheKey: selection.derivedCacheKey,
      renderedArtifacts,
      rendererId: selection.rendererId,
      rendererVersion: selection.rendererVersion ?? "",
      toolchainVersion: options.toolchainVersion,
      seed,
    });
  const renderJobId = options.renderJobId ?? `render-job:${compositionId}`;

  const finalArtifactDirectory = resolve(options.finalArtifactDirectory);
  if (!existsSync(finalArtifactDirectory)) {
    return failure(
      "export",
      "EXPORT_KINOCUT_FAILED",
      `finalArtifactDirectory does not exist: ${finalArtifactDirectory}`,
    );
  }

  const format = options.outputSpec.format ?? artifacts[0]?.format ?? "mp4";
  const tempDir = options.exportOptions?.tempDir ?? finalArtifactDirectory;
  const requestedOutput = resolve(options.outputSpec.outputPath);
  const producedProbe = `${basename(requestedOutput, extname(requestedOutput))}-${process.pid}-${Date.now()}`;
  const tempOutput = join(tempDir, `${producedProbe}.${format}`);

  const artifactRoots = [...new Set(artifacts.map((artifact) => dirname(resolve(artifact.path))))];
  const allowedRoots = options.exportOptions?.allowedRoots ?? [
    ...new Set([finalArtifactDirectory, ...artifactRoots]),
  ];

  const invokerOptions: ExportInvokerOptions = {
    ...(options.exportOptions ?? {}),
    allowedRoots,
    tempDir,
  };
  const request: ExportInvocationRequest = {
    imageSequence: {
      frames: artifacts.map((artifact) => ({
        path: artifact.path,
        contentHash: artifact.contentHash,
      })),
      fps: composition.fps,
    },
    outputSpec: { ...options.outputSpec, outputPath: tempOutput },
  };

  let exportResult;
  try {
    exportResult = await options.exportInvoker(request, invokerOptions);
  } catch (error) {
    tryUnlink(tempOutput);
    return failure(
      "export",
      "EXPORT_KINOCUT_FAILED",
      `Export invoker threw: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const producedPath = exportResult.output.path;
  if (!existsSync(producedPath)) {
    tryUnlink(tempOutput);
    return failure(
      "export",
      "EXPORT_KINOCUT_FAILED",
      `Export invoker reported success but produced no file at ${producedPath}.`,
    );
  }
  if (sha256OfFile(producedPath) !== exportResult.output.contentHash) {
    tryUnlink(producedPath);
    tryUnlink(tempOutput);
    return failure(
      "export",
      "EXPORT_KINOCUT_FAILED",
      `Produced artifact hash does not match the reported content hash ${exportResult.output.contentHash}.`,
    );
  }

  // -- stage: audio mix+mux (FP24, optional) ---------------------------------
  // ACR-FACTORY-FP24-001 §6 item 4: when audio is declared, the rendered video is
  // mixed and muxed through the injected FP24 seam; the mixed artifact becomes the
  // delivered artifact, and a declared-audio output with no audio stream fails
  // closed. Absent audio leaves the video-only artifact untouched.
  let deliveredPath = producedPath;
  let deliveredHash = exportResult.output.contentHash;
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
      return failure("export", stage.reason as ExportOrchestrationDiagnosticCode, stage.message);
    }
    deliveredPath = stage.deliveredPath;
    deliveredHash = stage.deliveredHash as `sha256:${string}`;
    deliveredDuration = stage.deliveredDuration;
    audioReceipt = stage.receipt;
  }

  // -- stage: caption sidecar (FP25, optional) --------------------------------
  // ACR-FACTORY-FP25-001 §6.4: when captions are declared, the track is validated
  // against the delivered duration, serialized to the requested SRT/WebVTT, and
  // the sidecar bytes are written through the SAME shared CAS byte writer. The
  // sidecar file is published atomically with the delivery below; a declared but
  // empty, out-of-range, or unwritable caption set fails closed and publishes
  // nothing. A declared track with no cue fails closed (`EXPORT_CAPTIONS_MISSING`).
  // -- stage: caption sidecar (FP25, optional; shared with project assembly) --
  let captionPlan: CaptionStagePlan | undefined;
  if (options.captions !== undefined) {
    const captions = options.captions;
    const planned = planCaptionStage({
      captions,
      durationInFrames: shot.time.durationInFrames,
      fps: composition.fps,
      finalArtifactDirectory,
      writeSidecar: (bytes) =>
        putCaptionSidecar(connection, captions.casRoot, { projectId, bytes }),
    });
    if (!planned.ok) {
      tryUnlink(deliveredPath);
      tryUnlink(tempOutput);
      return failure(
        "export",
        planned.reason as ExportOrchestrationDiagnosticCode,
        planned.message,
      );
    }
    captionPlan = planned.plan;
  }

  // -- stage: publish (atomic rename into content-addressed location) ---------
  // FP16 (ACR §6.3): the typed publish gate runs on the ACTUAL data being published —
  // every rendered artifact that is about to be receipted is checked against the
  // preview-class predicate; a preview-classed artifact reaching the delivery path
  // (a wiring mistake) is refused with PREVIEW_NOT_DELIVERABLE before any file move.
  try {
    for (const artifact of artifacts) {
      assertPreviewNotDeliverable({
        lifetime: "persistent",
        class: "delivery-artifact",
        preview: artifact.preview === true,
      });
    }
  } catch (error) {
    tryUnlink(deliveredPath);
    tryUnlink(tempOutput);
    return failure(
      "publish",
      "PREVIEW_NOT_DELIVERABLE",
      `the delivery pipeline refused a preview-classed artifact before any file move: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  let finalPath: string;
  let createdFinalPath: string | null = null;
  try {
    const published = publishArtifact(deliveredPath, deliveredHash, finalArtifactDirectory, format);
    finalPath = published.path;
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
    tryUnlink(deliveredPath);
    tryUnlink(tempOutput);
    return failure(
      "publish",
      "EXPORT_PUBLISH_FAILED",
      `Atomic publish failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // FP25 (§6.4): publish the sidecar atomically with the delivery. If the
  // sidecar cannot be written/verified, the delivery fails and the file this
  // round created for the video is removed, so no partial artifact remains.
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
        "EXPORT_CAPTIONS_FAILED",
        `failed to publish the caption sidecar atomically with the delivery: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  // -- stage: commit (publication revision via N02 CAS, then receipt edges) ---
  const finalArtifactId = deliveredHash;
  const recordedAt = options.recordedAt ?? new Date().toISOString();
  let committedEdgeCount = 0;
  let revisionId = "";

  // (1) Commit the publication revision through the N02 command channel with
  // compare-and-swap, so a concurrent head advance fails closed and no edges are
  // written against a stale anchor.
  try {
    revisionId = (await commitPublicationRevision(connection, projectId, expectedHeadRevisionId))
      .revisionId;
  } catch (error) {
    if (createdFinalPath !== null) {
      tryUnlink(createdFinalPath);
    }
    if (createdSidecarPath !== null) {
      tryUnlink(createdSidecarPath);
    }
    return failure(
      "commit",
      "EXPORT_PROVENANCE_COMMIT_FAILED",
      `Publication revision commit failed and wrote no edges: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  // (2) Record the receipt edges anchored at the committed revision.
  try {
    connection.db.exec("BEGIN");
    // Executed lineage (ACR-FACTORY-FP03-001 §6.3): a `data` edge
    // `asset -> render_job` naming the document that ACTUALLY executed, written
    // in the same transaction as the receipt edges. The declared lineage
    // (`asset -> shot`) is recorded on Shot create/rebind, not here.
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "asset",
      fromNodeId: executedDocumentRef,
      toNodeKind: "render_job",
      toNodeId: renderJobId,
      revisionId,
      recordedAt,
    });
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "shot",
      fromNodeId: shotId,
      toNodeKind: "render_job",
      toNodeId: renderJobId,
      revisionId,
      recordedAt,
    });
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "render_job",
      fromNodeId: renderJobId,
      toNodeKind: "composition",
      toNodeId: compositionId,
      revisionId,
      recordedAt,
    });
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "composition",
      fromNodeId: compositionId,
      toNodeKind: "final_artifact",
      toNodeId: finalArtifactId,
      revisionId,
      recordedAt,
    });
    // FP24 (ACR-FACTORY-FP24-001 §6 item 4): audio lineage. Each audio input
    // asset is recorded as a `data` edge into the final artifact, and the
    // declared AudioDocument is recorded as a `data` edge into the final
    // artifact, in the same transaction as the receipt edges (AI-12).
    if (audioReceipt !== undefined) {
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "asset",
        fromNodeId: audioReceipt.audioDocumentRef,
        toNodeKind: "final_artifact",
        toNodeId: finalArtifactId,
        revisionId,
        recordedAt,
      });
      for (const input of audioReceipt.audioInputs) {
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "asset",
          fromNodeId: input.casRef,
          toNodeKind: "final_artifact",
          toNodeId: finalArtifactId,
          revisionId,
          recordedAt,
        });
      }
    }
    // FP25 (§6.7): caption lineage. The declared CaptionTrack and the published
    // sidecar are recorded as `data` edges into the final artifact, using the
    // existing `asset` node kind (no new node/edge kind), in the same transaction
    // as the receipt edges (AI-12).
    if (captionPlan !== undefined) {
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "asset",
        fromNodeId: captionPlan.trackRef,
        toNodeKind: "final_artifact",
        toNodeId: finalArtifactId,
        revisionId,
        recordedAt,
      });
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "asset",
        fromNodeId: captionPlan.ref,
        toNodeKind: "final_artifact",
        toNodeId: finalArtifactId,
        revisionId,
        recordedAt,
      });
    }
    recordRendererSelectionProvenance(connection, selection, {
      revisionId,
      renderJobId,
      toolchainVersion: options.toolchainVersion,
      recordedAt,
    });
    connection.db.exec("COMMIT");
    committedEdgeCount = traceLineage(
      connection,
      "final_artifact",
      finalArtifactId,
      "upstream",
    ).length;
  } catch (error) {
    try {
      connection.db.exec("ROLLBACK");
    } catch {
      // the transaction may already be aborted
    }
    // Compensate only for a final file this round created; a dedup hit left a
    // pre-existing legitimate artifact in place, which must survive.
    if (createdFinalPath !== null) {
      tryUnlink(createdFinalPath);
    }
    return failure(
      "commit",
      "EXPORT_PROVENANCE_COMMIT_FAILED",
      `Provenance commit failed and was rolled back: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const sourceAssets = [declaredDocumentRef];
  const chain: ExportReceiptChainNode[] = [
    ...sourceAssets.map((nodeId) => ({ nodeKind: "asset", nodeId })),
    { nodeKind: "shot", nodeId: shotId },
    { nodeKind: "render_job", nodeId: renderJobId },
    { nodeKind: "composition", nodeId: compositionId },
    { nodeKind: "final_artifact", nodeId: finalArtifactId },
  ];

  const receipt: ExportReceipt = {
    projectId,
    shotId,
    revisionId,
    renderJobId,
    compositionId,
    declaredDocumentRef,
    executedDocumentRef,
    sourceAssets: [...sourceAssets],
    renderedArtifacts: [...renderedArtifacts],
    chain,
    renderer: {
      preferredRendererId: rendererProvenance.preferredRendererId,
      selectedRendererId: rendererProvenance.selectedRendererId,
      selectedRendererVersion: rendererProvenance.selectedRendererVersion,
      fallbackOccurred: rendererProvenance.fallbackOccurred,
      fallbackReason: rendererProvenance.fallbackReason,
      capabilityOverrideApplied: rendererProvenance.capabilityOverrideApplied,
      derivedCacheKey: selection.derivedCacheKey,
    },
    kinocut: exportResult.invocation,
    finalArtifact: {
      ...exportResult.output,
      path: finalPath,
      contentHash: deliveredHash,
      sizeBytes: statSync(finalPath).size,
      durationSeconds: deliveredDuration,
    },
    frameEvidence: exportResult.frameEvidence,
    resourceUsage: exportResult.resourceUsage,
    diagnostics: [
      ...exportResult.diagnostics,
      diagnostic(
        "EXPORT_COMPLETED",
        "info",
        `Published ${finalArtifactId} and committed ${committedEdgeCount} provenance edges.`,
      ),
    ],
    ...(audioReceipt !== undefined ? { audio: audioReceipt } : {}),
    ...(captionPlan !== undefined ? { captions: captionReceiptFromPlan(captionPlan) } : {}),
    mediaBindings,
    license: licenseReceipt,
  };

  return { ok: true, receipt };
}
