// FP12-measurement-producers — the artifact facts producer.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP12-001.md §6
// item 1 and node doc FP12-measurement-producers.md §6/§9/§10.
//
// This module is the MEDIA half of FP12. It reaches the artifact ONLY through
// the existing kinocut transport: the FP05 exact probe (container facts) and the
// FP13 kinocut frame extraction + in-process PNG decode (frame facts). It never
// spawns FFmpeg/FFprobe itself and never adds a second media tool (I-13). If the
// pinned kinocut 1.16.1 PR-599 cannot supply a fact, the producer fails closed
// with a structured {@link MeasurementProducerError}; it never fabricates a fact
// and never degrades a failure into a pass.
import { readFileSync } from "node:fs";

import {
  createKinocutArtifactProbe,
  createStdioKinocutTransport,
  decodePng,
  extractFrames,
  probeAudioFacts,
  type KinocutAudioFacts,
  type KinocutTransport,
} from "@motion/export-ffmpeg";
import {
  deriveReadingTime,
  exportReadingTimeLayoutBoxes,
  type CheckEvidenceRef,
  type TimeSegment,
} from "@motion/verifier";

import { AUDIO_CLIPPING_CEILING_DBFS } from "./audio-rules.js";
import { analyzeMeasuredFrames, meanFrameLuminance, type MeasuredFrame } from "./frame-analysis.js";
import {
  analyzeMotionQaGrids,
  buildVisualQaRepairHints,
  downsampleGrayscale96x54,
} from "./visual-qa.js";
import { MeasurementProducerError, asProducerError } from "./errors.js";
import type {
  AudioMeasurementFacts,
  ContainerMeasurementFacts,
  FrameMeasurementFacts,
  MeasurementFactSet,
  MeasurementRequest,
  ReadingTimeInputs,
} from "./contract.js";

/** Default hard ceiling on the number of frames a single producer run decodes. */
export const DEFAULT_MAX_MEASURED_FRAMES = 600;

/** Default outer wall-clock budget for one producer run's kinocut calls. */
export const DEFAULT_PRODUCER_TIMEOUT_MS = 120_000;

/** Options for {@link produceArtifactFacts}. */
export interface ProduceArtifactFactsOptions {
  /** Transport override (tests inject an in-memory transport). */
  readonly transport?: KinocutTransport;
  /** Transient directory for kinocut files (timelines/frames). */
  readonly tempDir?: string;
  /** Per-kinocut-call timeout; defaults to {@link DEFAULT_PRODUCER_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  /** Injectable clock (ms). */
  readonly now?: () => number;
}

function framesPerSecond(frameRate: { numerator: number; denominator: number }): number {
  return frameRate.denominator > 0 ? frameRate.numerator / frameRate.denominator : 0;
}

function requirePositive(value: number, label: string): void {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new MeasurementProducerError("INVALID_REQUEST", `${label} must be a positive number`);
  }
}

/**
 * Produce the typed, evidence-referenced facts for one artifact.
 *
 * @throws MeasurementProducerError with a stable `code` on every failure; no
 *   fact is ever fabricated.
 */
export async function produceArtifactFacts(
  request: MeasurementRequest,
  options: ProduceArtifactFactsOptions = {},
): Promise<MeasurementFactSet> {
  if (request === null || typeof request !== "object") {
    throw new MeasurementProducerError("INVALID_REQUEST", "measurement request must be an object");
  }
  if (typeof request.artifactPath !== "string" || request.artifactPath.length === 0) {
    throw new MeasurementProducerError(
      "INVALID_REQUEST",
      "artifactPath must be a non-empty string",
    );
  }
  const fps = framesPerSecond(request.frameRate);
  requirePositive(fps, "frameRate");
  const maxFrames = request.maxFrames ?? DEFAULT_MAX_MEASURED_FRAMES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PRODUCER_TIMEOUT_MS;

  const transport =
    options.transport ??
    createStdioKinocutTransport(options.tempDir !== undefined ? { tempDir: options.tempDir } : {});

  // -- container facts: the FP05 exact probe (the sole container measurement path)
  const probe = createKinocutArtifactProbe(transport, {
    allowedRoots: request.allowedRoots,
    resolveArtifactPath: () => request.artifactPath,
    exactTimeoutMs: timeoutMs,
  });

  let probed;
  try {
    probed = await probe({
      targetRef: `artifact:${request.artifactPath}`,
      projectId: "",
      shotId: null,
      expectedSpec: request.expectedSpec,
    });
  } catch (error) {
    throw asProducerError(
      "CONTAINER_PROBE_FAILED",
      `the container probe failed for ${request.artifactPath}`,
      error,
    );
  }

  const evidenceRef: CheckEvidenceRef = {
    casRef: probed.renderedArtifactRef.casRef,
    ...(probed.renderedArtifactRef.note !== undefined
      ? { note: probed.renderedArtifactRef.note }
      : {}),
  };
  const container: ContainerMeasurementFacts = {
    width: probed.facts.width,
    height: probed.facts.height,
    frameRate: probed.facts.frameRate,
    frameCount: probed.facts.frameCount,
    durationSeconds: probed.facts.durationSeconds,
    videoCodec: probed.facts.video.codec,
    audioTrackCount: probed.facts.audioTracks.length,
    sizeBytes: probed.facts.integrity.sizeBytes,
    contentHash: probed.facts.integrity.contentHash,
  };

  // -- frame facts: kinocut frame extraction + in-process PNG decode (FP13)
  //
  // FP51-FIX-01 part B: a frame-level measurement failure (for example the
  // 600-frame decode budget) makes ONLY the frames unavailable. The container
  // and audio facts already measured above are kept, and the frame-fed checks
  // degrade to `n/a` with this structured reason instead of discarding every
  // fact (or reporting an empty artifact identity).
  let frames: FrameMeasurementFacts | null = null;
  let frameUnavailableReason: string | null = null;
  try {
    frames = await produceFrameFacts(
      request,
      transport,
      probed.facts.frameCount,
      fps,
      maxFrames,
      timeoutMs,
    );
  } catch (error) {
    if (!(error instanceof MeasurementProducerError)) {
      throw error;
    }
    frames = null;
    frameUnavailableReason = `${error.code}: ${error.message}`;
  }

  // -- audio facts: kinocut mix/measure reads (FP24)
  const audio = await produceAudioFacts(request, transport, timeoutMs);

  // -- reading-time inputs: host layout boxes (deterministic on fixed text)
  const readingTime = produceReadingTime(request, fps);

  return Object.freeze({
    artifact: Object.freeze({
      casRef: probed.renderedArtifactRef.casRef,
      path: request.artifactPath,
      sizeBytes: probed.facts.integrity.sizeBytes,
    }),
    evidenceRef: Object.freeze(evidenceRef),
    container: Object.freeze(container),
    frames,
    frameUnavailableReason,
    readingTime,
    audio,
  });
}

/**
 * Measure the audio facts of the artifact through kinocut (FP24).
 *
 * The raw readings come from `@motion/export-ffmpeg`'s `probeAudioFacts` (kinocut
 * only, I-13). The single derived fact is the clip flag, a deterministic
 * projection of the measured peak level under the fixed rule constant
 * {@link AUDIO_CLIPPING_CEILING_DBFS} (never a model-set threshold, AI-20).
 * A kinocut audio read that cannot be reached fails closed.
 */
async function produceAudioFacts(
  request: MeasurementRequest,
  transport: KinocutTransport,
  timeoutMs: number,
): Promise<AudioMeasurementFacts> {
  let raw: KinocutAudioFacts;
  try {
    raw = await probeAudioFacts(request.artifactPath, { transport, timeoutMs });
  } catch (error) {
    throw asProducerError(
      "AUDIO_MEASUREMENT_FAILED",
      `audio measurement failed for ${request.artifactPath}`,
      error,
    );
  }

  const silenceRanges: readonly TimeSegment[] = raw.silenceRanges.map((range) => ({
    startSeconds: range.startSeconds,
    endSeconds: range.endSeconds,
  }));

  const avSyncMs =
    raw.videoDurationSeconds !== null && raw.audioDurationSeconds !== null
      ? (raw.audioDurationSeconds - raw.videoDurationSeconds) * 1000
      : null;

  const clipping = raw.maxPeakLevelDb !== null && raw.maxPeakLevelDb >= AUDIO_CLIPPING_CEILING_DBFS;

  return Object.freeze({
    audioTrackCount: raw.audioTrackCount,
    loudnessLufs: raw.loudnessLufs,
    truePeakDbtp: raw.truePeakDbtp,
    maxPeakLevelDb: raw.maxPeakLevelDb,
    clipping,
    clippingCeilingDbfs: AUDIO_CLIPPING_CEILING_DBFS,
    silenceRanges: Object.freeze(silenceRanges),
    videoDurationSeconds: raw.videoDurationSeconds,
    audioDurationSeconds: raw.audioDurationSeconds,
    avSyncMs,
    loudnessMode: raw.audioTrackCount > 0 ? "measured" : "none",
  });
}

async function produceFrameFacts(
  request: MeasurementRequest,
  transport: KinocutTransport,
  frameCount: number,
  fps: number,
  maxFrames: number,
  timeoutMs: number,
): Promise<FrameMeasurementFacts | null> {
  if (frameCount <= 0) {
    return null;
  }
  if (frameCount > maxFrames) {
    throw new MeasurementProducerError(
      "FRAME_COUNT_OVER_LIMIT",
      `frame-level measurement refused: artifact has ${frameCount} frames, over the ${maxFrames}-frame producer ceiling (I-4)`,
    );
  }

  const indexes = Array.from({ length: frameCount }, (_value, index) => index);
  let extraction;
  try {
    extraction = await extractFrames(
      {
        artifactPath: request.artifactPath,
        fps,
        frameCount,
        indexes,
        outputDir: `${request.workDirectory}/frames`,
        allowedRoots: request.allowedRoots,
        timeoutMs,
      },
      { transport },
    );
  } catch (error) {
    throw asProducerError(
      "FRAME_EXTRACTION_FAILED",
      `frame extraction failed for ${request.artifactPath}`,
      error,
    );
  }

  const byIndex = new Map(extraction.frames.map((frame) => [frame.index, frame] as const));
  const measured: MeasuredFrame[] = [];
  const qaGrids: Uint8Array[] = [];
  for (const index of indexes) {
    const frame = byIndex.get(index);
    if (frame === undefined) {
      throw new MeasurementProducerError(
        "FRAME_EXTRACTION_FAILED",
        `kinocut returned no frame for index ${index} of ${request.artifactPath}`,
      );
    }
    let luma: number;
    try {
      const decoded = decodePng(readFileSync(frame.path));
      luma = meanFrameLuminance(decoded.rgba);
      qaGrids.push(downsampleGrayscale96x54(decoded.rgba, decoded.width, decoded.height));
    } catch (error) {
      throw asProducerError(
        "FRAME_EXTRACTION_FAILED",
        `the decoded frame ${frame.path} could not be measured`,
        error,
      );
    }
    measured.push({ luma, hash: frame.sha256 });
  }

  const analysis = analyzeMeasuredFrames(measured, request.frameRate);
  const visualQa = analyzeMotionQaGrids(qaGrids, request.frameRate);
  const repairHints = buildVisualQaRepairHints({ motion: visualQa });
  return Object.freeze({
    frameRate: request.frameRate,
    frameCount,
    lumaSeries: analysis.lumaSeries,
    frameHashes: analysis.frameHashes,
    blackSpans: analysis.blackSpans,
    duplicateSpans: analysis.duplicateSpans,
    flashEvents: analysis.flashEvents,
    flashRatePerSecond: analysis.flashRatePerSecond,
    lumaSpread: analysis.lumaSpread,
    visualQa,
    repairHints,
  });
}

function produceReadingTime(request: MeasurementRequest, fps: number): ReadingTimeInputs | null {
  const boxes = request.readingTimeBoxes;
  if (boxes === undefined || boxes.length === 0) {
    return null;
  }
  const layoutBoxes = exportReadingTimeLayoutBoxes(boxes);
  const report = deriveReadingTime(layoutBoxes, { fps });
  return Object.freeze({ boxes: Object.freeze([...boxes]), report });
}
