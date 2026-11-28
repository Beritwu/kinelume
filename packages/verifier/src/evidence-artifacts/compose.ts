// FP13-inspection-evidence-artifacts — pure RGBA composition primitives.
//
// Every function here is a pure function of its arguments: no I/O, no clock, no
// randomness, no media decode (I-13). A caller supplies already-decoded frames
// (the sole decode/kinocut path is @motion/export-ffmpeg) and receives an RGBA
// buffer it can PNG-encode and content-address.
//
// Fail-closed: a crop/bbox region that leaves the frame, or an image whose
// declared dimensions disagree with its buffer, is a structured `RangeError`
// (never a silent clamp), so a bad host box cannot produce a plausible-looking
// but wrong artifact.
import type {
  BboxOverlayOptions,
  PixelBox,
  RgbaImage,
  StripDirection,
  StripOptions,
} from "./contract.js";
import { BBOX_DEFAULTS, STRIP_DEFAULTS } from "./contract.js";
import type { RgbaColor } from "../contact-sheet/contract.js";

const OPAQUE_BLACK: RgbaColor = [0, 0, 0, 255];

function assertImage(image: RgbaImage, label: string): void {
  if (
    !Number.isInteger(image.width) ||
    !Number.isInteger(image.height) ||
    image.width <= 0 ||
    image.height <= 0
  ) {
    throw new RangeError(`${label} dimensions must be positive integers, got ${image.width}x${image.height}`);
  }
  if (image.rgba.length !== image.width * image.height * 4) {
    throw new RangeError(
      `${label} buffer must be width*height*4 = ${image.width * image.height * 4} bytes, got ${image.rgba.length}`,
    );
  }
}

function assertBox(box: PixelBox, label: string): void {
  if (
    !Number.isInteger(box.x) ||
    !Number.isInteger(box.y) ||
    !Number.isInteger(box.width) ||
    !Number.isInteger(box.height) ||
    box.x < 0 ||
    box.y < 0 ||
    box.width <= 0 ||
    box.height <= 0
  ) {
    throw new RangeError(
      `${label} must be a positive-integer rectangle, got x=${box.x} y=${box.y} w=${box.width} h=${box.height}`,
    );
  }
}

function assertBoxWithin(box: PixelBox, width: number, height: number): void {
  if (box.x + box.width > width || box.y + box.height > height) {
    throw new RangeError(
      `box x=${box.x} y=${box.y} w=${box.width} h=${box.height} leaves the ${width}x${height} frame`,
    );
  }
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

/** Copy a source rectangle into a destination buffer at (destX, destY). */
function blit(
  dest: Uint8Array,
  destWidth: number,
  destX: number,
  destY: number,
  source: RgbaImage,
  sourceX: number,
  sourceY: number,
  copyWidth: number,
  copyHeight: number,
): void {
  for (let y = 0; y < copyHeight; y++) {
    const srcRow = ((sourceY + y) * source.width + sourceX) * 4;
    const srcSlice = source.rgba.subarray(srcRow, srcRow + copyWidth * 4);
    const destRow = ((destY + y) * destWidth + destX) * 4;
    dest.set(srcSlice, destRow);
  }
}

/**
 * Crop `box` out of `image`; the result is exactly `box.width x box.height`.
 *
 * A box that leaves the frame is refused (structured `RangeError`), so the
 * artifact's bounds always equal the host-reported box (node §10).
 */
export function cropImage(image: RgbaImage, box: PixelBox): RgbaImage {
  assertImage(image, "crop source");
  assertBox(box, "crop box");
  assertBoxWithin(box, image.width, image.height);
  const rgba = new Uint8Array(box.width * box.height * 4);
  blit(rgba, box.width, 0, 0, image, box.x, box.y, box.width, box.height);
  return { width: box.width, height: box.height, rgba };
}

/**
 * Place frames end to end (a "strip"): left-to-right or top-to-bottom.
 *
 * Frames of unequal size are aligned at the origin; the strip is as large as the
 * biggest frame. At least one frame is required.
 */
export function composeStrip(images: readonly RgbaImage[], options: StripOptions = {}): RgbaImage {
  if (images.length === 0) {
    throw new RangeError("composeStrip requires at least one frame");
  }
  images.forEach((image, index) => assertImage(image, `strip frame ${index}`));

  const direction: StripDirection = options.direction ?? STRIP_DEFAULTS.direction;
  const gap = options.gapPixels ?? STRIP_DEFAULTS.gapPixels;
  if (!Number.isInteger(gap) || gap < 0) {
    throw new RangeError(`strip gapPixels must be a non-negative integer, got ${gap}`);
  }
  const background: RgbaColor = options.background ?? OPAQUE_BLACK;

  let width: number;
  let height: number;
  if (direction === "horizontal") {
    width = 0;
    height = 0;
    for (const image of images) {
      width += image.width;
      height = Math.max(height, image.height);
    }
    width += gap * (images.length - 1);
  } else {
    width = 0;
    height = 0;
    for (const image of images) {
      height += image.height;
      width = Math.max(width, image.width);
    }
    height += gap * (images.length - 1);
  }

  const rgba = new Uint8Array(width * height * 4);
  fillRect(rgba, width, 0, 0, width, height, background);

  let cursor = 0;
  for (const image of images) {
    const destX = direction === "horizontal" ? cursor : 0;
    const destY = direction === "horizontal" ? 0 : cursor;
    blit(rgba, width, destX, destY, image, 0, 0, image.width, image.height);
    cursor += (direction === "horizontal" ? image.width : image.height) + gap;
  }

  return { width, height, rgba };
}

/**
 * Tracked crop: apply the SAME `box` to every frame in an interval, then lay the
 * crops out as a strip (node §6 "tracked crop (same region over an index range)").
 *
 * Every frame must contain `box`; a frame too small is a structured refusal.
 */
export function composeTrackedCrop(
  images: readonly RgbaImage[],
  box: PixelBox,
  options: StripOptions = {},
): RgbaImage {
  if (images.length === 0) {
    throw new RangeError("composeTrackedCrop requires at least one frame");
  }
  return composeStrip(
    images.map((image, index) => {
      try {
        return cropImage(image, box);
      } catch (error) {
        throw new RangeError(
          `tracked crop frame ${index}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }),
    options,
  );
}

/**
 * Overlay a rectangular outline of `box` on a copy of `image`.
 *
 * `box` must lie within the frame; the original image is never mutated.
 */
export function overlayBbox(
  image: RgbaImage,
  box: PixelBox,
  options: BboxOverlayOptions = {},
): RgbaImage {
  assertImage(image, "bbox source");
  assertBox(box, "bbox");
  assertBoxWithin(box, image.width, image.height);

  const thickness = options.thicknessPixels ?? BBOX_DEFAULTS.thicknessPixels;
  if (!Number.isInteger(thickness) || thickness <= 0) {
    throw new RangeError(`bbox thicknessPixels must be a positive integer, got ${thickness}`);
  }
  if (thickness > box.width || thickness > box.height) {
    throw new RangeError(
      `bbox thickness ${thickness} exceeds the ${box.width}x${box.height} box`,
    );
  }
  const color: RgbaColor = options.color ?? BBOX_DEFAULTS.color;

  const rgba = Uint8Array.from(image.rgba);
  const top = box.y;
  const bottom = box.y + box.height - thickness;
  const left = box.x;
  const right = box.x + box.width - thickness;
  fillRect(rgba, image.width, left, top, box.width, thickness, color);
  fillRect(rgba, image.width, left, bottom, box.width, thickness, color);
  fillRect(rgba, image.width, left, top, thickness, box.height, color);
  fillRect(rgba, image.width, right, top, thickness, box.height, color);

  return { width: image.width, height: image.height, rgba };
}
