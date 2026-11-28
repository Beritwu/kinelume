// N06-05-contact-sheet-generator — pure SHA-256 (CAS-lite handle production).
//
// The generated sheet image must be content-addressed with the exact N02 AI-11
// CAS-lite handle (`sha256:<64 lowercase hex>`) reused by N06-01 `evidence-ref`,
// with no new addressing scheme (node §6/§9/§12). The verifier package is a
// zero-dependency, zero-node-builtin pure TS package (the N06-02/N06-03
// measurement-seam discipline), so SHA-256 is implemented here in pure TS rather
// than importing `node:crypto`. Output is identical to the canonical SHA-256;
// known-answer tests pin this.
//
// Pure and deterministic: no I/O, no globals, no clock.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const H0 = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function toHex32(value: number): string {
  return value.toString(16).padStart(8, "0");
}

/** SHA-256 digest of `bytes` as 64 lowercase hex characters (no prefix). */
export function sha256Hex(bytes: Uint8Array): string {
  const bitLength = bytes.length * 8;
  const paddedLength = (((bytes.length + 8) >> 6) + 1) << 6;
  const message = new Uint8Array(paddedLength);
  message.set(bytes, 0);
  message[bytes.length] = 0x80;

  const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength % 0x100000000;
  view.setUint32(paddedLength - 8, high, false);
  view.setUint32(paddedLength - 4, low, false);

  let a = H0[0] ?? 0;
  let b = H0[1] ?? 0;
  let c = H0[2] ?? 0;
  let d = H0[3] ?? 0;
  let e = H0[4] ?? 0;
  let f = H0[5] ?? 0;
  let g = H0[6] ?? 0;
  let h = H0[7] ?? 0;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let t = 0; t < 16; t++) {
      w[t] = view.getUint32(offset + t * 4, false);
    }
    for (let t = 16; t < 64; t++) {
      const w15 = w[t - 15] ?? 0;
      const w2 = w[t - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[t] = ((w[t - 16] ?? 0) + s0 + (w[t - 7] ?? 0) + s1) >>> 0;
    }

    let aa = a;
    let bb = b;
    let cc = c;
    let dd = d;
    let ee = e;
    let ff = f;
    let gg = g;
    let hh = h;

    for (let t = 0; t < 64; t++) {
      const s1 = rotr(ee, 6) ^ rotr(ee, 11) ^ rotr(ee, 25);
      const ch = (ee & ff) ^ (~ee & gg);
      const temp1 = (hh + s1 + ch + (K[t] ?? 0) + (w[t] ?? 0)) >>> 0;
      const s0 = rotr(aa, 2) ^ rotr(aa, 13) ^ rotr(aa, 22);
      const maj = (aa & bb) ^ (aa & cc) ^ (bb & cc);
      const temp2 = (s0 + maj) >>> 0;

      hh = gg;
      gg = ff;
      ff = ee;
      ee = (dd + temp1) >>> 0;
      dd = cc;
      cc = bb;
      bb = aa;
      aa = (temp1 + temp2) >>> 0;
    }

    a = (a + aa) >>> 0;
    b = (b + bb) >>> 0;
    c = (c + cc) >>> 0;
    d = (d + dd) >>> 0;
    e = (e + ee) >>> 0;
    f = (f + ff) >>> 0;
    g = (g + gg) >>> 0;
    h = (h + hh) >>> 0;
  }

  return (
    toHex32(a) +
    toHex32(b) +
    toHex32(c) +
    toHex32(d) +
    toHex32(e) +
    toHex32(f) +
    toHex32(g) +
    toHex32(h)
  );
}

/** N02 AI-11 CAS-lite handle over `bytes`: `sha256:<64 lowercase hex>`. */
export function sha256Ref(bytes: Uint8Array): string {
  return `sha256:${sha256Hex(bytes)}`;
}

/**
 * UTF-8 encode `text` without any dependency.
 *
 * `TextEncoder` is a host (DOM/Node) global, not part of the ES2022 lib the
 * package compiles against, so encoding is implemented inline (surrogate pairs
 * are combined into a single code point).
 */
export function utf8Bytes(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}
