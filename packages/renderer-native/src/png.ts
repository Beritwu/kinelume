// M1-01 Native Chrome CDP Renderer — PNG framing helpers.
//
// A CDP PNG capture is a real PNG stream, so the adapter verifies the magic
// bytes and reads the actual IHDR dimensions back instead of trusting the
// viewport request. A mismatch means the emulation/screenshot path drifted and
// the render must fail closed rather than emit a mis-sized artifact.

import { NativeRendererError } from "./errors.js";

/** PNG magic bytes (`89 50 4E 47 0D 0A 1A 0A`). */
export const PNG_MAGIC = Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const);

/** True when `bytes` starts with the 8-byte PNG signature. */
export function hasPngMagic(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_MAGIC.length) return false;
  return PNG_MAGIC.every((value, index) => bytes[index] === value);
}

/** Dimensions read from a PNG IHDR chunk. */
export interface PngDimensions {
  readonly width: number;
  readonly height: number;
}

/**
 * Read `width`/`height` from the IHDR chunk of a PNG stream.
 *
 * The IHDR chunk is mandatory and must be the first chunk: bytes 8–11 are the
 * chunk length, 12–15 the chunk type (`IHDR`), and 16–23 the two big-endian
 * uint32 dimensions.
 *
 * @throws {NativeRendererError} code `NATIVE_CAPTURE_FAILED` when the stream is
 *   not a valid PNG or carries no IHDR chunk.
 */
export function readPngDimensions(bytes: Uint8Array): PngDimensions {
  if (!hasPngMagic(bytes)) {
    throw new NativeRendererError(
      "NATIVE_CAPTURE_FAILED",
      "captured bytes do not start with the PNG signature",
    );
  }
  if (bytes.length < 24) {
    throw new NativeRendererError(
      "NATIVE_CAPTURE_FAILED",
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
    throw new NativeRendererError(
      "NATIVE_CAPTURE_FAILED",
      `captured PNG's first chunk is ${JSON.stringify(chunkType)}, expected "IHDR"`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return { width, height };
}
