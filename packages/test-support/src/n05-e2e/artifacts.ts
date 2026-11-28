// N05-07 Rendering & Export Test Harness — deterministic artifact builders.
//
// Source of truth:
//   - docs/construction/N05-rendering-export/N05-07-rendering-export-test-harness.md
//     §6.4 (rendered-artifact + frame-evidence collection) and §10 (product
//     integrity test).
//   - docs/construction/PROOF_PROTOCOL.md §3 (renderer-class evidence: rendered
//     artifact + frame evidence) and §5 (large binaries never enter git; only
//     content-addressed hashes are referenced).
//
// Everything here is a PURE, deterministic byte builder. Real frame bytes are
// produced by the harness's injected render seams and written to the OS temp
// directory (outside git); this module only encodes the bytes and computes the
// canonical `sha256:` content address so evidence can be hash-referenced.
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

/** Canonical N02-04 / N05-01 content address of raw bytes. */
export function sha256OfBuffer(bytes: Uint8Array): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

// --- minimal pure-Node PNG encoder (no native deps, no FFmpeg) --------------

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i] as number;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/**
 * A deterministic solid-color RGB PNG.
 *
 * `frame` varies one channel so distinct frames never collapse to one hash, and
 * two runs of the same frame produce byte-identical PNGs. The output is a real
 * decodable PNG (signature + IHDR dimensions), so it is usable as
 * rendered-artifact / frame-evidence without a second, real encoder.
 */
export function deterministicPngBytes(
  width: number,
  height: number,
  frame: number,
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB

  const base = [16 + ((frame * 37) % 200), 32, 64];
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 3;
      raw[p] = (base[0] as number) & 0xff;
      raw[p + 1] = (base[1] as number) & 0xff;
      raw[p + 2] = (base[2] as number) & 0xff;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * A deterministic stand-in for the kinocut-produced delivery container.
 *
 * The default (ungated) harness drives the REAL `exportViaKinocut` client with
 * an in-memory transport (N05-04's documented test seam). The external kinocut
 * process is the only substituted part, so it returns these bytes as its
 * "output"; the client re-reads them from disk and computes the real content
 * hash. Real FFmpeg encoding is exercised only by the gated `KINOCUT_E2E=1`
 * suite (see `real-kinocut.test.ts`).
 */
export function fakeDeliveryContainerBytes(label: string): Buffer {
  return Buffer.concat([
    // ftyp box magic so the payload is recognisably an MP4 container marker.
    Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]),
    Buffer.from("isomiso2mp41", "ascii"),
    Buffer.from(`\n# n05-07 in-memory kinocut delivery: ${label}\n`, "utf8"),
  ]);
}

/**
 * A deterministic first-frame evidence payload (kinocut returns a base64 JPEG
 * thumbnail; the exact codec is irrelevant to the receipt, which hashes the
 * decoded bytes).
 */
export function fakeFrameEvidenceBytes(label: string): Buffer {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]), // JPEG SOI + APP0 marker
    Buffer.from(`n05-07-frame-evidence:${label}`, "utf8"),
    Buffer.from([0xff, 0xd9]),
  ]);
}
