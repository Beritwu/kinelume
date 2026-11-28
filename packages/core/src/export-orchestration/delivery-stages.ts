// FP49-production-audio-caption-wiring — the SHARED audio mix+mux and caption
// sidecar delivery stages (ACR-FACTORY-FP49-001 §6 item 5; node §6 item 6).
//
// These stages were first written inline in `orchestrate.ts` (FP24/FP25). FP49
// EXTRACTS them (not copies) into this ONE module so the single-shot atomic
// export AND the project-level assembly (`sequence/assemble.ts`) run the SAME
// implementation — the carry-through ACR-FACTORY-FP25-001 §7 anticipated for the
// project level. The stages never spawn FFmpeg; every media operation goes
// through the injected kinocut-only seams (I-13).
import { existsSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";

import {
  CaptionTrackError,
  assertCaptionTrack,
  serializeCaptionSidecar,
  type CaptionSidecarFormat,
} from "@motion/project-store";

import type {
  AudioDeliveryRequest,
  AudioMixMuxInvoker,
  AudioMixInvokerResult,
  CaptionDeliveryRequest,
  ExportInvokerOptions,
  ExportReceiptAudio,
  ExportReceiptCaptions,
} from "./contract.js";
import { sha256OfFile } from "./receipt.js";

/** Best-effort removal of a transient file; never throws. */
function tryUnlink(path: string): void {
  try {
    if (existsSync(path)) {
      unlinkSync(path);
    }
  } catch {
    // best-effort cleanup only
  }
}

/** A shared delivery-stage failure (mapped to an export failure by the caller). */
export interface DeliveryStageFailure {
  readonly ok: false;
  readonly reason: string;
  readonly message: string;
}

/** Input of {@link runAudioStage}. */
export interface AudioStageInput {
  readonly audio: AudioDeliveryRequest;
  readonly mixAndMuxInvoker?: AudioMixMuxInvoker;
  /** The video-only artifact the audio is muxed into. */
  readonly producedPath: string;
  readonly producedHash: string;
  readonly producedDuration: number | null;
  readonly producedProbe: string;
  readonly tempDir: string;
  readonly tempOutput: string;
  readonly format: string;
  readonly invokerOptions: ExportInvokerOptions;
}

/** Result of a successful audio stage. */
export interface AudioStageSuccess {
  readonly ok: true;
  readonly deliveredPath: string;
  readonly deliveredHash: string;
  readonly deliveredDuration: number | null;
  readonly receipt: ExportReceiptAudio;
}

/**
 * Run the FP24 audio mix+mux stage: mix the declared tracks through the injected
 * seam, prove the mixed artifact carries an audio stream (fail closed with
 * `EXPORT_AUDIO_STREAM_MISSING` otherwise) and return the delivered artifact +
 * the additive receipt block. On any failure the transient files are removed and
 * a {@link DeliveryStageFailure} is returned; nothing is published.
 */
export async function runAudioStage(
  input: AudioStageInput,
): Promise<AudioStageSuccess | DeliveryStageFailure> {
  const audio = input.audio;
  const invoker = input.mixAndMuxInvoker;
  const cleanup = (): void => {
    tryUnlink(input.producedPath);
    tryUnlink(input.tempOutput);
  };
  if (invoker === undefined) {
    cleanup();
    return {
      ok: false,
      reason: "EXPORT_AUDIO_FAILED",
      message: "audio was declared but no mix+mux invoker was supplied; refusing to deliver silently video-only",
    };
  }
  if (audio.tracks.length === 0) {
    cleanup();
    return {
      ok: false,
      reason: "EXPORT_AUDIO_FAILED",
      message: "audio was declared but the request carries no tracks; refusing to deliver silently video-only",
    };
  }
  const mixedTemp = join(input.tempDir, `${input.producedProbe}-mixed.${input.format}`);
  let mixed: AudioMixInvokerResult;
  try {
    mixed = await invoker(
      {
        videoPath: input.producedPath,
        tracks: audio.tracks,
        outputPath: mixedTemp,
        keepSourceAudio: audio.keepSourceAudio === true,
        ...(audio.audioBitrate !== undefined ? { audioBitrate: audio.audioBitrate } : {}),
      },
      input.invokerOptions,
    );
  } catch (error) {
    tryUnlink(mixedTemp);
    cleanup();
    const code = (error as { code?: unknown })?.code;
    return {
      ok: false,
      reason: code === "AUDIO_STREAM_MISSING" ? "EXPORT_AUDIO_STREAM_MISSING" : "EXPORT_AUDIO_FAILED",
      message: `the audio mix+mux stage failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (mixed.outputAudioTrackCount === 0) {
    tryUnlink(mixedTemp);
    cleanup();
    return {
      ok: false,
      reason: "EXPORT_AUDIO_STREAM_MISSING",
      message:
        `audio was declared (${audio.tracks.length} track(s)) but the mixed artifact carries no ` +
        "audio stream; failing closed (ACR-FACTORY-FP24-001 §6 item 4).",
    };
  }
  if (!existsSync(mixed.output.path) || sha256OfFile(mixed.output.path) !== mixed.output.contentHash) {
    tryUnlink(mixed.output.path);
    cleanup();
    return {
      ok: false,
      reason: "EXPORT_AUDIO_FAILED",
      message: "the audio mix+mux stage reported success but its artifact is missing or its hash mismatched",
    };
  }
  // The video-only intermediate is superseded by the mixed artifact.
  tryUnlink(input.producedPath);
  return {
    ok: true,
    deliveredPath: mixed.output.path,
    deliveredHash: mixed.output.contentHash,
    deliveredDuration: mixed.output.durationSeconds,
    receipt: {
      audioDocumentRef: audio.audioDocumentRef,
      audioInputs: mixed.audioInputs.map((entry) => ({
        casRef: entry.casRef,
        startSeconds: entry.startSeconds,
        gain: entry.gain,
        fadeInSeconds: entry.fadeInSeconds,
        fadeOutSeconds: entry.fadeOutSeconds,
      })),
      muxSettings: mixed.muxSettings,
      outputAudioTrackCount: mixed.outputAudioTrackCount,
      kinocutVersion: mixed.kinocutVersion,
    },
  };
}

/** The planned caption sidecar delivery (validated, serialized, not yet published). */
export interface CaptionStagePlan {
  readonly trackRef: string;
  readonly ref: string;
  readonly format: CaptionSidecarFormat;
  readonly bytes: Uint8Array;
  readonly language: string;
  readonly cueCount: number;
  readonly fps: number;
  readonly targetPath: string;
}

/** Input of {@link planCaptionStage}. */
export interface CaptionStageInput {
  readonly captions: CaptionDeliveryRequest;
  /** `putCaptionSidecar` writer (the ONE shared FP02 CAS byte writer). */
  readonly writeSidecar: (bytes: Uint8Array) => { readonly ref: string };
  readonly durationInFrames: number;
  readonly fps: number;
  readonly finalArtifactDirectory: string;
}

/**
 * Plan the FP25 caption sidecar stage: validate the track against the delivered
 * duration, serialize it to the requested SRT/WebVTT and write the bytes through
 * the shared CAS byte writer. It computes the content-addressed sidecar path but
 * writes no delivery file (the caller publishes it atomically with the video).
 * A missing/empty/out-of-range track fails closed (`EXPORT_CAPTIONS_*`).
 */
export function planCaptionStage(
  input: CaptionStageInput,
): { readonly ok: true; readonly plan: CaptionStagePlan } | DeliveryStageFailure {
  const captions = input.captions;
  const cueCount = captions.track.cues.length;
  if (cueCount === 0) {
    return {
      ok: false,
      reason: "EXPORT_CAPTIONS_MISSING",
      message:
        "captions were declared but the track carries no cue; refusing to deliver declared " +
        "captions with nothing to show (ACR-FACTORY-FP25-001 §6.4).",
    };
  }
  try {
    assertCaptionTrack(captions.track, { durationInFrames: input.durationInFrames });
  } catch (error) {
    const reason =
      error instanceof CaptionTrackError && error.code === "empty-cue-text"
        ? "EXPORT_CAPTIONS_MISSING"
        : "EXPORT_CAPTIONS_OUT_OF_RANGE";
    return {
      ok: false,
      reason,
      message: `declared captions are not deliverable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const sidecarText = serializeCaptionSidecar(captions.track, {
    fps: input.fps,
    format: captions.format,
  });
  const sidecarBytes = new TextEncoder().encode(sidecarText);
  let sidecarRef: string;
  try {
    sidecarRef = input.writeSidecar(sidecarBytes).ref;
  } catch (error) {
    return {
      ok: false,
      reason: "EXPORT_CAPTIONS_FAILED",
      message: `failed to write the caption sidecar through the shared byte writer: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  const extension = captions.format === "srt" ? "srt" : "vtt";
  return {
    ok: true,
    plan: {
      trackRef: captions.captionTrackRef,
      ref: sidecarRef,
      format: captions.format,
      bytes: sidecarBytes,
      language: captions.track.language,
      cueCount,
      fps: input.fps,
      targetPath: join(
        input.finalArtifactDirectory,
        `${sidecarRef.slice("sha256:".length)}.${extension}`,
      ),
    },
  };
}

/**
 * Publish a planned sidecar atomically: rename a temp file into the
 * content-addressed destination (or verify an existing identical one). Throws on
 * an unwritable/occupied/mismatched destination; the caller compensates.
 */
export function publishCaptionSidecar(plan: CaptionStagePlan): { readonly createdPath: string | null } {
  let createdPath: string | null = null;
  if (existsSync(plan.targetPath)) {
    if (sha256OfFile(plan.targetPath) !== plan.ref) {
      throw new Error(`content-addressed sidecar destination ${plan.targetPath} holds different content`);
    }
  } else {
    const tempSidecar = join(
      dirname(plan.targetPath),
      `.tmp-sidecar-${process.pid}-${Date.now()}`,
    );
    writeFileSync(tempSidecar, plan.bytes);
    renameSync(tempSidecar, plan.targetPath);
    createdPath = plan.targetPath;
  }
  if (sha256OfFile(plan.targetPath) !== plan.ref) {
    throw new Error("published sidecar content hash does not match its content address");
  }
  return { createdPath };
}

/** Shape the additive receipt caption block from a plan. */
export function captionReceiptFromPlan(plan: CaptionStagePlan): ExportReceiptCaptions {
  return {
    captionTrackRef: plan.trackRef,
    captionSidecarRef: plan.ref,
    format: plan.format,
    language: plan.language,
    cueCount: plan.cueCount,
    fps: plan.fps,
  };
}
