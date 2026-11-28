// FP26-sequence-assembly-transitions — minimal, dependency-free PNG codec.
//
// The frame-pure cross-shot transition composites the last `overlapFrames` of the
// outgoing Shot with the first `overlapFrames` of the incoming Shot and the
// assembled single delivery must carry those composited frames. The Remotion host
// emits an 8-bit non-interlaced PNG frame sequence (Chrome's encoder), so this
// module decodes that PNG to RGBA and re-encodes composited RGBA back to PNG for
// the one (and only) kinocut export call. It shells out to nothing and adds no
// second FFmpeg call point (I-13).
//
// It mirrors the decoders already used inside the renderer/evidence packages but
// lives in Core because the sequence seam is renderer-neutral (ARCHITECTURE.md §9).
import { deflateSync, inflateSync } from "node:zlib";

/** A decoded 8-bit RGBA image (row-major, `width * height * 4` bytes). */
export interface RgbaImage {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const CHANNELS_BY_COLOUR_TYPE: Readonly<Record<number, number>> = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** Structured refusal for an image the codec cannot handle. */
export class SequenceImageError extends Error {
  public readonly code: string;
  public constructor(code: string, message: string) {
    super(message);
    this.name = "SequenceImageError";
    this.code = code;
  }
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

/** Decode an 8-bit, non-interlaced PNG (colour type 0/2/4/6) into RGBA. */
export function decodePng(bytes: Uint8Array): RgbaImage {
  if (bytes.length < SIGNATURE.length) {
    throw new SequenceImageError("SEQUENCE_IMAGE_INVALID", "not a PNG file (too short).");
  }
  for (let i = 0; i < SIGNATURE.length; i += 1) {
    if (bytes[i] !== SIGNATURE[i]) {
      throw new SequenceImageError("SEQUENCE_IMAGE_INVALID", "not a PNG file (bad signature).");
    }
  }
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = SIGNATURE.length;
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
      throw new SequenceImageError("SEQUENCE_IMAGE_INVALID", `PNG chunk ${type} overruns the file.`);
    }
    const data = buffer.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8] as number;
      colourType = data[9] as number;
      const interlace = data[12] as number;
      if (bitDepth !== 8) {
        throw new SequenceImageError("SEQUENCE_IMAGE_UNSUPPORTED", `unsupported PNG bit depth ${bitDepth}.`);
      }
      if (interlace !== 0) {
        throw new SequenceImageError("SEQUENCE_IMAGE_UNSUPPORTED", "interlaced PNG is not supported.");
      }
      channels = CHANNELS_BY_COLOUR_TYPE[colourType] ?? 0;
      if (channels === 0) {
        throw new SequenceImageError("SEQUENCE_IMAGE_UNSUPPORTED", `unsupported PNG colour type ${colourType}.`);
      }
      sawHeader = true;
    } else if (type === "IDAT") {
      idat.push(Buffer.from(data));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }
  if (!sawHeader) throw new SequenceImageError("SEQUENCE_IMAGE_INVALID", "PNG has no IHDR chunk.");
  if (idat.length === 0) throw new SequenceImageError("SEQUENCE_IMAGE_INVALID", "PNG has no IDAT data.");

  const raw = new Uint8Array(inflateSync(Buffer.concat(idat)));
  const stride = width * channels;
  const rgba = new Uint8Array(width * height * 4);
  const previous = new Uint8Array(stride);
  const current = new Uint8Array(stride);
  let pointer = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[pointer] as number;
    pointer += 1;
    current.set(raw.subarray(pointer, pointer + stride));
    pointer += stride;
    for (let index = 0; index < current.length; index += 1) {
      const left = index >= channels ? (current[index - channels] as number) : 0;
      const up = previous[index] as number;
      const upLeft = index >= channels ? (previous[index - channels] as number) : 0;
      const value = current[index] as number;
      let restored = value;
      if (filter === 1) restored = value + left;
      else if (filter === 2) restored = value + up;
      else if (filter === 3) restored = value + ((left + up) >> 1);
      else if (filter === 4) restored = value + paeth(left, up, upLeft);
      else if (filter !== 0) {
        throw new SequenceImageError("SEQUENCE_IMAGE_UNSUPPORTED", `unsupported PNG filter ${filter}.`);
      }
      current[index] = restored & 0xff;
    }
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
        const grey = current[source] as number;
        rgba[target] = grey;
        rgba[target + 1] = grey;
        rgba[target + 2] = grey;
        rgba[target + 3] = current[source + 1] as number;
      } else {
        const grey = current[source] as number;
        rgba[target] = grey;
        rgba[target + 1] = grey;
        rgba[target + 2] = grey;
        rgba[target + 3] = 255;
      }
    }
    previous.set(current);
  }
  return { width, height, rgba };
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = ((crc >>> 8) ^ (CRC_TABLE[(crc ^ (bytes[i] as number)) & 0xff] as number)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** Encode an 8-bit RGBA image to a non-interlaced PNG (colour type 6, filter 0). */
export function encodePng(image: RgbaImage): Uint8Array {
  if (image.rgba.length !== image.width * image.height * 4) {
    throw new SequenceImageError(
      "SEQUENCE_IMAGE_INVALID",
      `RGBA buffer length ${image.rgba.length} does not match ${image.width}x${image.height}.`,
    );
  }
  const stride = image.width * 4;
  const raw = Buffer.alloc(image.height * (stride + 1));
  for (let y = 0; y < image.height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter type 0 (None)
    Buffer.from(image.rgba.buffer, image.rgba.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1,
    );
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(image.width, 0);
  ihdr.writeUInt32BE(image.height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // no interlace
  return new Uint8Array(
    Buffer.concat([
      Buffer.from(SIGNATURE),
      chunk("IHDR", ihdr),
      chunk("IDAT", deflateSync(raw)),
      chunk("IEND", new Uint8Array(0)),
    ]),
  );
}
