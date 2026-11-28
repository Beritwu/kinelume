// N06-05-contact-sheet-generator — grid rasterization.
//
// Composes the planned cells into one RGBA8 sheet: each filled cell gets a
// deterministic nearest-neighbour thumbnail of the injected frame, framed by a
// border whose colour marks suspect frames (red) versus uniform fillers (grey).
// Empty cells keep the background colour.
//
// The node explicitly says the suspect mark may be structural metadata and does
// not mandate a pixel-rendering detail (§6 "不要求具体像素渲染实现细节"); the red
// border is provided in addition to the structured `flag`/`checkId` metadata so a
// plain VLM/human reader can spot it without any decode step.
//
// Pure: no I/O, no clock, no randomness.

import type {
  ContactSheetCell,
  ContactSheetFrameSource,
  ContactSheetOptions,
  RgbaColor,
} from "./contract.js";

export interface ContactSheetRaster {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

function writePixel(rgba: Uint8Array, width: number, x: number, y: number, color: RgbaColor): void {
  const offset = (y * width + x) * 4;
  rgba[offset] = color[0] & 0xff;
  rgba[offset + 1] = color[1] & 0xff;
  rgba[offset + 2] = color[2] & 0xff;
  rgba[offset + 3] = color[3] & 0xff;
}

function fillRect(
  rgba: Uint8Array,
  width: number,
  startX: number,
  startY: number,
  rectWidth: number,
  rectHeight: number,
  color: RgbaColor,
): void {
  for (let y = 0; y < rectHeight; y++) {
    for (let x = 0; x < rectWidth; x++) {
      writePixel(rgba, width, startX + x, startY + y, color);
    }
  }
}

function blitThumbnail(
  sheet: Uint8Array,
  sheetWidth: number,
  destX: number,
  destY: number,
  frame: { width: number; height: number; rgba: Uint8Array },
  thumbWidth: number,
  thumbHeight: number,
): void {
  if (frame.rgba.length !== frame.width * frame.height * 4) return;
  for (let y = 0; y < thumbHeight; y++) {
    const srcY = Math.min(frame.height - 1, Math.floor((y * frame.height) / thumbHeight));
    for (let x = 0; x < thumbWidth; x++) {
      const srcX = Math.min(frame.width - 1, Math.floor((x * frame.width) / thumbWidth));
      const src = (srcY * frame.width + srcX) * 4;
      writePixel(sheet, sheetWidth, destX + x, destY + y, [
        frame.rgba[src] ?? 0,
        frame.rgba[src + 1] ?? 0,
        frame.rgba[src + 2] ?? 0,
        frame.rgba[src + 3] ?? 0,
      ]);
    }
  }
}

/**
 * Rasterize `cells` into a `rows × cols` sheet of thumbnails.
 *
 * `cells.length` MUST equal `rows * cols` (the planner guarantees this).
 */
export function rasterizeContactSheet(
  cells: readonly ContactSheetCell[],
  rows: number,
  cols: number,
  frameSource: ContactSheetFrameSource,
  options: ContactSheetOptions,
): ContactSheetRaster {
  const border = options.borderPixels;
  const cellWidth = options.thumbnailWidth + border * 2;
  const cellHeight = options.thumbnailHeight + border * 2;
  const width = cols * cellWidth;
  const height = rows * cellHeight;
  const rgba = new Uint8Array(width * height * 4);

  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    if (cell === undefined) continue;
    const row = Math.floor(i / cols);
    const col = i % cols;
    const originX = col * cellWidth;
    const originY = row * cellHeight;

    fillRect(
      rgba,
      width,
      originX,
      originY,
      cellWidth,
      cellHeight,
      cell.flagged ? options.flaggedBorder : options.frameBorder,
    );

    if (cell.frameNumber === null) continue;
    const frame = frameSource.getFrame(cell.frameNumber);
    if (frame === null) continue;
    blitThumbnail(
      rgba,
      width,
      originX + border,
      originY + border,
      frame,
      options.thumbnailWidth,
      options.thumbnailHeight,
    );
  }

  return { width, height, rgba };
}
