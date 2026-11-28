// FP12-measurement-producers — evaluation glue.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md §6
// items 1-3 and node doc FP12-measurement-producers.md §6/§9/§11.
//
// This module feeds the producer facts into the EXISTING verifier decision layer
// (delivery gate, motion-safety gate, motion/perceptual measurement layers) and
// the intent-whitelist gate, and assembles the per-check traceability record. It
// contains no threshold of its own (AI-20) and no measurement logic (AI-15): the
// producer measured the facts, the verifier judges them.
import {
  evaluateDeliveryContainer,
  evaluateIntentGating,
  evaluateMotionMeasurement,
  evaluateMotionSafety,
  evaluatePerceptualMeasurement,
  type AdvisoryGateCandidate,
  type CheckRegistryEntry,
  type DeliveryArtifactFacts,
  type IntentManifest,
  type TimeSegment,
} from "@motion/verifier";

import { buildCheckCoverage } from "./coverage.js";
import { spansToTimeSegments } from "./frame-analysis.js";
import { MeasurementProducerError } from "./errors.js";
import { produceArtifactFacts, type ProduceArtifactFactsOptions } from "./producers.js";
import type {
  MeasurementEvaluation,
  MeasurementFactSet,
  MeasurementRequest,
} from "./contract.js";

/** Request for {@link evaluateArtifact}: a measurement request plus its manifest. */
export interface EvaluateArtifactRequest extends MeasurementRequest {
  /**
   * The intent manifest accepted for THIS Shot revision (FP12 §6 item 2), or
   * `null`/omitted when none exists. A manifest is never inherited across
   * revisions; the caller reads exactly the revision it is evaluating.
   */
  readonly manifest?: IntentManifest | null;
  /** Explicit anti-PPT request (M9 promotion), forwarded to the intent gate. */
  readonly antiPptGate?: boolean;
}

/** Map a produced fact set onto the verifier's delivery-fact schema (FP51). */
export function deliveryFactsFrom(facts: MeasurementFactSet): DeliveryArtifactFacts {
  const { container, frames, audio } = facts;
  // FP51: report `null` when the relevant producer did not measure, so D12/D13
  // are `n/a` rather than a vacuous pass. An empty measured array still means
  // "measured and clean".
  const blackSegments: readonly TimeSegment[] | null =
    frames === null
      ? null
      : spansToTimeSegments(frames.blackSpans, container.frameRate ?? { numerator: 1, denominator: 1 });
  const silenceSegments: readonly TimeSegment[] | null =
    audio.audioTrackCount > 0 ? audio.silenceRanges : null;
  return {
    width: container.width,
    height: container.height,
    frameRate: container.frameRate,
    frameCount: container.frameCount,
    video: { codec: container.videoCodec },
    audioTracks: audio.audioTrackCount > 0 ? [{ codec: "audio" }] : [],
    durationSeconds: container.durationSeconds,
    videoDurationSeconds: audio.videoDurationSeconds,
    audioDurationSeconds: audio.audioDurationSeconds,
    integrity: {
      readable: true,
      sizeBytes: container.sizeBytes,
      contentHash: container.contentHash,
    },
    loudnessLufs: audio.loudnessLufs,
    truePeakDbtp: audio.truePeakDbtp,
    silenceSegments,
    blackSegments,
    // No masking/delivery-warning source exists (coverage.ts declares D13 n/a),
    // so this producer reports `null` rather than an invented empty result.
    maskingWarnings: null,
  };
}

function toCandidates(
  entries: readonly { readonly entry: CheckRegistryEntry; readonly frameRefs: readonly number[] }[],
): AdvisoryGateCandidate[] {
  return entries.map((result) =>
    result.frameRefs.length > 0
      ? { entry: result.entry, frameRefs: result.frameRefs }
      : { entry: result.entry },
  );
}

/**
 * Measure one artifact and evaluate it through the verifier decision layer.
 *
 * Fail-closed: a producer failure never becomes a pass — the affected checks are
 * recorded as `unavailable` in the coverage record and the verifier runs are
 * omitted (`null`), so a caller cannot mistake an unmeasured artifact for a clean
 * one.
 */
export async function evaluateArtifact(
  request: EvaluateArtifactRequest,
  options: ProduceArtifactFactsOptions = {},
): Promise<MeasurementEvaluation> {
  let facts: MeasurementFactSet | null = null;
  let unavailableReason: string | null = null;
  try {
    facts = await produceArtifactFacts(request, options);
  } catch (error) {
    unavailableReason =
      error instanceof MeasurementProducerError
        ? `${error.code}: ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
  }

  const coverage = buildCheckCoverage(facts, unavailableReason);
  const manifest = request.manifest ?? null;
  const antiPptGate = request.antiPptGate === true;

  if (facts === null) {
    return Object.freeze({
      artifact: Object.freeze({
        casRef: "",
        path: request.artifactPath,
        sizeBytes: 0,
      }),
      facts: null,
      coverage,
      registryEntries: Object.freeze([]),
      delivery: null,
      motionSafety: null,
      motion: null,
      perceptual: null,
      gating: null,
      unavailableReason,
    });
  }

  const delivery = evaluateDeliveryContainer({
    renderedArtifactRef: facts.evidenceRef,
    expectedSpec: request.expectedSpec,
    facts: deliveryFactsFrom(facts),
  });

  const motionSafety = evaluateMotionSafety({
    renderedArtifactRef: facts.evidenceRef,
    frameRate: request.frameRate,
    facts: {
      photosensitivity: null,
      // FP24: the A/V stream-duration offset measured through kinocut. Both
      // stream durations are read exactly, so the correlation is strong; this is
      // a duration-sync proxy (kinocut 1.16.1 exposes no correlation offset) and
      // is labelled as such in the coverage record and the proof.
      avSync:
        facts.audio.avSyncMs === null
          ? null
          : { offsetMs: facts.audio.avSyncMs, confidence: "strong" },
    },
  });

  const staticSegments =
    facts.frames === null ? null : spansToTimeSegments(facts.frames.duplicateSpans, request.frameRate);
  const motion = evaluateMotionMeasurement({
    renderedArtifactRef: facts.evidenceRef,
    facts: {
      motionSeries: null,
      frameRate: request.frameRate,
      handoffs: null,
      staticSegments,
      sourceNoiseRatio: null,
      wordAnchors: null,
    },
  });

  const perceptual = evaluatePerceptualMeasurement({
    renderedArtifactRef: facts.evidenceRef,
    facts: {
      referenceEligible: false,
      referenceHashes: null,
      candidateHashes: null,
      psnrSamples: null,
      ssimVmafSamples: null,
      lumaSpread: facts.frames === null ? null : facts.frames.lumaSpread,
      audioCues: null,
    },
  });

  const advisoryCandidates: AdvisoryGateCandidate[] = [
    ...toCandidates(motion.results),
    ...toCandidates(perceptual.results),
    ...delivery.results
      .filter((result) => result.checkId === "D12" || result.checkId === "D13")
      .map((result) =>
        result.checkId === "D12"
          ? {
              entry: result.entry,
              segments: [
                ...(facts.frames === null
                  ? ([] as readonly TimeSegment[])
                  : spansToTimeSegments(facts.frames.blackSpans, request.frameRate)),
                ...facts.audio.silenceRanges,
              ],
            }
          : { entry: result.entry },
      ),
  ];

  const gating = evaluateIntentGating({
    manifest,
    frameRate: request.frameRate,
    advisoryResults: advisoryCandidates,
    ...(antiPptGate ? { antiPptGate: true } : {}),
  });

  const registryEntries: readonly CheckRegistryEntry[] = Object.freeze([
    ...delivery.entries,
    ...motionSafety.entries,
    ...motion.entries,
    ...perceptual.entries,
  ]);

  return Object.freeze({
    artifact: facts.artifact,
    facts,
    coverage,
    registryEntries,
    delivery,
    motionSafety,
    motion,
    perceptual,
    gating,
    unavailableReason,
  });
}
