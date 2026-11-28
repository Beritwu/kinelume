// FP49-production-audio-caption-wiring — the pure narration derivation
// (ACR-FACTORY-FP49-001 §6 item 2; node §6 item 4).
//
// `deriveNarrationDelivery` is a PURE function: no I/O, no clock, no RNG. Given
// the resolved, measured narration segments of one revision plus the delivery
// scope, it produces the `AudioDocument` (one `narration` track, one clip per
// segment, gain 1, no fade), the `CaptionTrack` (one cue per segment whose text
// is the declared text and whose window is the declared window — no word timing
// is fabricated because FP34 reports `timing none`) and the per-shot burn-in cue
// lists. Equal inputs yield equal outputs, so the derived documents hash to the
// same CAS refs and repeated exports reuse the same bytes (ACR §6 item 2).
import {
  AUDIO_DOCUMENT_SCHEMA_VERSION,
  CAPTION_TRACK_SCHEMA_VERSION,
  type AudioDocument,
  type CaptionTrack,
} from "@motion/project-store";

import type { CaptionBurnInCue } from "../frame-component/index.js";
import {
  NarrationDeliveryError,
  type DeriveNarrationDeliveryInput,
  type DerivedNarrationDelivery,
  type ResolvedNarrationSegment,
} from "./contract.js";

/** Sort segments by their delivery start frame (stable for equal starts). */
function byStartFrame(
  input: DeriveNarrationDeliveryInput,
): readonly (ResolvedNarrationSegment & { readonly startFrame: number })[] {
  const deliveryStartById = new Map(
    input.shots.map((shot) => [shot.shotId, shot.deliveryStartFrame]),
  );
  return input.segments
    .map((segment) => {
      const deliveryStart = deliveryStartById.get(segment.shotId);
      if (deliveryStart === undefined) {
        throw new NarrationDeliveryError(
          "NARRATION_INVALID_INVOCATION",
          `narration segment targets shot ${JSON.stringify(segment.shotId)} which is not in the delivery`,
        );
      }
      const startFrame =
        input.scope === "project" ? deliveryStart + segment.atFrame : segment.atFrame;
      return { ...segment, startFrame };
    })
    .sort((a, b) => a.startFrame - b.startFrame);
}

/**
 * Derive the AudioDocument, the CaptionTrack and the per-shot burn-in cues of one
 * narration delivery. Throws {@link NarrationDeliveryError} when a measured clip
 * exceeds its declared window (nothing is truncated or time-stretched) or when
 * the segments carry more than one language.
 */
export function deriveNarrationDelivery(
  input: DeriveNarrationDeliveryInput,
): DerivedNarrationDelivery {
  const ordered = byStartFrame(input);

  const languages = new Set(ordered.map((segment) => segment.language));
  if (languages.size > 1) {
    throw new NarrationDeliveryError(
      "NARRATION_INVALID_INVOCATION",
      `the narrated segments carry more than one language (${[...languages].join(", ")}); v1 holds ` +
        "exactly one caption language per delivery.",
    );
  }

  const clips = ordered.map((segment) => {
    if (segment.clipDurationInFrames > segment.windowFrames) {
      throw new NarrationDeliveryError(
        "NARRATION_EXCEEDS_WINDOW",
        `the narration clip of shot ${JSON.stringify(segment.shotId)} measures ` +
          `${segment.clipDurationInFrames} frames, longer than its declared window of ` +
          `${segment.windowFrames}; nothing is truncated or time-stretched.`,
      );
    }
    return {
      sourceRef: segment.audioAssetRef,
      startFrame: segment.startFrame,
      durationInFrames: segment.clipDurationInFrames,
      gain: 1,
    };
  });

  const cues = ordered.map((segment) => {
    const startFrame = segment.startFrame;
    const endFrame = startFrame + segment.windowFrames;
    if (endFrame > input.durationInFrames) {
      throw new NarrationDeliveryError(
        "NARRATION_WINDOW_OUTSIDE_SHOT",
        `the caption window [${startFrame}, ${endFrame}) of shot ${JSON.stringify(segment.shotId)} ` +
          `ends beyond the delivered duration ${input.durationInFrames}.`,
      );
    }
    return { startFrame, endFrame, text: segment.text };
  });

  const burnInCuesByShot = new Map<string, CaptionBurnInCue[]>();
  for (const segment of ordered) {
    const cues = burnInCuesByShot.get(segment.shotId) ?? [];
    // Burn-in cues are shot-relative (they are mounted inside the shot's own
    // render), independent of the delivery scope.
    cues.push({
      startFrame: segment.atFrame,
      endFrame: segment.atFrame + segment.windowFrames,
      text: segment.text,
    });
    burnInCuesByShot.set(segment.shotId, cues);
  }
  for (const cues of burnInCuesByShot.values()) {
    cues.sort((a, b) => a.startFrame - b.startFrame);
  }

  const audioDocument: AudioDocument =
    clips.length === 0
      ? { schemaVersion: AUDIO_DOCUMENT_SCHEMA_VERSION, tracks: [] }
      : {
          schemaVersion: AUDIO_DOCUMENT_SCHEMA_VERSION,
          tracks: [{ id: "narration", kind: "narration", clips }],
        };

  const captionTrack: CaptionTrack = {
    schemaVersion: CAPTION_TRACK_SCHEMA_VERSION,
    language: ordered[0]?.language ?? "zh",
    cues,
  };

  return { audioDocument, captionTrack, burnInCuesByShot };
}
