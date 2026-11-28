// FP23-audio-document-model — model + runtime validator unit tests
// (ACR-FACTORY-FP23-001 section 6 items 1 and 4; node document section 10
// negatives). The real-SQLite / restart / rollback / migration evidence lives in
// test/fp23/audio-document.integration.test.ts; this file covers the model and
// the JSON Schema contract only.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  AUDIO_TRACK_KINDS,
  AudioDocumentError,
  assertAudioDocument,
  canonicalizeAudioDocument,
  isAudioDocument,
  type AudioDocument,
} from "./index.js";

const REF_A = `sha256:${"a".repeat(64)}`;
const REF_B = `sha256:${"b".repeat(64)}`;

function validDocument(): AudioDocument {
  return {
    schemaVersion: "0.1",
    tracks: [
      {
        id: "narration-1",
        kind: "narration",
        clips: [
          { sourceRef: REF_A, startFrame: 0, durationInFrames: 90, gain: 1 },
          {
            sourceRef: REF_B,
            startFrame: 90,
            durationInFrames: 30,
            gain: 0.5,
            fade: { fadeInFrames: 5, fadeOutFrames: 10 },
          },
        ],
      },
      { id: "music-1", kind: "music", clips: [] },
    ],
  };
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof AudioDocumentError) {
      return error.code;
    }
    throw error;
  }
  throw new Error("expected the call to throw AudioDocumentError");
}

describe("FP23 AudioDocument model", () => {
  it("accepts a valid document and reports it as one", () => {
    const document = validDocument();
    expect(isAudioDocument(document)).toBe(true);
    expect(() => assertAudioDocument(document)).not.toThrow();
  });

  it("canonicalizes deterministically regardless of runtime key order", () => {
    const reordered = {
      tracks: [
        {
          clips: [
            { gain: 1, durationInFrames: 90, startFrame: 0, sourceRef: REF_A },
            {
              fade: { fadeOutFrames: 10, fadeInFrames: 5 },
              gain: 0.5,
              durationInFrames: 30,
              startFrame: 90,
              sourceRef: REF_B,
            },
          ],
          kind: "narration",
          id: "narration-1",
        },
        { clips: [], kind: "music", id: "music-1" },
      ],
      schemaVersion: "0.1",
    } as unknown as AudioDocument;
    expect(canonicalizeAudioDocument(reordered)).toBe(canonicalizeAudioDocument(validDocument()));
  });

  it("rejects an unknown track kind", () => {
    const document = validDocument();
    (document.tracks[0] as { kind: string }).kind = "speech";
    expect(codeOf(() => assertAudioDocument(document))).toBe("unknown-track-kind");
    expect(isAudioDocument(document)).toBe(false);
  });

  it("rejects a negative or zero duration", () => {
    const negative = validDocument();
    (negative.tracks[0]!.clips[0] as { durationInFrames: number }).durationInFrames = -1;
    expect(codeOf(() => assertAudioDocument(negative))).toBe("invalid-duration");

    const zero = validDocument();
    (zero.tracks[0]!.clips[0] as { durationInFrames: number }).durationInFrames = 0;
    expect(codeOf(() => assertAudioDocument(zero))).toBe("invalid-duration");
  });

  it("rejects an unknown asset ref (not a sha256 CAS handle)", () => {
    const document = validDocument();
    (document.tracks[0]!.clips[0] as { sourceRef: string }).sourceRef = "asset-1";
    expect(codeOf(() => assertAudioDocument(document))).toBe("unknown-asset-ref");
  });

  it("rejects overlapping invalid ranges within one track", () => {
    const document = validDocument();
    (document.tracks[0]!.clips[1] as { startFrame: number }).startFrame = 45;
    expect(codeOf(() => assertAudioDocument(document))).toBe("overlapping-clips");
  });

  it("rejects a duplicate track id", () => {
    const document = validDocument();
    (document.tracks[1] as { id: string }).id = "narration-1";
    expect(codeOf(() => assertAudioDocument(document))).toBe("duplicate-track-id");
  });

  it("rejects an expression/code string anywhere in the document (I-9)", () => {
    const document = validDocument();
    (document.tracks[0] as { id: string }).id = "narration * 2";
    expect(codeOf(() => assertAudioDocument(document))).toBe("expression-string");
  });

  it("rejects an unknown inline field (closed shape)", () => {
    const document = validDocument() as unknown as Record<string, unknown>;
    document["expression"] = "gain * 2";
    expect(codeOf(() => assertAudioDocument(document))).toBe("invalid-document");
  });
});

describe("FP23 audio-document.schema.json contract", () => {
  const schema = JSON.parse(
    readFileSync(new URL("../../schema/audio-document.schema.json", import.meta.url), "utf8"),
  ) as {
    required: string[];
    additionalProperties: boolean;
    properties: Record<string, unknown>;
    $defs: {
      track: { required: string[]; properties: { kind: { enum: string[] } } };
      clip: { required: string[]; properties: Record<string, unknown> };
    };
  };

  it("is a closed 2020-12 document with the frozen field set", () => {
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(["schemaVersion", "tracks"]);
    expect(Object.keys(schema.properties).sort()).toEqual(["schemaVersion", "tracks"]);
  });

  it("declares the closed track-kind set and the clip fields", () => {
    expect(schema.$defs.track.properties.kind.enum).toEqual([...AUDIO_TRACK_KINDS]);
    expect(new Set(schema.$defs.track.required)).toEqual(new Set(["id", "kind", "clips"]));
    expect(new Set(schema.$defs.clip.required)).toEqual(
      new Set(["sourceRef", "startFrame", "durationInFrames", "gain"]),
    );
    expect(Object.keys(schema.$defs.clip.properties).sort()).toEqual(
      ["durationInFrames", "fade", "gain", "sourceRef", "startFrame"].sort(),
    );
  });
});
