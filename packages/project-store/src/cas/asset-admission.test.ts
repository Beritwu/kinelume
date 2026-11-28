// N09-09 §10 closure regression — I-10 asset admission (header/MIME, not extension).
import { describe, expect, it } from "vitest";

import {
  AssetAdmissionError,
  MAX_ASSET_BYTES,
  assertAssetAdmissible,
  isWellFormedContentHash,
  sniffMediaType,
} from "./asset-admission.js";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MZ_EXECUTABLE = [0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00];
const ELF_EXECUTABLE = [0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00];

function header(...bytes: number[]): Uint8Array {
  return Uint8Array.from(bytes);
}

describe("N09-09 I-10 asset admission (header/MIME, not extension)", () => {
  it("admits a real PNG whose declaration matches its header", () => {
    const result = assertAssetAdmissible({
      declaredMimeType: "image/png",
      sizeBytes: 2048,
      header: header(...PNG_SIGNATURE),
    });
    expect(result).toEqual({ mimeType: "image/png", sizeBytes: 2048 });
  });

  it("rejects an extension-spoofed executable declared as .png (header mismatch)", () => {
    for (const bytes of [MZ_EXECUTABLE, ELF_EXECUTABLE]) {
      expect(() =>
        assertAssetAdmissible({
          declaredMimeType: "image/png",
          sizeBytes: 1024,
          header: header(...bytes),
        }),
      ).toThrowError(
        expect.objectContaining({ code: "asset-mime-mismatch", name: "AssetAdmissionError" }),
      );
    }
  });

  it("rejects a header that matches no admitted signature", () => {
    expect(() =>
      assertAssetAdmissible({
        declaredMimeType: "image/png",
        sizeBytes: 16,
        header: header(0x00, 0x01, 0x02, 0x03),
      }),
    ).toThrowError(expect.objectContaining({ code: "asset-header-unknown" }));
  });

  it("rejects an asset above the byte ceiling even with a valid header", () => {
    expect(() =>
      assertAssetAdmissible({
        declaredMimeType: "image/png",
        sizeBytes: MAX_ASSET_BYTES + 1,
        header: header(...PNG_SIGNATURE),
      }),
    ).toThrowError(expect.objectContaining({ code: "asset-size-exceeded" }));
  });

  it("rejects a non-integer or negative declared size", () => {
    for (const sizeBytes of [-1, 1.5, Number.NaN]) {
      expect(() =>
        assertAssetAdmissible({
          declaredMimeType: "image/png",
          sizeBytes,
          header: header(...PNG_SIGNATURE),
        }),
      ).toThrowError(expect.objectContaining({ code: "asset-size-exceeded" }));
    }
  });

  it("treats a .blend payload as untrusted: admitted only under its own type", () => {
    const blend = header(0x42, 0x4c, 0x45, 0x4e, 0x44, 0x45, 0x52);
    expect(
      assertAssetAdmissible({
        declaredMimeType: "application/x-blender",
        sizeBytes: 4096,
        header: blend,
      }),
    ).toEqual({ mimeType: "application/x-blender", sizeBytes: 4096 });
    expect(() =>
      assertAssetAdmissible({ declaredMimeType: "image/png", sizeBytes: 4096, header: blend }),
    ).toThrowError(expect.objectContaining({ code: "asset-mime-mismatch" }));
  });

  it("recognises SVG and Lottie by their leading text", () => {
    const svg = new TextEncoder().encode("  <svg xmlns='http://www.w3.org/2000/svg'></svg>");
    const lottie = new TextEncoder().encode('{"v":"5.7.1","fr":30,"ip":0,"op":60,"layers":[]}');
    expect(sniffMediaType(svg)).toBe("image/svg+xml");
    expect(sniffMediaType(lottie)).toBe("application/vnd.lottie+json");
    expect(
      assertAssetAdmissible({
        declaredMimeType: "image/svg+xml",
        sizeBytes: svg.length,
        header: svg,
      }).mimeType,
    ).toBe("image/svg+xml");
  });

  it("normalizes common MIME aliases before comparing", () => {
    const jpeg = header(0xff, 0xd8, 0xff, 0xe0);
    expect(
      assertAssetAdmissible({ declaredMimeType: "image/jpg", sizeBytes: 10, header: jpeg })
        .mimeType,
    ).toBe("image/jpeg");
  });

  it("does not treat a content hash as a security endorsement", () => {
    // A syntactically valid CAS hash exists, yet the spoofed header is still
    // rejected: the admission policy takes no hash parameter (I-10).
    expect(isWellFormedContentHash(`sha256:${"a".repeat(64)}`)).toBe(true);
    expect(() =>
      assertAssetAdmissible({
        declaredMimeType: "image/png",
        sizeBytes: 1024,
        header: header(...MZ_EXECUTABLE),
      }),
    ).toThrowError(AssetAdmissionError);
  });
});
