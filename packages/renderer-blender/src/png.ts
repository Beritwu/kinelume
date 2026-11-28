// M3-01 Blender Cycles Renderer — PNG framing helpers.
//
// Blender writes a real PNG stream, so the adapter verifies the magic bytes and
// reads the actual IHDR header back instead of trusting the render request. A
// mismatch means the bridge/render path drifted and the render must fail closed
// rather than emit a mis-sized or non-Alpha artifact.

import { BlenderRendererError } from "./errors.js";

/** PNG magic bytes (`89 50 4E 47 0D 0A 1A 0A`). */
export const PNG_MAGIC = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const);

/** True when `bytes` starts with the 8-byte PNG signature. */
export function hasPngMagic(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_MAGIC.length) return false;
  return PNG_MAGIC.every((value, index) => bytes[index] === value);
}

/** PNG IHDR fields needed to verify a Blender render. */
export interface PngIhdr {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  /**
   * PNG color type: `2` = truecolor RGB, `6` = truecolor + alpha (RGBA).
   * Blender uses `6` whenever `film_transparent`/`RGBA` output is requested.
   */
  readonly colorType: number;
}

/** Backwards-compatible dimensions view. */
export interface PngDimensions {
  readonly width: number;
  readonly height: number;
}

/**
 * Read the IHDR chunk of a PNG stream.
 *
 * The IHDR chunk is mandatory and must be the first chunk: bytes 8–11 are the
 * chunk length, 12–15 the chunk type (`IHDR`), and 16–25 carry the two
 * big-endian uint32 dimensions followed by the bit depth and color type.
 *
 * @throws {BlenderRendererError} code `BLENDER_CAPTURE_FAILED` when the stream is
 *   not a valid PNG or carries no IHDR chunk.
 */
export function readPngIhdr(bytes: Uint8Array): PngIhdr {
  if (!hasPngMagic(bytes)) {
    throw new BlenderRendererError(
      "BLENDER_CAPTURE_FAILED",
      "captured bytes do not start with the PNG signature",
    );
  }
  if (bytes.length < 26) {
    throw new BlenderRendererError(
      "BLENDER_CAPTURE_FAILED",
      "captured PNG is too short to carry IHDR",
    );
  }
  const chunkType = String.fromCharCode(
    bytes[12] as number,
    bytes[13] as number,
    bytes[14] as number,
    bytes[15] as number,
  );
  if (chunkType !== "IHDR") {
    throw new BlenderRendererError(
      "BLENDER_CAPTURE_FAILED",
      `captured PNG's first chunk is ${JSON.stringify(chunkType)}, expected "IHDR"`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
    bitDepth: bytes[24] as number,
    colorType: bytes[25] as number,
  };
}

/** Read only `width`/`height` from the IHDR chunk. */
export function readPngDimensions(bytes: Uint8Array): PngDimensions {
  const header = readPngIhdr(bytes);
  return { width: header.width, height: header.height };
}
