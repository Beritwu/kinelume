// FP51 §10 test 5 — the FP12 producer reports "not measured" (`null`), never a
// vacuous empty array, for the three detector-sourced delivery facts.
//
// Pure/default-suite: it injects a fact set directly (no kinocut, no Chrome).
import { describe, expect, it } from "vitest";

import type { CheckEvidenceRef } from "@motion/verifier";

import { deliveryFactsFrom } from "../src/evaluate.js";
import type {
  AudioMeasurementFacts,
  ContainerMeasurementFacts,
  FrameMeasurementFacts,
  MeasurementFactSet,
} from "../src/contract.js";

const HASH = `sha256:${"a".repeat(64)}`;
const EVIDENCE: CheckEvidenceRef = { casRef: HASH };

const CONTAINER: ContainerMeasurementFacts = {
  width: 1920,
  height: 1080,
  frameRate: { numerator: 30, denominator: 1 },
  frameCount: 60,
  durationSeconds: 2,
  videoCodec: "h264",
  audioTrackCount: 1,
  sizeBytes: 4096,
  contentHash: HASH,
};

function audio(overrides: Partial<AudioMeasurementFacts> = {}): AudioMeasurementFacts {
  return {
    audioTrackCount: 1,
    loudnessLufs: -14,
    truePeakDbtp: -1,
    maxPeakLevelDb: -1,
    clipping: false,
    clippingCeilingDbfs: 0,
    silenceRanges: [],
    videoDurationSeconds: 2,
    audioDurationSeconds: 2,
    avSyncMs: 0,
    loudnessMode: "measured",
    ...overrides,
  };
}

const FRAMES: FrameMeasurementFacts = {
  frameRate: { numerator: 30, denominator: 1 },
  frameCount: 60,
  lumaSeries: [0.5, 0.5],
  frameHashes: ["a", "b"],
  blackSpans: [],
  duplicateSpans: [],
  flashEvents: [],
  flashRatePerSecond: 0,
  lumaSpread: 0,
};

function factSet(overrides: Partial<MeasurementFactSet> = {}): MeasurementFactSet {
  return {
    artifact: { casRef: HASH, path: "/x/delivery.mp4", sizeBytes: 4096 },
    evidenceRef: EVIDENCE,
    container: CONTAINER,
    frames: FRAMES,
    readingTime: null,
    audio: audio(),
    ...overrides,
  };
}

describe("FP51 deliveryFactsFrom — measured vs unmeasured", () => {
  it("frame producer absent gives blackSegments: null", () => {
    expect(deliveryFactsFrom(factSet({ frames: null })).blackSegments).toBeNull();
  });

  it("frame producer present with no black spans gives measured-empty blackSegments", () => {
    expect(deliveryFactsFrom(factSet()).blackSegments).toEqual([]);
  });

  it("no audio stream gives silenceSegments: null", () => {
    const noAudio = audio({ audioTrackCount: 0, loudnessMode: "none" });
    expect(deliveryFactsFrom(factSet({ audio: noAudio })).silenceSegments).toBeNull();
  });

  it("an audio stream measured gives the producer silence ranges", () => {
    const withSilence = audio({ silenceRanges: [{ startSeconds: 1, endSeconds: 1.5 }] });
    expect(deliveryFactsFrom(factSet({ audio: withSilence })).silenceSegments).toEqual([
      { startSeconds: 1, endSeconds: 1.5 },
    ]);
  });

  it("maskingWarnings is always null (no masking source exists)", () => {
    expect(deliveryFactsFrom(factSet()).maskingWarnings).toBeNull();
  });

  it("a measured black span still feeds the D12 advisory array", () => {
    // spansToTimeSegments uses the INCLUSIVE end frame: [0, 2] at 30 fps is
    // [0, (2+1)/30) = 0.1 s.
    const spanned = { ...FRAMES, blackSpans: [{ startFrame: 0, endFrame: 2 }] };
    expect(deliveryFactsFrom(factSet({ frames: spanned })).blackSegments).toEqual([
      { startSeconds: 0, endSeconds: 0.1 },
    ]);
  });
});
