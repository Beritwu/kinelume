// FP28-asset-schema-media-cas — model / policy unit tests
// (ACR-FACTORY-FP28-001 §6; node document §10 negatives). The real-SQLite +
// real-filesystem round trip, tamper, migration and restart evidence lives in
// test/fp28/media-cas.integration.test.ts; this file covers the pure kind
// taxonomy, header detection, decode-bomb limits, the Asset descriptor validator,
// the I-3 source path policy and the JSON Schema contract.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ASSET_KINDS,
  DEFAULT_DECODE_BOMB_LIMITS,
  MediaAssetError,
  assertAssetDescriptor,
  assertDecodeBombLimits,
  detectMedia,
  familyFromMime,
  isAssetKind,
  isKindCompatibleWithFamily,
  readImageDimensions,
  resolveMediaSource,
  type MediaAssetErrorCode,
} from "../index.js";

// -- synthetic, header-valid media (they are sniffed, never decoded) ----------

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(8 + 4 + 4 + 4 + 4 + 4 + 12);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(8, 13, false); // IHDR length
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 33); // "IEND"
  return bytes;
}

function gif(width: number, height: number, frames = 1): Uint8Array {
  const bytes = new Uint8Array(13 + frames * 2);
  bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0); // GIF89a
  const dv = new DataView(bytes.buffer);
  dv.setUint16(6, width, true);
  dv.setUint16(8, height, true);
  for (let i = 0; i < frames; i += 1) bytes[13 + i] = 0x2c; // image separator
  return bytes;
}

function jpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(2 + 18 + 12 + 2);
  bytes.set([0xff, 0xd8], 0); // SOI
  // APP0 (JFIF), length 16 -> 2-byte marker + 16 length + 14 payload.
  bytes.set([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00], 2);
  const sof = 2 + 18;
  bytes.set([0xff, 0xc0, 0x00, 0x11, 0x08], sof); // SOF0, length 17
  const dv = new DataView(bytes.buffer);
  dv.setUint16(sof + 5, height, false);
  dv.setUint16(sof + 7, width, false);
  bytes[sof + 9] = 0xff; // comps / trailing
  bytes[sof + 10] = 0xd9; // EOI
  return bytes;
}

function wav(): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  bytes.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  return bytes;
}

function mp4(): Uint8Array {
  const bytes = new Uint8Array(16);
  bytes.set([0x00, 0x00, 0x00, 0x18], 0);
  bytes.set([0x66, 0x74, 0x79, 0x70], 4); // ftyp
  bytes.set([0x69, 0x73, 0x6f, 0x6d], 8); // isom
  return bytes;
}

const ELF = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);

function text(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function codeOf(fn: () => unknown): MediaAssetErrorCode {
  try {
    fn();
  } catch (error) {
    if (error instanceof MediaAssetError) return error.code;
    throw error;
  }
  throw new Error("expected the call to throw MediaAssetError");
}

describe("FP28 extended Asset kind taxonomy", () => {
  it("widens the frozen seven kinds with texture/brand/reference/data", () => {
    expect([...ASSET_KINDS]).toEqual([
      "image",
      "video",
      "audio",
      "font",
      "svg",
      "model",
      "lottie",
      "texture",
      "brand",
      "reference",
      "data",
    ]);
    expect(isAssetKind("texture")).toBe(true);
    expect(isAssetKind("brand")).toBe(true);
    expect(isAssetKind("reference")).toBe(true);
    expect(isAssetKind("data")).toBe(true);
    expect(isAssetKind("archive")).toBe(false);
  });

  it("maps detected media types to families and kinds onto the families they admit", () => {
    expect(familyFromMime("image/png")).toBe("image");
    expect(familyFromMime("image/svg+xml")).toBe("svg");
    expect(familyFromMime("application/x-elf")).toBeNull();
    expect(isKindCompatibleWithFamily("image", "image")).toBe(true);
    expect(isKindCompatibleWithFamily("image", "video")).toBe(false);
    expect(isKindCompatibleWithFamily("texture", "image")).toBe(true);
    expect(isKindCompatibleWithFamily("brand", "svg")).toBe(true);
    expect(isKindCompatibleWithFamily("reference", "video")).toBe(true);
    expect(isKindCompatibleWithFamily("reference", "font")).toBe(false);
    expect(isKindCompatibleWithFamily("data", "data")).toBe(true);
  });

  it("detects the real media type from the header, never the extension (I-10)", () => {
    expect(detectMedia(png(4, 4))).toEqual({ mimeType: "image/png", family: "image" });
    expect(detectMedia(jpeg(4, 4))).toEqual({ mimeType: "image/jpeg", family: "image" });
    expect(detectMedia(gif(4, 4))).toEqual({ mimeType: "image/gif", family: "image" });
    expect(detectMedia(wav())).toEqual({ mimeType: "audio/wav", family: "audio" });
    expect(detectMedia(mp4())).toEqual({ mimeType: "video/mp4", family: "video" });
    expect(detectMedia(text("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))).toEqual({
      mimeType: "image/svg+xml",
      family: "svg",
    });
    expect(detectMedia(text('{"a":1,"b":[2]}'))).toEqual({
      mimeType: "application/json",
      family: "data",
    });
    expect(detectMedia(text("a,b,c\n1,2,3\n"))).toEqual({ mimeType: "text/csv", family: "data" });
    expect(detectMedia(ELF)).toEqual({ mimeType: "application/x-elf", family: null });
    expect(detectMedia(Uint8Array.from([0x00, 0x01, 0x02, 0x03]))).toBeNull();
  });
});

describe("FP28 decode-bomb limits (header-only, never decoding)", () => {
  it("reads declared image dimensions from PNG/GIF/JPEG headers", () => {
    expect(readImageDimensions(png(1920, 1080), "image/png")).toEqual({ width: 1920, height: 1080 });
    expect(readImageDimensions(gif(320, 240), "image/gif")).toEqual({ width: 320, height: 240 });
    expect(readImageDimensions(jpeg(640, 480), "image/jpeg")).toEqual({ width: 640, height: 480 });
  });

  it("refuses an image whose declared dimensions exceed the ceiling", () => {
    const bomb = png(60_000, 60_000);
    expect(codeOf(() => assertDecodeBombLimits(bomb, "image/png"))).toBe("INGEST_DECODE_LIMIT");
    expect(() =>
      assertDecodeBombLimits(png(1920, 1080), "image/png"),
    ).not.toThrow();
    expect(() =>
      assertDecodeBombLimits(png(1920, 1080), "image/png", DEFAULT_DECODE_BOMB_LIMITS),
    ).not.toThrow();
  });

  it("refuses a GIF over the frame ceiling", () => {
    const animated = gif(16, 16, DEFAULT_DECODE_BOMB_LIMITS.maxFrames + 1);
    expect(codeOf(() => assertDecodeBombLimits(animated, "image/gif"))).toBe("INGEST_DECODE_LIMIT");
    expect(() => assertDecodeBombLimits(gif(16, 16, 5), "image/gif")).not.toThrow();
  });
});

describe("FP28 extended Asset descriptor validator", () => {
  const base = {
    id: `sha256:${"a".repeat(64)}`,
    projectId: "p1",
    kind: "image",
    mediaType: "image/png",
    sizeBytes: 100,
    source: { type: "local-file", ref: "logo.png" },
    license: "CC0",
    attribution: "Acme",
    schemaHash: null,
    meta: { width: 4, height: 4 },
    createdAt: "2026-10-15T00:00:00.000Z",
  };

  it("accepts a well-formed descriptor", () => {
    expect(() => assertAssetDescriptor(base)).not.toThrow();
  });

  it("refuses an unknown kind and a non-content-addressed id", () => {
    expect(codeOf(() => assertAssetDescriptor({ ...base, kind: "archive" }))).toBe(
      "INGEST_INVALID_INPUT",
    );
    expect(codeOf(() => assertAssetDescriptor({ ...base, id: "asset-1" }))).toBe(
      "INGEST_INVALID_INPUT",
    );
  });

  it("requires a real sha256 schemaHash for a data asset", () => {
    expect(
      codeOf(() => assertAssetDescriptor({ ...base, kind: "data", schemaHash: null })),
    ).toBe("INGEST_INVALID_INPUT");
    expect(() =>
      assertAssetDescriptor({ ...base, kind: "data", schemaHash: `sha256:${"b".repeat(64)}` }),
    ).not.toThrow();
  });

  it("refuses an unknown inline field (closed shape)", () => {
    expect(codeOf(() => assertAssetDescriptor({ ...base, extra: 1 }))).toBe("INGEST_INVALID_INPUT");
  });
});

let tempDir: string;

/** Creates a directory link (junction on Windows, symlink elsewhere). */
function linkDirectory(target: string, linkPath: string): void {
  symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

const LINK_SUPPORTED: boolean = (() => {
  const base = mkdtempSync(join(tmpdir(), "motion-fp28-link-probe-"));
  try {
    const target = join(base, "target");
    mkdirSync(target);
    linkDirectory(target, join(base, "link"));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
})();

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp28-policy-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP28 I-3 source path policy", () => {
  it("admits a real file under an allowed root and records only its basename", () => {
    const allowed = join(tempDir, "allowed");
    mkdirSync(allowed);
    const file = join(allowed, "photo.png");
    writeFileSync(file, png(4, 4));
    const resolved = resolveMediaSource(file, { allowedSourceRoots: [allowed] });
    expect(resolved.sourceType).toBe("local-file");
    expect(resolved.sourceRef).toBe("photo.png");
  });

  it("refuses a URL, a relative path and a `..` segment (no network fetch, I-3)", () => {
    const allowed = join(tempDir, "allowed");
    mkdirSync(allowed);
    expect(codeOf(() => resolveMediaSource("http://example.com/a.png", { allowedSourceRoots: [allowed] }))).toBe(
      "INGEST_PATH_DENIED",
    );
    expect(codeOf(() => resolveMediaSource("relative.png", { allowedSourceRoots: [allowed] }))).toBe(
      "INGEST_PATH_DENIED",
    );
    // A raw ".." segment (not normalised away by path.join) is refused outright.
    expect(
      codeOf(() =>
        resolveMediaSource(`${allowed}${sep}..${sep}escape.png`, { allowedSourceRoots: [allowed] }),
      ),
    ).toBe("INGEST_PATH_DENIED");
  });

  it("refuses a missing source, a non-file and a path outside every allowed root", () => {
    const allowed = join(tempDir, "allowed");
    const outside = join(tempDir, "outside");
    mkdirSync(allowed);
    mkdirSync(outside);
    const outsideFile = join(outside, "a.png");
    writeFileSync(outsideFile, png(4, 4));
    expect(codeOf(() => resolveMediaSource(join(allowed, "nope.png"), { allowedSourceRoots: [allowed] }))).toBe(
      "INGEST_SOURCE_MISSING",
    );
    expect(codeOf(() => resolveMediaSource(allowed, { allowedSourceRoots: [allowed] }))).toBe(
      "INGEST_PATH_DENIED",
    );
    expect(codeOf(() => resolveMediaSource(outsideFile, { allowedSourceRoots: [allowed] }))).toBe(
      "INGEST_PATH_DENIED",
    );
    expect(codeOf(() => resolveMediaSource(outsideFile, { allowedSourceRoots: [] }))).toBe(
      "INGEST_PATH_DENIED",
    );
  });

  it("refuses a path through a sensitive directory", () => {
    const allowed = join(tempDir, "allowed");
    const sensitive = join(allowed, ".ssh");
    mkdirSync(sensitive, { recursive: true });
    const file = join(sensitive, "id_rsa.png");
    writeFileSync(file, png(4, 4));
    expect(codeOf(() => resolveMediaSource(file, { allowedSourceRoots: [allowed] }))).toBe(
      "INGEST_PATH_DENIED",
    );
  });

  it.skipIf(!LINK_SUPPORTED)("refuses a path that traverses a directory link", () => {
    const allowed = join(tempDir, "allowed");
    const realDir = join(allowed, "real");
    mkdirSync(realDir, { recursive: true });
    writeFileSync(join(realDir, "photo.png"), png(4, 4));
    const link = join(allowed, "link");
    linkDirectory(realDir, link);
    expect(
      codeOf(() => resolveMediaSource(join(link, "photo.png"), { allowedSourceRoots: [allowed] })),
    ).toBe("INGEST_PATH_DENIED");
  });
});

describe("FP28 media-asset.schema.json contract", () => {
  const schema = JSON.parse(
    readFileSync(new URL("../../schema/media-asset.schema.json", import.meta.url), "utf8"),
  ) as {
    additionalProperties: boolean;
    required: string[];
    properties: { kind: { enum: string[] } };
  };

  it("is a closed document whose kind enum is exactly the extended taxonomy", () => {
    expect(schema.additionalProperties).toBe(false);
    expect(new Set(schema.required)).toEqual(new Set(["id", "projectId", "kind"]));
    expect(schema.properties.kind.enum).toEqual([...ASSET_KINDS]);
  });
});
