// FP15-FIX-01-review-image-production — the export review-image production step.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP15-FIX-01-review-image-production.md
//     §6 items 1/2/4 and §9.
//   - ACR-FACTORY-FP13-001 §6 item 3: only an artifact produced from the
//     artifact whose executed document equals the receipt's is
//     `reference_eligible`; an ineligible artifact is never transported.
//   - ACR-FACTORY-C-MM-001 §6 items 1/2: only DERIVED, capped review images
//     (contact sheet, strip, crop) cross MCP, each bound to observation,
//     revision, frame and hash.
//
// This module is app-side composition only: it calls the EXISTING FP13 producer
// (`generateInspectionEvidence`, kinocut frame extraction), admits the produced
// artifacts through the ONE FP14 evidence store, and attaches the FP15 delivery
// envelope to an already-successful `ExportOutcome`. It adds no tool, no byte
// store, no FFmpeg call site and no eligibility exception. The transport caps,
// MIME allowlist, binding and hash checks stay in `server/review-image.ts` and are
// reused (the pre-check below calls the same exported check).
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Composition, ExportSuccess, ShotEntity } from "@motion/core";
import { generateInspectionEvidence } from "@motion/export-ffmpeg";
import {
  computeContentHash,
  EvidenceStoreError,
  readEvidenceEntry,
  type EvidenceBinding,
  type EvidenceKind,
  type EvidenceRecord,
  type EvidenceStore,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  assertReviewImageDeliverable,
  ReviewImageTransportError,
  REVIEW_IMAGE_LIMITS,
  type ReviewImageLimits,
  type ReviewImageMimeType,
  type ReviewImageTransportErrorCode,
} from "../server/review-image.js";

/** The C-MM DERIVED kinds this step transports (still/tracked/bbox are not sent). */
export const EXPORT_REVIEW_IMAGE_KINDS = ["contact-sheet", "strip", "crop"] as const;

/** One review image identity attached to the export outcome (node §9). */
export interface ExportReviewImageIdentity {
  readonly observationId: string;
  /**
   * The evidence entry's admission revision and the transport binding (the
   * FP15 deliverer compares it with the stored entry). When the DERIVED bytes
   * already exist under an earlier revision (R1: FP15-FIX-01-AUDIT-001) this
   * stays the ORIGINAL admission revision, never the current export's.
   */
  readonly revisionId: string;
  /** The evidence entry's original admission revision (equal to `revisionId`; explicit for honesty). */
  readonly admissionRevisionId: string;
  /** The current export receipt's revision, whose artifact produced this observation. */
  readonly currentRevisionId: string;
  /** True when the bytes were reused from an earlier admission instead of admitted now. */
  readonly reused: boolean;
  readonly frameIndex: number;
  readonly mime: ReviewImageMimeType;
  readonly evidenceRef: string;
  readonly sha256: string;
}

/** The `reviewImages` envelope an export outcome carries (node §6 item 2 / §9). */
export interface ExportReviewImagesEnvelope {
  readonly projectId: string;
  readonly images: readonly ExportReviewImageIdentity[];
  /**
   * Present only when the producer or the pre-check failed. The export itself
   * remains successful; the FP15 dispatcher turns this into a non-fatal typed
   * error block.
   */
  readonly error?: { readonly code: ReviewImageTransportErrorCode; readonly message: string };
}

/** A successful export outcome plus the optional review-image envelope. */
export type ExportSuccessWithReviewImages = ExportSuccess & {
  readonly reviewImages?: ExportReviewImagesEnvelope;
};

/** Options of {@link createExportReviewImageStep}. */
export interface ExportReviewImageStepOptions {
  readonly connection: ProjectStoreConnection;
  readonly evidenceStore: EvidenceStore;
  /** Bounded work area root (the producer's output dir and kinocut temp live under it). */
  readonly dataDir: string;
  /** I-3 allowed roots for the published artifact and the bounded work directory. */
  readonly allowedRoots: readonly string[];
  /** Overridable caps (defaults to the measured FP15 table); tests may narrow them. */
  readonly limits?: ReviewImageLimits;
  /** Deterministic index override (tests); defaults to the bounded selection below. */
  readonly indexes?: readonly number[];
  /** Contact-sheet grid override (tests exercise the over-cap producer case). */
  readonly contactSheetGrid?: { readonly rows: number; readonly cols: number };
  /** Crop box override; defaults to a centred half-frame box. */
  readonly cropBox?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** I-4 ceiling forwarded to the FP13 producer. */
  readonly maxOutputBytes?: number;
  /**
   * The executed-document identity the artifact was produced from. Defaults to
   * the receipt's; an override different from the receipt makes the producer
   * return ineligible artifacts, which this step refuses (never admitted).
   */
  readonly sourceExecutedDocumentRef?: string;
}

/** The app-side step the composition root calls after a successful export. */
export interface ExportReviewImageStep {
  attach(
    outcome: ExportSuccess,
    projectId: string,
    shot: ShotEntity,
  ): Promise<ExportSuccessWithReviewImages>;
}

const STRIP_GAP_PX = 2;
const STRIP_DIRECTION_SLACK = STRIP_GAP_PX;

interface ProjectRenderFacts {
  readonly composition: Composition;
}

function readProjectFacts(
  connection: ProjectStoreConnection,
  projectId: string,
): ProjectRenderFacts | null {
  const row = connection.db
    .prepare("SELECT composition_json FROM projects WHERE id = ?")
    .get(projectId) as unknown as { composition_json: string } | undefined;
  if (row === undefined) return null;
  const composition = JSON.parse(row.composition_json) as Composition;
  return { composition };
}

function hexOf(contentHash: string): string {
  return contentHash.startsWith("sha256:") ? contentHash.slice("sha256:".length) : contentHash;
}

/** Deterministic first/middle/last plus evenly spaced indexes, bounded by the strip caps. */
export function selectReviewFrameIndexes(
  frameCount: number,
  width: number,
  height: number,
  limits: ReviewImageLimits = REVIEW_IMAGE_LIMITS,
): number[] {
  if (!Number.isInteger(frameCount) || frameCount <= 0) return [];
  const frameBytes = Math.max(1, width * height * 4);
  const byWidth = Math.floor(
    (limits.maxDimensionPx + STRIP_DIRECTION_SLACK) / (width + STRIP_DIRECTION_SLACK),
  );
  const byBytes = Math.floor(limits.maxImageBytes / frameBytes);
  const maxCount = Math.max(1, Math.min(frameCount, byWidth, byBytes));
  if (maxCount === 1) return [0];
  if (maxCount === 2) return [0, frameCount - 1];
  const selected = new Set<number>();
  for (let i = 0; i < maxCount; i += 1) {
    selected.add(Math.round((i * (frameCount - 1)) / (maxCount - 1)));
  }
  return [...selected].sort((left, right) => left - right);
}

/** A bounded grid whose longest side stays under the cap at native tile size. */
export function selectContactSheetGrid(
  count: number,
  width: number,
  limits: ReviewImageLimits = REVIEW_IMAGE_LIMITS,
): { rows: number; cols: number } {
  const cols = Math.max(1, Math.min(count, Math.floor(limits.maxDimensionPx / Math.max(1, width))));
  return { rows: Math.max(1, Math.ceil(count / cols)), cols };
}

function typedError(
  code: ReviewImageTransportErrorCode,
  message: string,
): ReviewImageTransportError {
  return new ReviewImageTransportError(code, message);
}

function producerErrorCode(error: unknown): ReviewImageTransportErrorCode {
  if (error instanceof ReviewImageTransportError) {
    return error.code;
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && code.startsWith("EVIDENCE_")) {
    return "TRANSPORT_INVALID_REQUEST";
  }
  return "TRANSPORT_INVALID_REQUEST";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class ExportReviewImageProducer implements ExportReviewImageStep {
  private readonly options: ExportReviewImageStepOptions;
  private readonly limits: ReviewImageLimits;

  public constructor(options: ExportReviewImageStepOptions) {
    this.options = options;
    this.limits = options.limits ?? REVIEW_IMAGE_LIMITS;
  }

  public async attach(
    outcome: ExportSuccess,
    projectId: string,
    shot: ShotEntity,
  ): Promise<ExportSuccessWithReviewImages> {
    try {
      const envelope = await this.build(outcome, projectId, shot);
      return { ...outcome, reviewImages: envelope };
    } catch (error) {
      // The export already succeeded and stays published: a producer/delivery
      // failure is a non-fatal typed review-image error.
      return {
        ...outcome,
        reviewImages: {
          projectId,
          images: [],
          error: { code: producerErrorCode(error), message: messageOf(error) },
        },
      };
    }
  }

  private async build(
    outcome: ExportSuccess,
    projectId: string,
    shot: ShotEntity,
  ): Promise<ExportReviewsEnvelopeBuild> {
    const facts = readProjectFacts(this.options.connection, projectId);
    if (facts === null) {
      throw typedError("TRANSPORT_INVALID_REQUEST", `project ${JSON.stringify(projectId)} does not exist.`);
    }
    const { width, height, fps } = facts.composition;
    const frameCount = shot.time.durationInFrames;
    if (!Number.isInteger(frameCount) || frameCount <= 0) {
      throw typedError("TRANSPORT_INVALID_REQUEST", "the shot carries no positive frame count.");
    }

    const indexes =
      this.options.indexes !== undefined
        ? [...new Set(this.options.indexes)]
        : selectReviewFrameIndexes(frameCount, width, height, this.limits);
    if (indexes.length === 0) {
      throw typedError("TRANSPORT_INVALID_REQUEST", "no review frame index could be selected.");
    }
    if (indexes.length > this.limits.maxImagesPerCall) {
      throw typedError(
        "TRANSPORT_COUNT_EXCEEDED",
        `${indexes.length} review images requested, above the ${this.limits.maxImagesPerCall} per-call bound.`,
      );
    }

    const grid = this.options.contactSheetGrid ?? selectContactSheetGrid(indexes.length, width, this.limits);
    const cropBox =
      this.options.cropBox ?? {
        x: Math.floor(width / 4),
        y: Math.floor(height / 4),
        width: Math.max(1, Math.floor(width / 2)),
        height: Math.max(1, Math.floor(height / 2)),
      };
    const revisionId = outcome.receipt.revisionId;
    const executedDocumentRef = outcome.receipt.executedDocumentRef;
    const sourceExecutedDocumentRef = this.options.sourceExecutedDocumentRef ?? executedDocumentRef;
    const workDir = join(this.options.dataDir, "review-evidence", hexOf(outcome.receipt.finalArtifact.contentHash));
    const tempDir = join(this.options.dataDir, "review-evidence-tmp");
    mkdirSync(tempDir, { recursive: true });

    const result = await generateInspectionEvidence(
      {
        artifactPath: outcome.receipt.finalArtifact.path,
        fps,
        frameCount,
        sourceExecutedDocumentRef,
        receiptExecutedDocumentRef: executedDocumentRef,
        indexes,
        trackedIndexes: [],
        cropBox,
        contactSheetGrid: grid,
        layoutBoxes: [],
        outputDir: workDir,
        allowedRoots: this.options.allowedRoots,
      },
      {
        ...(this.options.maxOutputBytes !== undefined
          ? { maxOutputBytes: this.options.maxOutputBytes }
          : {}),
        tempDir,
      },
    );
    if (!result.referenceEligible) {
      throw typedError(
        "EVIDENCE_INELIGIBLE",
        "the inspected artifact was produced from a different executed document than the export " +
          "receipt names; its review images are never admitted or delivered.",
      );
    }

    const byKind = new Map(result.artifacts.map((artifact) => [artifact.kind, artifact]));
    const selected = EXPORT_REVIEW_IMAGE_KINDS.map((kind) => {
      const artifact = byKind.get(kind);
      if (artifact === undefined) {
        throw typedError("TRANSPORT_INVALID_REQUEST", `the producer returned no ${kind} artifact.`);
      }
      if (!artifact.referenceEligible) {
        throw typedError("EVIDENCE_INELIGIBLE", `the ${kind} artifact is not reference_eligible.`);
      }
      return artifact;
    });

    const bytesByKind = new Map<string, Uint8Array>();
    let totalBytes = 0;
    for (const artifact of selected) {
      const bytes = new Uint8Array(readFileSync(artifact.path));
      const actual = computeContentHash(bytes);
      if (actual !== artifact.sha256) {
        throw typedError(
          "EVIDENCE_TAMPERED",
          `the produced ${artifact.kind} hashes to ${actual}, not the producer's ${artifact.sha256}.`,
        );
      }
      // Reuse the transport's own MIME/byte/dimension checks (no silent resize).
      assertReviewImageDeliverable(bytes, "image/png", this.limits);
      totalBytes += bytes.byteLength;
      if (totalBytes > this.limits.maxTotalBytes) {
        throw typedError(
          "TRANSPORT_TOTAL_BYTES_EXCEEDED",
          `${totalBytes} total bytes, above the ${this.limits.maxTotalBytes} per-call bound.`,
        );
      }
      bytesByKind.set(artifact.kind, bytes);
    }

    const observationId = `export-review:${projectId}:${revisionId}:${outcome.receipt.finalArtifact.contentHash}`;
    const representativeFrameIndex = indexes[0]!;
    const images: ExportReviewImageIdentity[] = [];
    for (const artifact of selected) {
      const bytes = bytesByKind.get(artifact.kind);
      if (bytes === undefined) {
        throw typedError("TRANSPORT_INVALID_REQUEST", `the ${artifact.kind} bytes were not read.`);
      }
      images.push(
        this.admitOrReuse({
          projectId,
          kind: artifact.kind,
          bytes,
          ref: artifact.sha256,
          currentRevisionId: revisionId,
          observationId,
          binding: {
            revisionId,
            frameIndex: representativeFrameIndex,
            executedDocumentRef,
            shotId: shot.id,
          },
        }),
      );
    }

    return { projectId, images };
  }

  /**
   * R1 (FP15-FIX-01-AUDIT-001): admit the DERIVED bytes through the ONE FP14
   * store, or — when the SAME bytes were already admitted under an earlier
   * revision — resolve and reuse that existing entry instead of re-admitting it
   * (the store's `conflicting-admission` rule refuses a second identity for one
   * content hash). The reuse is honest: the transport binding stays the
   * evidence's ORIGINAL admission revision and the identity discloses both that
   * revision and the current export receipt's revision, so a model can never
   * read the old image as a freshly generated one.
   */
  private admitOrReuse(input: {
    readonly projectId: string;
    readonly kind: EvidenceKind;
    readonly bytes: Uint8Array;
    readonly ref: string;
    readonly currentRevisionId: string;
    readonly observationId: string;
    readonly binding: EvidenceBinding;
  }): ExportReviewImageIdentity {
    let record: EvidenceRecord;
    try {
      record = this.options.evidenceStore.putEvidence({
        projectId: input.projectId,
        kind: input.kind,
        bytes: input.bytes,
        binding: input.binding,
        referenceEligible: true,
      });
    } catch (error) {
      if (!(error instanceof EvidenceStoreError) || error.code !== "conflicting-admission") {
        throw error;
      }
      const existing = readEvidenceEntry(this.options.connection, input.projectId, input.ref);
      if (existing === null) throw error;
      record = this.reusableRecord(existing, input);
    }
    if (record.ref !== input.ref) {
      throw typedError(
        "EVIDENCE_TAMPERED",
        `the store admitted ${record.ref}, not the produced ${input.ref}.`,
      );
    }
    return {
      observationId: input.observationId,
      revisionId: record.binding.revisionId,
      admissionRevisionId: record.binding.revisionId,
      currentRevisionId: input.currentRevisionId,
      reused: record.binding.revisionId !== input.currentRevisionId,
      frameIndex: record.binding.frameIndex,
      mime: "image/png",
      evidenceRef: record.ref,
      sha256: record.ref,
    };
  }

  /**
   * The only existing entry this step may reuse: the SAME kind, still
   * reference-eligible, bound to the SAME shot, frame and executed document —
   * only the project revision differs. Anything else is a genuine admission
   * conflict and fails closed as a typed, non-fatal review-image error.
   */
  private reusableRecord(
    existing: EvidenceRecord,
    input: {
      readonly kind: EvidenceKind;
      readonly currentRevisionId: string;
      readonly binding: EvidenceBinding;
    },
  ): EvidenceRecord {
    if (existing.kind !== input.kind) {
      throw typedError(
        "TRANSPORT_INVALID_REQUEST",
        `the ${input.kind} bytes are already admitted as a ${existing.kind}; refusing to present ` +
          "them as this export's review image.",
      );
    }
    if (!existing.referenceEligible) {
      throw typedError(
        "EVIDENCE_INELIGIBLE",
        `the ${input.kind} bytes are already admitted as a non-reference-eligible entry; they ` +
          "cannot be reused for review.",
      );
    }
    const binding = existing.binding;
    if (
      binding.shotId !== input.binding.shotId ||
      binding.frameIndex !== input.binding.frameIndex ||
      binding.executedDocumentRef !== input.binding.executedDocumentRef
    ) {
      throw typedError(
        "TRANSPORT_INVALID_REQUEST",
        `the ${input.kind} bytes are already admitted with a different shot, frame or executed ` +
          "document; refusing to present an unrelated entry as this export's review image.",
      );
    }
    if (binding.revisionId === input.currentRevisionId) {
      // putEvidence would have taken its idempotent path; reaching here means a
      // race or an unexpected store state.
      throw typedError(
        "TRANSPORT_INVALID_REQUEST",
        `the ${input.kind} entry is already admitted for the current revision but could not be ` +
          "re-put idempotently.",
      );
    }
    return existing;
  }
}

type ExportReviewsEnvelopeBuild = Omit<ExportReviewImagesEnvelope, "error">;

/** Create the app-side export review-image step (the ONE producer/admission path). */
export function createExportReviewImageStep(
  options: ExportReviewImageStepOptions,
): ExportReviewImageStep {
  return new ExportReviewImageProducer(options);
}
