// FP13-inspection-evidence-artifacts — inspection evidence set orchestration.
//
// ACR-FACTORY-FP13-001 §6 items 2/3/4 + node §6/§9: compose the full inspection
// evidence set (still, contact sheet, strip, crop, tracked crop, bbox overlay,
// reading-time) from ONE rendered artifact, extracting frames through kinocut
// (I-13) and returning each artifact by path/size/hash (AI-18 — no raw bytes
// cross JSON/MCP) with an AI-06 `reference_eligible` flag.
//
// Eligibility (AI-06): an artifact is `reference_eligible` ONLY when the artifact
// it was produced from is the artifact whose executed document equals the
// receipt's `executedDocumentRef` (FP03 identity); otherwise every artifact is
// `ineligible` — it still exists for humans but is never transported to a model
// (that is FP15's scope, not this node's).
//
// The contact sheet is produced by feeding the extracted frames to the EXISTING
// N06-05 generator (no second generator is written here). The image composition
// primitives are the pure verifier generators (see @motion/verifier
// `evidence-artifacts`); this module is the media/decode/orchestration half.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  composeStrip,
  composeTrackedCrop,
  cropImage,
  deriveReadingTime,
  encodeRgbaPng,
  exportReadingTimeLayoutBoxes,
  generateContactSheet,
  overlayBbox,
  type ContactSheetFrame,
  type ContactSheetFrameSource,
  type HostLayoutBoxMetadata,
  type PixelBox,
  type RgbaColor,
  type RgbaImage,
} from "@motion/verifier";

import { ExportError } from "../errors.js";
import { sha256OfBuffer } from "../hash.js";
import { createPathPolicy, validateOutputPath } from "../paths.js";
import { decodePng } from "./png.js";
import {
  DEFAULT_EVIDENCE_OUTPUT_BYTES,
  DEFAULT_FRAME_EXTRACTION_TIMEOUT_MS,
  extractFrames,
  type ExtractedFrame,
  type ExtractFramesOptions,
} from "./frame-extraction.js";

/** The kinds of inspection-evidence artifact this node produces. */
export type EvidenceArtifactKind =
  | "still"
  | "contact-sheet"
  | "strip"
  | "crop"
  | "tracked-crop"
  | "bbox-overlay"
  | "reading-time";

/** One evidence artifact, referenced by path/size/hash + AI-06 eligibility. */
export interface InspectionEvidenceArtifact {
  readonly kind: EvidenceArtifactKind;
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly referenceEligible: boolean;
}

/** Request for {@link generateInspectionEvidence}. */
export interface InspectionEvidenceRequest {
  /** Absolute path of the rendered artifact to inspect. */
  readonly artifactPath: string;
  /** Frames per second (index → timestamp). */
  readonly fps: number;
  /** Known frame count of the artifact. */
  readonly frameCount: number;
  /**
   * Executed document identity of the artifact the evidence is produced from
   * (FP03). When it equals `receiptExecutedDocumentRef` the artifacts are
   * `reference_eligible`; otherwise every artifact is `ineligible`.
   */
  readonly sourceExecutedDocumentRef: string;
  /** The receipt's `executedDocumentRef` (FP03 identity). */
  readonly receiptExecutedDocumentRef: string;
  /** Frame indexes used for the still / contact sheet / strip / crop / bbox. */
  readonly indexes: readonly number[];
  /** Frame indexes the same crop box is tracked over (tracked crop). */
  readonly trackedIndexes: readonly number[];
  /** Host-reported region for crop and bbox overlay. */
  readonly cropBox: PixelBox;
  /** Contact-sheet grid (rows × cols). */
  readonly contactSheetGrid: { readonly rows: number; readonly cols: number };
  /** Host layout boxes for the reading-time estimate. */
  readonly layoutBoxes: readonly HostLayoutBoxMetadata[];
  /** Bounded work directory every artifact is written into. */
  readonly outputDir: string;
  /** Allowed path roots (I-3). */
  readonly allowedRoots: readonly string[];
}

/** Result of {@link generateInspectionEvidence}. */
export interface InspectionEvidenceResult {
  readonly referenceEligible: boolean;
  readonly artifacts: readonly InspectionEvidenceArtifact[];
  readonly frames: readonly ExtractedFrame[];
  readonly totalBytes: number;
}

/** Options for {@link generateInspectionEvidence}. */
export interface InspectionEvidenceOptions extends ExtractFramesOptions {
  /** Total output byte ceiling across frames + artifacts (I-4). */
  readonly maxOutputBytes?: number;
  /** Per-extraction timeout (I-4). */
  readonly timeoutMs?: number;
  /** stdout byte ceiling per kinocut call; defaults to `DEFAULT_MAX_STDOUT_BYTES`. */
  readonly maxStdoutBytes?: number;
  /** stderr byte ceiling per kinocut call; defaults to `DEFAULT_MAX_STDERR_BYTES`. */
  readonly maxStderrBytes?: number;
}

function invalid(message: string): ExportError {
  return new ExportError("INVALID_REQUEST", message);
}

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw invalid(`${label} must be a non-empty string`);
  }
  return value;
}

interface WrittenArtifact {
  readonly kind: EvidenceArtifactKind;
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/**
 * Generate the full inspection-evidence set from one rendered artifact.
 *
 * @throws ExportError with a stable `code` on any failure (see
 *   {@link import("../errors.js").EXPORT_ERROR_CODES}).
 */
export async function generateInspectionEvidence(
  request: InspectionEvidenceRequest,
  options: InspectionEvidenceOptions = {},
): Promise<InspectionEvidenceResult> {
  if (request === null || typeof request !== "object") {
    throw invalid("generateInspectionEvidence request must be an object");
  }
  const sourceRef = requireNonEmptyString(
    request.sourceExecutedDocumentRef,
    "sourceExecutedDocumentRef",
  );
  const receiptRef = requireNonEmptyString(
    request.receiptExecutedDocumentRef,
    "receiptExecutedDocumentRef",
  );
  const referenceEligible = sourceRef === receiptRef;

  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_EVIDENCE_OUTPUT_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FRAME_EXTRACTION_TIMEOUT_MS;

  const indexes = [...new Set(request.indexes)];
  const trackedIndexes = [...new Set(request.trackedIndexes)];
  if (indexes.length === 0) {
    throw invalid("generateInspectionEvidence requires at least one frame index");
  }
  const allIndexes = [...new Set([...indexes, ...trackedIndexes])].sort((a, b) => a - b);

  mkdirSync(request.outputDir, { recursive: true });
  const framesDir = join(request.outputDir, "frames");

  const extraction = await extractFrames(
    {
      artifactPath: request.artifactPath,
      fps: request.fps,
      frameCount: request.frameCount,
      indexes: allIndexes,
      outputDir: framesDir,
      allowedRoots: request.allowedRoots,
      timeoutMs,
      maxOutputBytes,
      ...(options.maxStdoutBytes !== undefined ? { maxStdoutBytes: options.maxStdoutBytes } : {}),
      ...(options.maxStderrBytes !== undefined ? { maxStderrBytes: options.maxStderrBytes } : {}),
    },
    {
      ...(options.transport !== undefined ? { transport: options.transport } : {}),
      ...(options.tempDir !== undefined ? { tempDir: options.tempDir } : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
    },
  );

  const decodedByIndex = new Map<number, RgbaImage>();
  for (const frame of extraction.frames) {
    if (frame.index === null) continue;
    const decoded = decodePng(readFileSync(frame.path));
    decodedByIndex.set(frame.index, { width: decoded.width, height: decoded.height, rgba: decoded.rgba });
  }
  const orderedDecoded: RgbaImage[] = [];
  for (const index of indexes) {
    const image = decodedByIndex.get(index);
    if (image !== undefined) orderedDecoded.push(image);
  }
  const trackedDecoded: RgbaImage[] = [];
  for (const index of trackedIndexes) {
    const image = decodedByIndex.get(index);
    if (image !== undefined) trackedDecoded.push(image);
  }
  if (orderedDecoded.length === 0) {
    throw new ExportError("FRAME_EXTRACTION_FAILED", "no requested frame could be decoded");
  }

  const policy = createPathPolicy(request.allowedRoots, ["png", "json"]);
  const written: WrittenArtifact[] = [];

  const writeArtifact = (kind: EvidenceArtifactKind, fileName: string, bytes: Uint8Array): void => {
    const path = validateOutputPath(policy, join(request.outputDir, fileName));
    writeFileSync(path, bytes);
    if (!existsSync(path)) {
      throw new ExportError("FRAME_EXTRACTION_FAILED", `artifact was not written: ${path}`);
    }
    written.push({ kind, path, sizeBytes: statSync(path).size, sha256: sha256OfBuffer(bytes) });
  };

  // still — the first extracted frame file is itself the still artifact.
  const firstFrame = extraction.frames.find((frame) => indexes.includes(frame.index ?? -1));
  if (firstFrame === undefined) {
    throw new ExportError("FRAME_EXTRACTION_FAILED", "no still frame was extracted");
  }
  written.push({
    kind: "still",
    path: firstFrame.path,
    sizeBytes: firstFrame.sizeBytes,
    sha256: firstFrame.sha256,
  });

  // contact sheet — fed to the EXISTING N06-05 generator (no second generator).
  const sheetFrames: ContactSheetFrame[] = orderedDecoded.map((image, index) => ({
    frameNumber: index,
    width: image.width,
    height: image.height,
    rgba: image.rgba,
  }));
  const frameSource: ContactSheetFrameSource = {
    frameCount: sheetFrames.length,
    getFrame: (frameNumber) => sheetFrames[frameNumber] ?? null,
  };
  const sheet = generateContactSheet(
    {
      renderedArtifactRef: extraction.artifact.sha256,
      suspectFrameRefs: [],
      gridDimensions: {
        rows: request.contactSheetGrid.rows,
        cols: request.contactSheetGrid.cols,
      },
    },
    frameSource,
  );
  writeArtifact("contact-sheet", "contact-sheet.png", sheet.image.bytes);

  // strip — the requested frames in sequence.
  const strip = composeStrip(orderedDecoded, {
    direction: "horizontal",
    gapPixels: 2,
    background: BLACK,
  });
  writeArtifact("strip", "strip.png", encodeRgbaPng(strip.width, strip.height, strip.rgba));

  // crop — the host-reported box on the first frame.
  const cropped = cropImage(orderedDecoded[0]!, request.cropBox);
  writeArtifact("crop", "crop.png", encodeRgbaPng(cropped.width, cropped.height, cropped.rgba));

  // tracked crop — the same region over the tracked interval.
  if (trackedDecoded.length > 0) {
    const tracked = composeTrackedCrop(trackedDecoded, request.cropBox, {
      direction: "horizontal",
      gapPixels: 2,
      background: BLACK,
    });
    writeArtifact("tracked-crop", "tracked-crop.png", encodeRgbaPng(tracked.width, tracked.height, tracked.rgba));
  }

  // bbox overlay — the host-reported box drawn on the first frame.
  const bbox = overlayBbox(orderedDecoded[0]!, request.cropBox);
  writeArtifact("bbox-overlay", "bbox-overlay.png", encodeRgbaPng(bbox.width, bbox.height, bbox.rgba));

  // reading-time data — from host layout boxes (deterministic on fixed text).
  const readingTime = deriveReadingTime(exportReadingTimeLayoutBoxes(request.layoutBoxes), {
    fps: request.fps,
  });
  writeArtifact(
    "reading-time",
    "reading-time.json",
    Buffer.from(JSON.stringify(readingTime, null, 2), "utf8"),
  );

  const artifactBytes = written.reduce((sum, artifact) => sum + artifact.sizeBytes, 0);
  const totalBytes = extraction.totalBytes + artifactBytes;
  if (totalBytes > maxOutputBytes) {
    throw new ExportError(
      "EVIDENCE_OUTPUT_LIMIT",
      `inspection evidence (${totalBytes} bytes) exceeds the ${maxOutputBytes}-byte I-4 output ceiling`,
    );
  }

  const artifacts: InspectionEvidenceArtifact[] = written.map((artifact) => ({
    kind: artifact.kind,
    path: artifact.path,
    sizeBytes: artifact.sizeBytes,
    sha256: artifact.sha256,
    referenceEligible,
  }));

  return {
    referenceEligible,
    artifacts,
    frames: extraction.frames,
    totalBytes,
  };
}

const BLACK: RgbaColor = [0, 0, 0, 255];
