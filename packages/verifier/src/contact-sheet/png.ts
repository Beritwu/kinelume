// N06-05-contact-sheet-generator — dependency-free PNG encoder.
//
// The contact sheet output must be a real image file (node §6). The verifier
// package is a zero-dependency pure TS package, so this module encodes a valid
// PNG using only pure TS primitives. Deflate is emitted with STORED
// (uncompressed) blocks plus the required zlib header and Adler-32 checksum:
// fully deterministic, no zlib dependency, and trivially decodable by any PNG
// reader. CRC-32 and Adler-32 are implemented inline.
//
// Colour type 6 (RGBA8), filter 0 per scanline, no palette, no interlace.
//
// Pure: no I/O, no globals, no clock.

const PNG_SIGNATURE: readonly number[] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + (bytes[i] ?? 0)) % 65521;
    b = (b + a) % 65521;
  }
  return (((b << 16) | a) >>> 0) >>> 0;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function asciiBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function uint32be(value: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = (value >>> 24) & 0xff;
  out[1] = (value >>> 16) & 0xff;
  out[2] = (value >>> 8) & 0xff;
  out[3] = value & 0xff;
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = asciiBytes(type);
  const body = concatBytes([typeBytes, data]);
  return concatBytes([uint32be(data.length), body, uint32be(crc32(body))]);
}

/** zlib stream wrapping `raw` as STORED deflate blocks + Adler-32. */
function zlibStored(raw: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  const maxBlock = 0xffff;
  if (raw.length === 0) {
    parts.push(new Uint8Array([0x01, 0x00, 0x00, 0xff, 0xff]));
  } else {
    let offset = 0;
    while (offset < raw.length) {
      const length = Math.min(maxBlock, raw.length - offset);
      const isFinal = offset + length >= raw.length;
      const nlength = ~length & 0xffff;
      parts.push(
        new Uint8Array([
          isFinal ? 0x01 : 0x00,
          length & 0xff,
          (length >>> 8) & 0xff,
          nlength & 0xff,
          (nlength >>> 8) & 0xff,
        ]),
      );
      parts.push(raw.subarray(offset, offset + length));
      offset += length;
    }
  }
  parts.push(uint32be(adler32(raw)));
  return concatBytes(parts);
}

/**
 * Encode row-major RGBA8 pixels as a PNG.
 *
 * @param width  image width in pixels (> 0)
 * @param height image height in pixels (> 0)
 * @param rgba   `width * height * 4` bytes, row-major, 8 bits per channel
 */
export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`PNG dimensions must be positive integers, got ${width}x${height}`);
  }
  if (rgba.length !== width * height * 4) {
    throw new RangeError(
      `PNG pixel buffer must be width*height*4 = ${width * height * 4} bytes, got ${rgba.length}`,
    );
  }

  const stride = width * 4;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type: none
    raw.set(rgba.subarray(y * stride, y * stride + stride), rowStart + 1);
  }

  const ihdr = new Uint8Array(13);
  ihdr.set(uint32be(width), 0);
  ihdr.set(uint32be(height), 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: truecolour with alpha
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter method: adaptive
  ihdr[12] = 0; // interlace: none

  return concatBytes([
    new Uint8Array(PNG_SIGNATURE),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlibStored(raw)),
    chunk("IEND", new Uint8Array(0)),
  ]);
}
