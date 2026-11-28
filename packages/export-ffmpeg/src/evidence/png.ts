// FP13-inspection-evidence-artifacts — in-process PNG decode of kinocut output.
//
// ACR-FACTORY-FP13-001 §6 item 1 permits "an in-process decode of the kinocut
// output": kinocut extracts frames through FFmpeg (I-13, the sole call point) and
// writes PNG pictures; this module turns those pictures into the RGBA frames the
// pure verifier generators consume. It never spawns a decoder and never reads
// the source video — only the picture kinocut already produced.
//
// Supported: 8-bit, non-interlaced, colour types 0 (grey), 2 (RGB), 4 (grey +
// alpha) and 6 (RGBA) with all five PNG filter types. Anything else fails closed
// with a structured {@link ExportError}, never a best-effort guess.
import { inflateSync } from "node:zlib";

import { ExportError } from "../errors.js";

/** A decoded RGBA8 image (row-major, `width * height * 4` bytes). */
export interface DecodedRgba {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const CHANNELS_BY_COLOUR_TYPE: Readonly<Record<number, number>> = {
  0: 1,
  2: 3,
  4: 2,
  6: 4,
};

function decodeError(message: string): ExportError {
  return new ExportError("EVIDENCE_DECODE_FAILED", message);
}

function hasSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilter(
  raw: Buffer,
  width: number,
  height: number,
  channels: number,
): Uint8Array {
  const stride = width * channels;
  const expected = height * (stride + 1);
  if (raw.length < expected) {
    throw decodeError(`PNG pixel stream is truncated: expected ${expected} bytes, got ${raw.length}`);
  }
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const rowStart = y * (stride + 1) + 1;
    const outStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const value = raw[rowStart + x] ?? 0;
      const a = x >= channels ? (out[outStart + x - channels] ?? 0) : 0;
      const b = y > 0 ? (out[prevStart + x] ?? 0) : 0;
      const c = y > 0 && x >= channels ? (out[prevStart + x - channels] ?? 0) : 0;
      let recon: number;
      switch (filter) {
        case 0:
          recon = value;
          break;
        case 1:
          recon = value + a;
          break;
        case 2:
          recon = value + b;
          break;
        case 3:
          recon = value + Math.floor((a + b) / 2);
          break;
        case 4:
          recon = value + paeth(a, b, c);
          break;
        default:
          throw decodeError(`unsupported PNG filter type ${filter} on row ${y}`);
      }
      out[outStart + x] = recon & 0xff;
    }
  }
  return out;
}

function toRgba(pixels: Uint8Array, width: number, height: number, colourType: number): Uint8Array {
  const count = width * height;
  const rgba = new Uint8Array(count * 4);
  if (colourType === 6) {
    rgba.set(pixels.subarray(0, count * 4));
    return rgba;
  }
  for (let i = 0; i < count; i++) {
    if (colourType === 2) {
      rgba[i * 4] = pixels[i * 3] ?? 0;
      rgba[i * 4 + 1] = pixels[i * 3 + 1] ?? 0;
      rgba[i * 4 + 2] = pixels[i * 3 + 2] ?? 0;
      rgba[i * 4 + 3] = 255;
    } else if (colourType === 0) {
      const grey = pixels[i] ?? 0;
      rgba[i * 4] = grey;
      rgba[i * 4 + 1] = grey;
      rgba[i * 4 + 2] = grey;
      rgba[i * 4 + 3] = 255;
    } else {
      const grey = pixels[i * 2] ?? 0;
      rgba[i * 4] = grey;
      rgba[i * 4 + 1] = grey;
      rgba[i * 4 + 2] = grey;
      rgba[i * 4 + 3] = pixels[i * 2 + 1] ?? 0;
    }
  }
  return rgba;
}

/** Decode an 8-bit non-interlaced PNG into RGBA8. Fails closed on any shape it does not fully support. */
export function decodePng(bytes: Uint8Array): DecodedRgba {
  if (!hasSignature(bytes)) {
    throw decodeError("not a PNG file (bad signature)");
  }
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = PNG_SIGNATURE.length;
  let width = 0;
  let height = 0;
  let colourType = -1;
  let channels = 0;
  let sawHeader = false;
  const idat: Buffer[] = [];

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw decodeError(`PNG chunk ${type} overruns the file`);
    }
    const data = buffer.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      if (length < 13) throw decodeError("PNG IHDR chunk is too short");
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8];
      colourType = data[9] ?? -1;
      const compression = data[10];
      const filterMethod = data[11];
      const interlace = data[12];
      if (bitDepth !== 8) throw decodeError(`unsupported PNG bit depth ${String(bitDepth)}`);
      if (compression !== 0 || filterMethod !== 0) {
        throw decodeError("unsupported PNG compression/filter method");
      }
      if (interlace !== 0) throw decodeError("interlaced PNG is not supported");
      channels = CHANNELS_BY_COLOUR_TYPE[colourType] ?? 0;
      if (channels === 0) throw decodeError(`unsupported PNG colour type ${colourType}`);
      if (width <= 0 || height <= 0) throw decodeError("PNG dimensions must be positive");
      sawHeader = true;
    } else if (type === "IDAT") {
      idat.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!sawHeader) throw decodeError("PNG has no IHDR chunk");
  if (idat.length === 0) throw decodeError("PNG has no IDAT data");

  let inflated: Buffer;
  try {
    inflated = inflateSync(Buffer.concat(idat));
  } catch (error) {
    throw new ExportError(
      "EVIDENCE_DECODE_FAILED",
      "PNG IDAT stream could not be inflated",
      error === undefined ? {} : { cause: error },
    );
  }

  const pixels = unfilter(inflated, width, height, channels);
  return { width, height, rgba: toRgba(pixels, width, height, colourType) };
}
