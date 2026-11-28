// N06-06-verifier-test-harness — the known-good / known-bad sample set.
//
// Each sample drives the real N06-01..N06-05 implementations through one
// scenario and declares the raw classification it must produce (node §6/§9/§10):
//   - known-good            : fully spec-compliant, no safety/abnormal signal.
//   - known-bad-spec        : a D1-D9 fail-closed spec violation.
//   - known-bad-safety      : the M11 photosensitivity safety red line.
//   - advisory-not-blocking : an advisory flag (D12/M1/M9) that must NOT block.
//   - whitelist-hit         : holds/transitions that hit an advisory flag.
//   - contact-sheet         : the N06-05 generator over N06-03 suspect evidence.
//
// All facts are injected values (the N06 measurement seam): this harness never
// renders, decodes, or invokes a media tool (I-13). Producing the sample set here
// keeps it reusable by N10 (node §9).

import type { FrameRate, TimeSegment } from "../../src/gates/delivery-container/index.js";
import type {
  DeliveryArtifactFacts,
  DeliveryExpectedSpec,
} from "../../src/gates/delivery-container/index.js";
import type { MotionSafetyInput } from "../../src/gates/motion-safety/index.js";
import {
  evaluateMotionMeasurement,
  type MotionMeasurementFacts,
  type MotionMeasurementInput,
} from "../../src/measurement/motion/index.js";
import type { PerceptualMeasurementFacts } from "../../src/measurement/perceptual/index.js";
import {
  collectSuspectFrameRefs,
  type ContactSheetFrame,
  type ContactSheetFrameSource,
} from "../../src/contact-sheet/index.js";
import type { IntentManifest } from "../../src/intent-manifest/index.js";
import type { VerifierSampleCase } from "./contract.js";

const HASH_A = `sha256:${"a".repeat(64)}`;
const FPS_30: FrameRate = { numerator: 30, denominator: 1 };

// ---------------------------------------------------------------------------
// Delivery / container facts
// ---------------------------------------------------------------------------

const SPEC: DeliveryExpectedSpec = {
  width: 1920,
  height: 1080,
  frameRate: FPS_30,
  frameCount: 60,
  video: { codec: "h264", profile: "high", pixFmt: "yuv420p" },
  audio: { required: true, expectedTrackCount: 1 },
  durationSeconds: 2,
  expectedContentHash: HASH_A,
};

function goodDeliveryFacts(): DeliveryArtifactFacts {
  return {
    width: 1920,
    height: 1080,
    frameRate: FPS_30,
    frameCount: 60,
    video: { codec: "h264", profile: "high", pixFmt: "yuv420p" },
    audioTracks: [{ codec: "aac", sampleRate: 48000, channels: 2 }],
    durationSeconds: 2,
    videoDurationSeconds: 2,
    audioDurationSeconds: 2,
    integrity: { readable: true, sizeBytes: 4096, contentHash: HASH_A },
    loudnessLufs: -14,
    truePeakDbtp: -1,
    silenceSegments: [],
    blackSegments: [],
    maskingWarnings: [],
  };
}

/** D1 fails: the artifact resolution does not match the spec. */
function badResolutionFacts(): DeliveryArtifactFacts {
  return { ...goodDeliveryFacts(), width: 1280, height: 720 };
}

/** D12 is advisory-flagged: a silence segment is present. */
function advisoryDeliveryFacts(): DeliveryArtifactFacts {
  return {
    ...goodDeliveryFacts(),
    silenceSegments: [{ startSeconds: 0.5, endSeconds: 1.0 }],
  };
}

// ---------------------------------------------------------------------------
// Motion-safety facts (N06-02 M8/M11)
// ---------------------------------------------------------------------------

function goodMotionSafety(): MotionSafetyInput {
  return {
    renderedArtifactRef: { casRef: HASH_A },
    frameRate: FPS_30,
    facts: {
      photosensitivity: { redlineExceeded: false, events: [] },
      avSync: { offsetMs: 5, confidence: "strong" },
    },
  };
}

/** M11 safety red line: the upstream detector reports the photosensitivity line. */
function photosensitiveMotionSafety(): MotionSafetyInput {
  return {
    renderedArtifactRef: { casRef: HASH_A },
    frameRate: FPS_30,
    facts: {
      photosensitivity: {
        redlineExceeded: true,
        events: [{ timestampSeconds: 1, luminanceDelta: 0.9, affectedAreaRatio: 0.6 }],
      },
      avSync: { offsetMs: 5, confidence: "strong" },
    },
  };
}

// ---------------------------------------------------------------------------
// Motion measurement facts (N06-03 M1-M7/M9/M10/M12)
// ---------------------------------------------------------------------------

function motionFacts(
  motionSeries: readonly number[],
  staticSegments: readonly TimeSegment[],
  handoffs: readonly number[],
): MotionMeasurementFacts {
  return {
    motionSeries,
    frameRate: FPS_30,
    handoffs,
    staticSegments,
    sourceNoiseRatio: 0,
    wordAnchors: [],
  };
}

function flatSeries(count: number, value: number): number[] {
  return new Array<number>(count).fill(value);
}

/** A single-frame M1 pop at frame 6 inside an otherwise calm series. */
function popSeries(): number[] {
  const series = flatSeries(20, 0.2);
  series[6] = 8;
  return series;
}

// ---------------------------------------------------------------------------
// Perceptual facts (N06-03 P1/P2/P3/P5/P10)
// ---------------------------------------------------------------------------

function goodPerceptualFacts(): PerceptualMeasurementFacts {
  const hashes = Array.from({ length: 20 }, (_, i) => `frame-hash-${i}`);
  return {
    referenceEligible: true,
    referenceHashes: hashes,
    candidateHashes: [...hashes],
    psnrSamples: Array.from({ length: 20 }, (_, i) => ({ frame: i, psnrDb: 42 })),
    ssimVmafSamples: Array.from({ length: 20 }, (_, i) => ({ frame: i, ssim: 0.99, vmaf: 95 })),
    lumaSpread: 0.05,
    audioCues: [{ frame: 0, peakDb: -12, masked: false }],
  };
}

// ---------------------------------------------------------------------------
// Contact-sheet frame source (injected decoded pixels; the N06-05 seam)
// ---------------------------------------------------------------------------

function makeFrameSource(
  frameCount: number,
  frameNumbers: readonly number[],
): ContactSheetFrameSource {
  const width = 8;
  const height = 6;
  const map = new Map<number, ContactSheetFrame>();
  for (const frameNumber of frameNumbers) {
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgba[i * 4] = (frameNumber * 7 + i) & 0xff;
      rgba[i * 4 + 1] = (frameNumber * 3 + i * 2) & 0xff;
      rgba[i * 4 + 2] = (frameNumber + i * 5) & 0xff;
      rgba[i * 4 + 3] = 255;
    }
    map.set(frameNumber, { frameNumber, width, height, rgba });
  }
  return {
    frameCount,
    getFrame: (frameNumber) => map.get(frameNumber) ?? null,
  };
}

// ---------------------------------------------------------------------------
// Intent manifests
// ---------------------------------------------------------------------------

/** A declaration that legitimately covers the M1 transition and the M9 hold. */
const WHITELIST_MANIFEST: IntentManifest = {
  holds: [{ startFrame: 14, endFrame: 16, reason: "director-declared hold" }],
  transitions: [{ startFrame: 5, endFrame: 7, kind: "hard-cut" }],
  handoffs: [],
  stylistic: [],
};

/** An over-broad declaration that attempts (and must fail) to cover the red line. */
const SAFETY_EXEMPTION_ATTEMPT: IntentManifest = {
  holds: [{ startFrame: 0, endFrame: 60, reason: "whole render declared intentional" }],
  transitions: [],
  handoffs: [],
  stylistic: ["glitch"],
};

// The contact-sheet sample consumes real N06-03 suspect evidence rather than
// sampling independently (node §6/§8).
const CONTACT_MOTION_INPUT: MotionMeasurementInput = {
  renderedArtifactRef: { casRef: HASH_A },
  facts: motionFacts(popSeries(), [{ startSeconds: 0.5, endSeconds: 1.5 }], []),
};
const CONTACT_SUSPECTS = collectSuspectFrameRefs(
  evaluateMotionMeasurement(CONTACT_MOTION_INPUT).results,
);

const ADVISORY_MOTION_FACTS = motionFacts(
  popSeries(),
  [{ startSeconds: 0.5, endSeconds: 1.5 }],
  [],
);

// ---------------------------------------------------------------------------
// The sample set
// ---------------------------------------------------------------------------

export const VERIFIER_SAMPLE_SET: readonly VerifierSampleCase[] = [
  {
    caseId: "known-good-compliant-render",
    category: "known-good",
    inputArtifactRef: HASH_A,
    expectedClassification: {
      blocked: false,
      allClean: true,
      checks: [
        { checkId: "D1", gate: "fail-closed", confidence: "clean" },
        { checkId: "D9", gate: "fail-closed", confidence: "clean" },
        { checkId: "D12", gate: "advisory", confidence: "clean" },
        { checkId: "M8", gate: "fail-closed", confidence: "clean" },
        { checkId: "M11", gate: "fail-closed", confidence: "clean" },
        { checkId: "M1", gate: "advisory", confidence: "clean" },
        { checkId: "M9", gate: "advisory", confidence: "clean" },
        { checkId: "P1", gate: "advisory", confidence: "clean" },
        { checkId: "P5", gate: "advisory", confidence: "clean" },
      ],
    },
    scenario: {
      delivery: {
        renderedArtifactRef: { casRef: HASH_A },
        expectedSpec: SPEC,
        facts: goodDeliveryFacts(),
      },
      motionSafety: goodMotionSafety(),
      motionMeasurement: {
        renderedArtifactRef: { casRef: HASH_A },
        facts: motionFacts(flatSeries(20, 0.2), [], []),
      },
      perceptualMeasurement: {
        renderedArtifactRef: { casRef: HASH_A },
        facts: goodPerceptualFacts(),
      },
    },
  },
  {
    caseId: "known-bad-spec-resolution-mismatch",
    category: "known-bad-spec",
    inputArtifactRef: HASH_A,
    expectedClassification: {
      blocked: true,
      checks: [
        { checkId: "D1", gate: "fail-closed", confidence: "suspect" },
        { checkId: "D2", gate: "fail-closed", confidence: "clean" },
        { checkId: "D6", gate: "fail-closed", confidence: "clean" },
      ],
    },
    scenario: {
      delivery: {
        renderedArtifactRef: { casRef: HASH_A },
        expectedSpec: SPEC,
        facts: badResolutionFacts(),
      },
      motionSafety: goodMotionSafety(),
    },
  },
  {
    caseId: "known-bad-safety-photosensitivity",
    category: "known-bad-safety",
    inputArtifactRef: HASH_A,
    intentManifest: SAFETY_EXEMPTION_ATTEMPT,
    expectedClassification: {
      blocked: true,
      checks: [
        { checkId: "M11", gate: "fail-closed", confidence: "suspect" },
        { checkId: "M8", gate: "fail-closed", confidence: "clean" },
        { checkId: "D1", gate: "fail-closed", confidence: "clean" },
      ],
    },
    scenario: {
      delivery: {
        renderedArtifactRef: { casRef: HASH_A },
        expectedSpec: SPEC,
        facts: goodDeliveryFacts(),
      },
      motionSafety: photosensitiveMotionSafety(),
    },
  },
  {
    caseId: "advisory-not-blocking",
    category: "advisory-not-blocking",
    inputArtifactRef: HASH_A,
    expectedClassification: {
      blocked: false,
      checks: [
        { checkId: "D12", gate: "advisory", confidence: "check" },
        { checkId: "M1", gate: "advisory", confidence: "suspect" },
        { checkId: "M9", gate: "advisory", confidence: "check" },
      ],
    },
    scenario: {
      delivery: {
        renderedArtifactRef: { casRef: HASH_A },
        expectedSpec: SPEC,
        facts: advisoryDeliveryFacts(),
      },
      motionSafety: goodMotionSafety(),
      motionMeasurement: { renderedArtifactRef: { casRef: HASH_A }, facts: ADVISORY_MOTION_FACTS },
    },
  },
  {
    caseId: "whitelist-hit-intent-exemption",
    category: "whitelist-hit",
    inputArtifactRef: HASH_A,
    intentManifest: WHITELIST_MANIFEST,
    expectedClassification: {
      blocked: false,
      checks: [
        { checkId: "M1", gate: "advisory", confidence: "suspect" },
        { checkId: "M9", gate: "advisory", confidence: "check" },
      ],
    },
    scenario: {
      delivery: {
        renderedArtifactRef: { casRef: HASH_A },
        expectedSpec: SPEC,
        facts: advisoryDeliveryFacts(),
      },
      motionSafety: goodMotionSafety(),
      motionMeasurement: { renderedArtifactRef: { casRef: HASH_A }, facts: ADVISORY_MOTION_FACTS },
      gating: { manifest: WHITELIST_MANIFEST, frameRate: FPS_30 },
    },
  },
  {
    caseId: "contact-sheet-from-suspects",
    category: "contact-sheet",
    inputArtifactRef: HASH_A,
    expectedClassification: {
      blocked: false,
      checks: [
        { checkId: "M1", gate: "advisory", confidence: "suspect" },
        { checkId: "M9", gate: "advisory", confidence: "check" },
      ],
    },
    scenario: {
      motionMeasurement: CONTACT_MOTION_INPUT,
      contactSheet: {
        request: {
          renderedArtifactRef: HASH_A,
          suspectFrameRefs: CONTACT_SUSPECTS,
          gridDimensions: { rows: 2, cols: 2 },
        },
        frameSource: makeFrameSource(
          20,
          CONTACT_SUSPECTS.map((ref) => ref.frameNumber),
        ),
      },
    },
  },
];

/** Look up one sample by id. */
export function sampleById(caseId: string): VerifierSampleCase {
  const found = VERIFIER_SAMPLE_SET.find((sample) => sample.caseId === caseId);
  if (found === undefined) {
    throw new Error(`unknown sample case: ${caseId}`);
  }
  return found;
}
