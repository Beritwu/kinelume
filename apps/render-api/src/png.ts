// M2-01 Headless Render API — PNG signature and IHDR verification.
//
// The renderer reports a content hash, not dimensions, so the worker
// independently proves that every archived frame really is a PNG and has the
// exact dimensions the job asked for. Kept local (and dependency-free) so the
// CLI never loads the renderer's React host modules just to inspect bytes.

/** The 8-byte PNG signature. */
export const PNG_MAGIC: readonly number[] = Object.freeze([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** True when `bytes` starts with the PNG signature. */
export function hasPngMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_MAGIC.length) return false;
  for (let index = 0; index < PNG_MAGIC.length; index += 1) {
    if (bytes[index] !== PNG_MAGIC[index]) return false;
  }
  return true;
}

/** Width/height read from the IHDR chunk. */
export interface PngDimensions {
  readonly width: number;
  readonly height: number;
}

/**
 * Read the IHDR width/height of a PNG.
 *
 * @throws {Error} when the bytes are not a PNG or the first chunk is not IHDR.
 */
export function readPngDimensions(bytes: Uint8Array): PngDimensions {
  if (!hasPngMagic(bytes)) throw new Error("not a PNG file.");
  if (bytes.byteLength < 24) throw new Error("truncated PNG header.");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunkType = String.fromCharCode(
    bytes[12] as number,
    bytes[13] as number,
    bytes[14] as number,
    bytes[15] as number,
  );
  if (chunkType !== "IHDR") throw new Error("the first PNG chunk is not IHDR.");
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) throw new Error("the PNG IHDR reports a zero dimension.");
  return { width, height };
}
