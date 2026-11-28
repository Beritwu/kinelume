// M1-02 — minimal dependency-free PNG decoder for pixel assertions.
//
// Decodes the 8-bit, non-interlaced PNG Chrome emits to RGBA so an integration
// test can prove a frame is non-blank and visually distinct. This is test
// support only; it is not part of any render path.
import { inflateSync } from "node:zlib";

/** A decoded 8-bit RGBA image. */
export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilter(filter: number, current: Uint8Array, previous: Uint8Array, bpp: number): void {
  for (let index = 0; index < current.length; index += 1) {
    const left = index >= bpp ? (current[index - bpp] as number) : 0;
    const up = previous[index] as number;
    const upLeft = index >= bpp ? (previous[index - bpp] as number) : 0;
    const value = current[index] as number;
    let restored = value;
    if (filter === 1) restored = value + left;
    else if (filter === 2) restored = value + up;
    else if (filter === 3) restored = value + ((left + up) >> 1);
    else if (filter === 4) restored = value + paeth(left, up, upLeft);
    current[index] = restored & 0xff;
  }
}

/** Decode an 8-bit, non-interlaced PNG (colour type 0/2/4/6) to RGBA. */
export function decodePngRgba(bytes: Uint8Array): DecodedPng {
  for (let index = 0; index < SIGNATURE.length; index += 1) {
    if (bytes[index] !== SIGNATURE[index]) throw new Error("not a PNG file.");
  }
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  let offset = 8;
  while (offset < bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset);
    const length = view.getUint32(0);
    const type = String.fromCharCode(
      bytes[offset + 4] as number,
      bytes[offset + 5] as number,
      bytes[offset + 6] as number,
      bytes[offset + 7] as number,
    );
    const dataStart = offset + 8;
    if (type === "IHDR") {
      width = view.getUint32(8);
      height = view.getUint32(12);
      const bitDepth = bytes[dataStart + 8] as number;
      const colorType = bytes[dataStart + 9] as number;
      const interlace = bytes[dataStart + 12] as number;
      if (bitDepth !== 8 || interlace !== 0) {
        throw new Error(`unsupported PNG (bitDepth=${bitDepth}, interlace=${interlace}).`);
      }
      channels =
        colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 0 ? 1 : colorType === 4 ? 2 : 0;
      if (channels === 0) throw new Error(`unsupported PNG colour type ${colorType}.`);
    } else if (type === "IDAT") {
      idat.push(bytes.subarray(dataStart, dataStart + length));
    } else if (type === "IEND") {
      break;
    }
    offset = dataStart + length + 4;
  }

  const total = idat.reduce((sum, chunk) => sum + chunk.length, 0);
  const compressed = new Uint8Array(total);
  {
    let at = 0;
    for (const chunk of idat) {
      compressed.set(chunk, at);
      at += chunk.length;
    }
  }
  const raw = new Uint8Array(inflateSync(compressed));
  const stride = width * channels;
  const previous = new Uint8Array(stride);
  const current = new Uint8Array(stride);
  const rgba = new Uint8Array(width * height * 4);
  let pointer = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pointer] as number;
    pointer += 1;
    current.set(raw.subarray(pointer, pointer + stride));
    pointer += stride;
    unfilter(filter, current, previous, channels);
    for (let x = 0; x < width; x += 1) {
      const source = x * channels;
      const target = (y * width + x) * 4;
      if (channels === 4) {
        rgba[target] = current[source] as number;
        rgba[target + 1] = current[source + 1] as number;
        rgba[target + 2] = current[source + 2] as number;
        rgba[target + 3] = current[source + 3] as number;
      } else if (channels === 3) {
        rgba[target] = current[source] as number;
        rgba[target + 1] = current[source + 1] as number;
        rgba[target + 2] = current[source + 2] as number;
        rgba[target + 3] = 255;
      } else if (channels === 2) {
        const gray = current[source] as number;
        rgba[target] = gray;
        rgba[target + 1] = gray;
        rgba[target + 2] = gray;
        rgba[target + 3] = current[source + 1] as number;
      } else {
        const gray = current[source] as number;
        rgba[target] = gray;
        rgba[target + 1] = gray;
        rgba[target + 2] = gray;
        rgba[target + 3] = 255;
      }
    }
    previous.set(current);
  }
  return { width, height, rgba };
}
