// N06-05-contact-sheet-generator — generator assembly.
//
// Wires the pure steps together: plan suspect-first cells from N06-03 evidence
// (node §6/§8), rasterize the N×M grid, PNG-encode it, content-address it with an
// N02 AI-11 CAS-lite handle, and expose the structured labels + an N06-01
// `evidence-ref` so the registry can cite the artifact (node §6/§9).
//
// NO adjudication: this module never returns a pass/fail/approved verdict. The
// labels are raw metadata; `clean ≠ approval` (AI-14) is preserved by simply not
// expressing an approval field anywhere.
//
// I-6: every dynamic string in the output metadata is escaped before exposure.

import type { CheckEvidenceRef } from "../registry/index.js";
import {
  CONTACT_SHEET_DEFAULTS,
  type ContactSheetFrameLabel,
  type ContactSheetFrameSource,
  type ContactSheetOptions,
  type ContactSheetRequest,
  type ContactSheetResult,
  type MeasurementResultLike,
  type SuspectFrameRef,
} from "./contract.js";
import { escapeUntrustedText } from "./escape.js";
import { planContactSheetCells } from "./plan.js";
import { encodeRgbaPng } from "./png.js";
import { rasterizeContactSheet } from "./rasterize.js";
import { sha256Ref } from "./sha256.js";

/**
 * Collect suspect-frame refs from N06-03 measurement results.
 *
 * Only `check`/`suspect` results contribute; every `frameRefs` entry becomes one
 * {@link SuspectFrameRef}. This is the ONLY sanctioned source of suspect frames —
 * the generator consumes N06-03 evidence rather than sampling independently
 * (node §8).
 */
export function collectSuspectFrameRefs(
  results: readonly MeasurementResultLike[],
): readonly SuspectFrameRef[] {
  const refs: SuspectFrameRef[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    if (result.confidence !== "check" && result.confidence !== "suspect") continue;
    for (const frameNumber of result.frameRefs) {
      const key = `${result.checkId}:${frameNumber}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({
        frameNumber,
        checkId: result.checkId,
        confidence: result.confidence,
        numericEvidence: result.numericEvidence,
      });
    }
  }
  return Object.freeze(refs);
}

function resolveOptions(options?: Partial<ContactSheetOptions>): ContactSheetOptions {
  return {
    thumbnailWidth: options?.thumbnailWidth ?? CONTACT_SHEET_DEFAULTS.thumbnailWidth,
    thumbnailHeight: options?.thumbnailHeight ?? CONTACT_SHEET_DEFAULTS.thumbnailHeight,
    borderPixels: options?.borderPixels ?? CONTACT_SHEET_DEFAULTS.borderPixels,
    background: options?.background ?? CONTACT_SHEET_DEFAULTS.background,
    frameBorder: options?.frameBorder ?? CONTACT_SHEET_DEFAULTS.frameBorder,
    flaggedBorder: options?.flaggedBorder ?? CONTACT_SHEET_DEFAULTS.flaggedBorder,
  };
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`contact sheet ${label} must be a positive integer, got ${value}`);
  }
  return value;
}

function buildLabel(cell: {
  readonly index: number;
  readonly frameNumber: number | null;
  readonly checkId?: string;
  readonly source?: string;
  readonly flagged: boolean;
}): ContactSheetFrameLabel | null {
  if (cell.frameNumber === null) return null;
  const label: {
    index: number;
    frameNumber: number;
    checkId?: string;
    source?: string;
    flagged: boolean;
  } = { index: cell.index, frameNumber: cell.frameNumber, flagged: cell.flagged };
  if (cell.checkId !== undefined) label.checkId = escapeUntrustedText(cell.checkId);
  if (cell.source !== undefined) label.source = escapeUntrustedText(cell.source);
  return label;
}

/**
 * Generate a contact sheet from a request + injected read-only frame source.
 *
 * Deterministic and pure apart from the injected `frameSource` read. The output
 * image is a real PNG (`image.bytes`) with a CAS-lite `imageRef`; the caller
 * persists the bytes under that handle (large binaries are never committed).
 */
export function generateContactSheet(
  request: ContactSheetRequest,
  frameSource: ContactSheetFrameSource,
  options?: Partial<ContactSheetOptions>,
): ContactSheetResult {
  const rows = positiveInteger(request.gridDimensions.rows, "gridDimensions.rows");
  const cols = positiveInteger(request.gridDimensions.cols, "gridDimensions.cols");
  const resolved = resolveOptions(options);
  const frameCount =
    Number.isInteger(frameSource.frameCount) && frameSource.frameCount > 0
      ? frameSource.frameCount
      : 0;

  const cells = planContactSheetCells({ ...request, gridDimensions: { rows, cols } }, frameCount);
  const raster = rasterizeContactSheet(cells, rows, cols, frameSource, resolved);
  const bytes = encodeRgbaPng(raster.width, raster.height, raster.rgba);
  const imageRef = sha256Ref(bytes);

  const frameLabels: ContactSheetFrameLabel[] = [];
  for (const cell of cells) {
    const label = buildLabel(cell);
    if (label !== null) frameLabels.push(label);
  }

  const note = escapeUntrustedText(
    `P11 contact sheet ${rows}x${cols} (${frameLabels.length} cells) of ${request.renderedArtifactRef}`,
  );
  const evidenceRef: CheckEvidenceRef = Object.freeze({ casRef: imageRef, note });

  return Object.freeze({
    imageRef,
    image: Object.freeze({ width: raster.width, height: raster.height, bytes }),
    frameLabels: Object.freeze(frameLabels),
    evidenceRef,
  });
}

/**
 * Serialize the structured metadata as a JSON sidecar.
 *
 * Dynamic string fields are already escaped by {@link generateContactSheet}; the
 * sidecar therefore contains no raw `<`/`>`/`&` from untrusted input (I-6). This
 * helper is provided so callers write the sidecar consistently (node §6).
 */
export function serializeContactSheetSidecar(result: ContactSheetResult): string {
  return JSON.stringify(
    {
      imageRef: result.imageRef,
      width: result.image.width,
      height: result.image.height,
      frameLabels: result.frameLabels,
      evidenceRef: result.evidenceRef,
    },
    null,
    2,
  );
}
