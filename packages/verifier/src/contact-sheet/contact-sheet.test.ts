// N06-05-contact-sheet-generator — tests (node §10/§11).
//
// Covers: suspect-first planning that consumes N06-03 `frameRefs` (never samples
// the artifact instead of the evidence), the I-6 escaping of dynamic metadata,
// the empty-suspects boundary (uniform filler, no crash), and the N06-01
// `evidence-ref` / N02 CAS-lite format of the produced refs. SHA-256 and the PNG
// encoder are pinned with known-answer / round-trip checks since the package is a
// zero-dependency pure TS package.

import { describe, expect, it } from "vitest";

import { CAS_REF_PATTERN, validateCheckRegistryEntry } from "../registry/index.js";
import {
  evaluateMotionMeasurement,
  type MotionMeasurementFacts,
} from "../measurement/motion/index.js";
import {
  collectSuspectFrameRefs,
  CONTACT_SHEET_DEFAULTS,
  type ContactSheetFrame,
  type ContactSheetFrameSource,
  encodeRgbaPng,
  generateContactSheet,
  type MeasurementResultLike,
  serializeContactSheetSidecar,
  sha256Hex,
  type SuspectFrameRef,
  utf8Bytes,
} from "./index.js";

const HASH = `sha256:${"a".repeat(64)}`;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function makeFrame(frameNumber: number, width = 8, height = 6): ContactSheetFrame {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = (frameNumber * 7 + i) & 0xff;
    rgba[i * 4 + 1] = (frameNumber * 3 + i * 2) & 0xff;
    rgba[i * 4 + 2] = (frameNumber + i * 5) & 0xff;
    rgba[i * 4 + 3] = 255;
  }
  return { frameNumber, width, height, rgba };
}

function makeSource(frameCount: number, frames: readonly number[]): ContactSheetFrameSource {
  const byFrame = new Map<number, ContactSheetFrame>(frames.map((f) => [f, makeFrame(f)]));
  return {
    frameCount,
    getFrame: (frameNumber) => byFrame.get(frameNumber) ?? null,
  };
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0)) >>>
    0
  );
}

interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly raw: Uint8Array;
  readonly iendCrc: number;
}

/** Parse the stored-deflate PNG this module emits; asserts structural validity. */
function decodeStoredPng(bytes: Uint8Array): DecodedPng {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < signature.length; i++) {
    expect(bytes[i]).toBe(signature[i]);
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let idat = new Uint8Array(0);
  let iendCrc = 0;

  while (offset < bytes.length) {
    const length = readU32(bytes, offset);
    offset += 4;
    const type = String.fromCharCode(
      bytes[offset] ?? 0,
      bytes[offset + 1] ?? 0,
      bytes[offset + 2] ?? 0,
      bytes[offset + 3] ?? 0,
    );
    offset += 4;
    const data = bytes.subarray(offset, offset + length);
    offset += length;
    const crc = readU32(bytes, offset);
    offset += 4;

    if (type === "IHDR") {
      width = readU32(data, 0);
      height = readU32(data, 4);
      expect(data[8]).toBe(8);
      expect(data[9]).toBe(6);
    } else if (type === "IDAT") {
      const merged = new Uint8Array(idat.length + data.length);
      merged.set(idat, 0);
      merged.set(data, idat.length);
      idat = merged;
    } else if (type === "IEND") {
      iendCrc = crc;
      break;
    }
  }

  expect(idat[0]).toBe(0x78);
  expect(idat[1]).toBe(0x01);

  const raw: number[] = [];
  let p = 2;
  let final = false;
  while (!final) {
    const header = idat[p] ?? 0;
    p += 1;
    final = (header & 1) === 1;
    expect((header >> 1) & 3).toBe(0); // stored block
    const len = (idat[p] ?? 0) | ((idat[p + 1] ?? 0) << 8);
    p += 2;
    const nlen = (idat[p] ?? 0) | ((idat[p + 1] ?? 0) << 8);
    p += 2;
    expect(len ^ 0xffff).toBe(nlen);
    for (let i = 0; i < len; i++) raw.push(idat[p + i] ?? 0);
    p += len;
  }

  return { width, height, raw: Uint8Array.from(raw), iendCrc };
}

// ---------------------------------------------------------------------------
// pure SHA-256 (known answers) + PNG encoder
// ---------------------------------------------------------------------------

describe("N06-05 contact-sheet — pure SHA-256", () => {
  it("matches the canonical SHA-256 known-answer vectors", () => {
    expect(sha256Hex(new Uint8Array(0))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex(utf8Bytes("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    // 56-byte input exercises the two-block padding boundary.
    expect(sha256Hex(utf8Bytes("a".repeat(56)))).toBe(
      "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a",
    );
  });
});

describe("N06-05 contact-sheet — PNG encoder", () => {
  it("emits a structurally valid PNG whose pixels round-trip", () => {
    const width = 3;
    const height = 2;
    const pixels = new Uint8Array(width * height * 4);
    for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 5) & 0xff;

    const decoded = decodeStoredPng(encodeRgbaPng(width, height, pixels));
    expect(decoded.width).toBe(width);
    expect(decoded.height).toBe(height);
    // The IEND chunk has the canonical CRC 0xAE426082, pinning CRC-32.
    expect(decoded.iendCrc).toBe(0xae426082);

    const stride = 1 + width * 4;
    for (let y = 0; y < height; y++) {
      expect(decoded.raw[y * stride]).toBe(0); // filter: none
      for (let x = 0; x < width * 4; x++) {
        expect(decoded.raw[y * stride + 1 + x]).toBe(pixels[y * width * 4 + x]);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// planning: suspect-first, evidence-driven (§10/§11)
// ---------------------------------------------------------------------------

describe("N06-05 contact-sheet — suspect-first planning", () => {
  const results: readonly MeasurementResultLike[] = [
    { checkId: "M1", confidence: "suspect", frameRefs: [6], numericEvidence: { pop: 8 } },
    { checkId: "M2", confidence: "check", frameRefs: [3], numericEvidence: { freeze: 0.1 } },
    { checkId: "P5", confidence: "check", frameRefs: [10], numericEvidence: { lumaSpread: 0.2 } },
    { checkId: "M3", confidence: "clean", frameRefs: [], numericEvidence: {} },
  ];

  it("collects only check/suspect frames from N06-03 results", () => {
    const refs = collectSuspectFrameRefs(results);
    expect(refs.map((r) => `${r.checkId}@${r.frameNumber}`)).toEqual(["M1@6", "M2@3", "P5@10"]);
  });

  it("AC1: places the 3 suspect frames first and associates checkId", () => {
    const refs = collectSuspectFrameRefs(results);
    const source = makeSource(12, [3, 5, 6, 10]);
    const result = generateContactSheet(
      { renderedArtifactRef: HASH, suspectFrameRefs: refs, gridDimensions: { rows: 2, cols: 2 } },
      source,
    );

    const cellWidth =
      CONTACT_SHEET_DEFAULTS.thumbnailWidth + CONTACT_SHEET_DEFAULTS.borderPixels * 2;
    const cellHeight =
      CONTACT_SHEET_DEFAULTS.thumbnailHeight + CONTACT_SHEET_DEFAULTS.borderPixels * 2;
    expect(result.image.width).toBe(cellWidth * 2);
    expect(result.image.height).toBe(cellHeight * 2);
    expect(result.image.bytes.length).toBeGreaterThan(8);

    expect(result.frameLabels).toEqual([
      { index: 0, frameNumber: 3, checkId: "M2", flagged: true },
      { index: 1, frameNumber: 6, checkId: "M1", flagged: true },
      { index: 2, frameNumber: 10, checkId: "P5", flagged: true },
      { index: 3, frameNumber: 5, flagged: false },
    ]);
  });

  it("AC1: the suspect thumbnail's pixels come from the injected suspect frame", () => {
    const refs: readonly SuspectFrameRef[] = [
      { frameNumber: 6, checkId: "M1", confidence: "suspect" },
    ];
    const source = makeSource(12, [0, 6]);
    const result = generateContactSheet(
      { renderedArtifactRef: HASH, suspectFrameRefs: refs, gridDimensions: { rows: 1, cols: 1 } },
      source,
    );
    const decoded = decodeStoredPng(result.image.bytes);
    const border = CONTACT_SHEET_DEFAULTS.borderPixels;
    const frameStride = 1 + decoded.width * 4;
    const pixelIndex = border * frameStride + 1 + border * 4;
    // top-left thumbnail pixel equals source frame(6) top-left pixel
    expect(decoded.raw[frameStride * border]).toBe(0);
    expect(decoded.raw[pixelIndex]).toBe(makeFrame(6).rgba[0]);
  });

  it("is deterministic: identical inputs yield the same imageRef", () => {
    const refs: readonly SuspectFrameRef[] = [
      { frameNumber: 4, checkId: "M1", confidence: "suspect" },
    ];
    const request = {
      renderedArtifactRef: HASH,
      suspectFrameRefs: refs,
      gridDimensions: { rows: 1, cols: 2 },
    };
    const first = generateContactSheet(request, makeSource(10, [0, 4]));
    const second = generateContactSheet(request, makeSource(10, [0, 4]));
    expect(first.imageRef).toBe(second.imageRef);
    expect(first.evidenceRef).toEqual(second.evidenceRef);
  });

  it("consumes a real N06-03 M1 result (frameRefs) as suspect evidence", () => {
    const motionSeries = new Array<number>(16).fill(0.2);
    motionSeries[6] = 8;
    const facts: MotionMeasurementFacts = {
      motionSeries,
      frameRate: { numerator: 30, denominator: 1 },
      handoffs: [],
      staticSegments: [],
      sourceNoiseRatio: 0,
      wordAnchors: [],
    };
    const run = evaluateMotionMeasurement({ renderedArtifactRef: { casRef: HASH }, facts });
    const refs = collectSuspectFrameRefs(run.results);
    expect(
      refs.some((r) => r.checkId === "M1" && r.frameNumber === 6 && r.confidence === "suspect"),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// I-6 escaping (§10/§11)
// ---------------------------------------------------------------------------

describe("N06-05 contact-sheet — untrusted metadata escaping (I-6)", () => {
  it("AC2: escapes script/quote/ampersand metadata and never emits raw markup", () => {
    const maliciousCheckId = `<script>alert("x")&'</script>`;
    const maliciousSource = `frame<6>&"desc"`;
    const refs: readonly SuspectFrameRef[] = [
      {
        frameNumber: 6,
        checkId: maliciousCheckId,
        confidence: "suspect",
        source: maliciousSource,
      },
    ];
    const result = generateContactSheet(
      { renderedArtifactRef: HASH, suspectFrameRefs: refs, gridDimensions: { rows: 1, cols: 1 } },
      makeSource(8, [6]),
    );

    const label = result.frameLabels[0];
    expect(label).toBeDefined();
    expect(label?.checkId).toBe(`&lt;script&gt;alert(&quot;x&quot;)&amp;&#39;&lt;/script&gt;`);
    expect(label?.source).toBe(`frame&lt;6&gt;&amp;&quot;desc&quot;`);

    const sidecar = serializeContactSheetSidecar(result);
    expect(sidecar.includes("<script>")).toBe(false);
    expect(sidecar.includes('alert("x")')).toBe(false);
    expect(sidecar.includes("&lt;script&gt;")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// boundaries + refs
// ---------------------------------------------------------------------------

describe("N06-05 contact-sheet — boundaries and refs", () => {
  it("AC3: empty suspectFrameRefs still produces a uniform grid without throwing", () => {
    const result = generateContactSheet(
      { renderedArtifactRef: HASH, suspectFrameRefs: [], gridDimensions: { rows: 2, cols: 3 } },
      makeSource(5, [0, 1, 2, 3, 4]),
    );
    expect(result.frameLabels).toHaveLength(5);
    expect(result.frameLabels.every((label) => label.flagged === false)).toBe(true);
    const frames = result.frameLabels.map((label) => label.frameNumber);
    expect(new Set(frames).size).toBe(frames.length); // no duplicates
    expect(frames.every((frame) => frame >= 0 && frame < 5)).toBe(true);
  });

  it("truncates suspects beyond capacity and fills the rest without crashing", () => {
    const refs: readonly SuspectFrameRef[] = [0, 1, 2, 3, 4].map((frame) => ({
      frameNumber: frame,
      checkId: "M1",
      confidence: "suspect" as const,
    }));
    const result = generateContactSheet(
      { renderedArtifactRef: HASH, suspectFrameRefs: refs, gridDimensions: { rows: 1, cols: 2 } },
      makeSource(10, [0, 1, 2, 3, 4]),
    );
    expect(result.frameLabels).toHaveLength(2);
    expect(result.frameLabels.map((label) => label.frameNumber)).toEqual([0, 1]);
  });

  it("drops out-of-range suspects when the frame count is known", () => {
    const refs: readonly SuspectFrameRef[] = [
      { frameNumber: 99, checkId: "M1", confidence: "suspect" },
      { frameNumber: 2, checkId: "M2", confidence: "check" },
    ];
    const result = generateContactSheet(
      { renderedArtifactRef: HASH, suspectFrameRefs: refs, gridDimensions: { rows: 1, cols: 2 } },
      makeSource(5, [2, 3]),
    );
    expect(result.frameLabels[0]?.frameNumber).toBe(2);
  });

  it("AC4: imageRef/evidenceRef are valid N02 CAS-lite / N06-01 evidence-ref", () => {
    const result = generateContactSheet(
      { renderedArtifactRef: HASH, suspectFrameRefs: [], gridDimensions: { rows: 1, cols: 1 } },
      makeSource(4, [0]),
    );
    expect(CAS_REF_PATTERN.test(result.imageRef)).toBe(true);
    expect(result.evidenceRef.casRef).toBe(result.imageRef);

    const registered = validateCheckRegistryEntry({
      id: "P11",
      "layer-tag": "perceptual",
      measurement: "program",
      gate: "advisory",
      confidence: "n/a",
      "evidence-ref": result.evidenceRef,
    });
    expect(registered.valid).toBe(true);
    expect(registered.entry?.["evidence-ref"].casRef).toBe(result.imageRef);
  });
});
