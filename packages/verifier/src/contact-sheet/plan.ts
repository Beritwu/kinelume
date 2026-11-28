// N06-05-contact-sheet-generator — suspect-first frame planning.
//
// Node §6/§8 discipline: the sheet's frames are the N06-03 suspect frames FIRST;
// uniform sampling across the artifact is permitted ONLY as filler for the cells
// the suspects do not occupy. The planner NEVER replaces suspects with a uniform
// sample and NEVER samples the artifact instead of consuming measurement evidence.
//
// Pure/deterministic: same request + same frame count ⇒ same plan. No randomness,
// no clock, no I/O.

import type { ContactSheetCell, ContactSheetRequest, SuspectFrameRef } from "./contract.js";

/** Uniform filler samples over `[0, frameCount)`, skipping `exclude`. */
function uniformSample(frameCount: number, count: number, exclude: ReadonlySet<number>): number[] {
  if (frameCount <= 0 || count <= 0) return [];
  const selected: number[] = [];
  const used = new Set(exclude);

  for (let i = 0; i < count && used.size < frameCount; i++) {
    const candidate =
      count === 1
        ? Math.floor((frameCount - 1) / 2)
        : Math.round((i * (frameCount - 1)) / (count - 1));
    if (!used.has(candidate)) {
      used.add(candidate);
      selected.push(candidate);
    }
  }

  let cursor = 0;
  while (selected.length < count && used.size < frameCount) {
    if (!used.has(cursor)) {
      used.add(cursor);
      selected.push(cursor);
    }
    cursor++;
  }

  return selected;
}

/**
 * Group suspect refs by frame number, keeping the first occurrence order for the
 * joined `checkId` list and the first non-empty `source`. Out-of-range frames are
 * dropped only when a positive `frameCount` is known.
 */
function groupSuspects(
  refs: readonly SuspectFrameRef[],
  frameCount: number,
): Map<number, { readonly checkIds: string[]; readonly source?: string }> {
  const grouped = new Map<number, { checkIds: string[]; source?: string }>();
  for (const ref of refs) {
    const frame = ref.frameNumber;
    if (!Number.isInteger(frame) || frame < 0) continue;
    if (frameCount > 0 && frame >= frameCount) continue;
    const existing = grouped.get(frame);
    if (existing === undefined) {
      const entry: { checkIds: string[]; source?: string } = { checkIds: [ref.checkId] };
      if (ref.source !== undefined) entry.source = ref.source;
      grouped.set(frame, entry);
    } else if (!existing.checkIds.includes(ref.checkId)) {
      existing.checkIds.push(ref.checkId);
      if (existing.source === undefined && ref.source !== undefined) existing.source = ref.source;
    }
  }
  return grouped;
}

/**
 * Build the row-major grid plan.
 *
 * Order: suspect frames (ascending frame number, flagged) fill the first cells,
 * then uniform filler frames, then empty cells when the capacity exceeds the
 * available frames.
 */
export function planContactSheetCells(
  request: ContactSheetRequest,
  frameCount: number,
): readonly ContactSheetCell[] {
  const rows = request.gridDimensions.rows;
  const cols = request.gridDimensions.cols;
  const capacity = rows * cols;

  const grouped = groupSuspects(request.suspectFrameRefs, frameCount);
  const suspectFrames = [...grouped.keys()].sort((left, right) => left - right).slice(0, capacity);

  const suspectSet = new Set(suspectFrames);
  const fillerFrames = uniformSample(frameCount, capacity - suspectFrames.length, suspectSet);

  const cells: ContactSheetCell[] = [];
  for (const frame of suspectFrames) {
    const info = grouped.get(frame);
    const checkId = info === undefined ? "" : info.checkIds.join(",");
    const cell: {
      index: number;
      frameNumber: number | null;
      checkId?: string;
      source?: string;
      flagged: boolean;
    } = { index: cells.length, frameNumber: frame, checkId, flagged: true };
    if (info?.source !== undefined) cell.source = info.source;
    cells.push(cell);
  }
  for (const frame of fillerFrames) {
    cells.push({ index: cells.length, frameNumber: frame, flagged: false });
  }
  while (cells.length < capacity) {
    cells.push({ index: cells.length, frameNumber: null, flagged: false });
  }

  return Object.freeze(cells);
}
