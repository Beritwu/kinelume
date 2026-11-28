// FP28-asset-schema-media-cas — decode-bomb limits, measured from headers
// (ACR-FACTORY-FP28-001 §6.3; node document §6 item 3).
//
// A "decompression bomb" is a tiny file whose declared dimensions (and so its
// decoded size) are enormous. The check runs on the FILE HEADER ONLY — it parses
// PNG / GIF / JPEG / WebP dimension fields and counts GIF frame separators in the
// already-buffered bytes. It never decodes, renders or executes the content: the
// ACR keeps execution isolation in FP30, and this repository must not add a
// second FFmpeg/ffprobe call site (I-13). Video/audio frame counts are therefore
// NOT measured here (that would require decoding untrusted media, the FP30
// boundary the ACR leaves open); the streaming byte ceiling in the ingest path
// bounds everything this module does not.
import { MediaAssetError } from "./errors.js";
import { familyFromMime } from "./kinds.js";

/** Decode-bomb limits applied to an image header. */
export interface DecodeBombLimits {
  /** Maximum width or height in pixels. */
  readonly maxDimension: number;
  /** Maximum width × height in pixels. */
  readonly maxPixels: number;
  /** Maximum animation frames (GIF image separators). */
  readonly maxFrames: number;
}

/** Conservative defaults (16384 px per side, 100 MP, 10000 frames). */
export const DEFAULT_DECODE_BOMB_LIMITS: DecodeBombLimits = Object.freeze({
  maxDimension: 16_384,
  maxPixels: 100_000_000,
  maxFrames: 10_000,
});

/** Pixel dimensions read from an image header. */
export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

function readPng(dv: DataView): ImageDimensions | null {
  if (dv.byteLength < 24) return null;
  return { width: dv.getUint32(16, false), height: dv.getUint32(20, false) };
}

function readGif(dv: DataView): ImageDimensions | null {
  if (dv.byteLength < 10) return null;
  return { width: dv.getUint16(6, true), height: dv.getUint16(8, true) };
}

function readJpeg(dv: DataView): ImageDimensions | null {
  let offset = 2;
  while (offset + 4 <= dv.byteLength) {
    if (dv.getUint8(offset) !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = dv.getUint8(offset + 1);
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    // Standalone markers (SOI, TEM, RSTn) carry no length payload.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = dv.getUint16(offset + 2, false);
    if (length < 2) return null;
    // SOF0..SOF15 except DHT (0xc4), JPG (0xc8) and DAC (0xcc) hold the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (offset + 9 > dv.byteLength) return null;
      return { height: dv.getUint16(offset + 5, false), width: dv.getUint16(offset + 7, false) };
    }
    offset += 2 + length;
  }
  return null;
}

function readWebp(dv: DataView): ImageDimensions | null {
  if (dv.byteLength < 16) return null;
  const fourcc = String.fromCharCode(
    dv.getUint8(12),
    dv.getUint8(13),
    dv.getUint8(14),
    dv.getUint8(15),
  );
  if (fourcc === "VP8X") {
    if (dv.byteLength < 30) return null;
    const width = 1 + (dv.getUint8(24) | (dv.getUint8(25) << 8) | (dv.getUint8(26) << 16));
    const height = 1 + (dv.getUint8(27) | (dv.getUint8(28) << 8) | (dv.getUint8(29) << 16));
    return { width, height };
  }
  if (fourcc === "VP8L") {
    if (dv.byteLength < 25) return null;
    const b1 = dv.getUint8(21);
    const b2 = dv.getUint8(22);
    const b3 = dv.getUint8(23);
    const b4 = dv.getUint8(24);
    const width = 1 + (((b1 | (b2 << 8)) & 0x3fff) as number);
    const height = 1 + ((((b2 >> 6) | (b3 << 2) | (b4 << 10)) & 0x3fff) as number);
    return { width, height };
  }
  if (fourcc === "VP8 ") {
    if (dv.byteLength < 30) return null;
    const width = dv.getUint16(26, true) & 0x3fff;
    const height = dv.getUint16(28, true) & 0x3fff;
    return { width, height };
  }
  return null;
}

/**
 * Reads the declared pixel dimensions from an image header, or `null` when the
 * format is unknown / the header is too short. Never decodes the image.
 */
export function readImageDimensions(
  bytes: Uint8Array,
  mimeType: string,
): ImageDimensions | null {
  if (bytes.byteLength === 0) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    switch (mimeType) {
      case "image/png":
        return readPng(dv);
      case "image/gif":
        return readGif(dv);
      case "image/jpeg":
        return readJpeg(dv);
      case "image/webp":
        return readWebp(dv);
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** Counts GIF image separators (0x2C), a lower bound on the animation frame count. */
function countGifFrames(bytes: Uint8Array): number {
  let frames = 0;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] === 0x2c) frames += 1;
  }
  return frames;
}

/**
 * Enforces the decode-bomb limits over the buffered bytes and the detected MIME.
 * Images are checked by their declared dimensions; a GIF whose frame count
 * exceeds the ceiling is refused. Throws `INGEST_DECODE_LIMIT`.
 */
export function assertDecodeBombLimits(
  bytes: Uint8Array,
  mimeType: string,
  limits: DecodeBombLimits = DEFAULT_DECODE_BOMB_LIMITS,
): void {
  if (familyFromMime(mimeType) !== "image") return;

  const dimensions = readImageDimensions(bytes, mimeType);
  if (dimensions !== null) {
    const { width, height } = dimensions;
    if (
      width > limits.maxDimension ||
      height > limits.maxDimension ||
      width * height > limits.maxPixels
    ) {
      throw new MediaAssetError(
        "INGEST_DECODE_LIMIT",
        `image header declares ${width}x${height} (${width * height} px), over the ceiling ` +
          `(max ${limits.maxDimension} px/side, ${limits.maxPixels} px total, I-10).`,
      );
    }
  }

  if (mimeType === "image/gif") {
    const frames = countGifFrames(bytes);
    if (frames > limits.maxFrames) {
      throw new MediaAssetError(
        "INGEST_DECODE_LIMIT",
        `GIF declares ${frames} frames, over the ceiling ${limits.maxFrames} (I-10).`,
      );
    }
  }
}
