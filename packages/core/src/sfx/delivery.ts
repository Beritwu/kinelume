// Stage 4 Production Wiring — Procedural SFX Audio Delivery Bridge.
//
// Derives frame-accurate SFX cues from Shot invocations (`content.code`,
// `content.terminal`, `transition`, `vcg.character.rig`, `transitionOut`),
// synthesizes a deterministic 48 kHz 16-bit PCM WAV via `renderSfxCueTrackWav`,
// stores it in CAS (`putEditedWave`), and merges it into the canonical
// `AudioDeliveryRequest` + `AudioDocument` so both single-shot exports and
// project-level sequence assembly mix+mux SFX through Kinocut (I-13).

import { join } from "node:path";

import {
  createCasByteStore,
  putAudioDocument,
  putEditedWave,
  type AudioDocument,
  type ProjectStoreConnection,
} from "@motion/project-store";

import type { ShotEntity } from "../commands/types.js";
import type { AudioDeliveryRequest, AudioDeliveryTrack } from "../export-orchestration/contract.js";
import {
  deriveCodeWalkthroughSfxCues,
  renderSfxCueTrackWav,
  type SfxCue,
} from "./procedural-sfx.js";

/** Return true when a shot contains visual events that warrant procedural SFX cues. */
export function shotHasProceduralSfx(shot: ShotEntity): boolean {
  if (shot.transitionOut !== undefined) {
    return true;
  }
  return (shot.capability ?? []).some(
    (inv) =>
      inv.capabilityId === "content.code" ||
      inv.capabilityId === "content.terminal" ||
      inv.capabilityId === "vcg.character.rig" ||
      inv.capabilityId === "transition",
  );
}

/**
 * Deterministically derive frame-accurate procedural SFX cues across one or
 * more shots on a delivery timeline.
 */
export function deriveTimelineSfxCues(
  shots: readonly ShotEntity[],
  offsets: ReadonlyMap<string, number>,
  fps: number,
): readonly SfxCue[] {
  const cues: SfxCue[] = [];
  for (let shotIndex = 0; shotIndex < shots.length; shotIndex += 1) {
    const shot = shots[shotIndex]!;
    const offset = offsets.get(shot.id) ?? 0;
    const durationFrames = Math.max(1, shot.time.durationInFrames);

    for (const inv of shot.capability ?? []) {
      const params = (inv.params ?? {}) as Record<string, unknown>;
      if (inv.capabilityId === "content.code") {
        const code =
          typeof params["source"] === "string"
            ? params["source"]
            : typeof params["code"] === "string"
              ? params["code"]
              : "";
        const steps = Array.isArray(params["steps"]) ? params["steps"] : [];
        const hasCallout = params["callout"] !== undefined && params["callout"] !== null;
        const typingRate =
          typeof params["typingRate"] === "number" && params["typingRate"] > 0
            ? params["typingRate"]
            : 2;
        const transitionFrames: number[] = [];
        if (steps.length > 1) {
          const stepLen = Math.max(1, Math.floor(durationFrames / steps.length));
          for (let s = 1; s < steps.length; s += 1) {
            transitionFrames.push(s * stepLen);
          }
        }
        if (shot.transitionOut !== undefined) {
          transitionFrames.push(
            Math.max(0, durationFrames - Math.max(6, shot.transitionOut.overlapFrames)),
          );
        }
        const highlightFrames = hasCallout
          ? [Math.min(durationFrames - 10, Math.round(fps * 1.1))]
          : [];
        const codeCues = deriveCodeWalkthroughSfxCues({
          typingStartFrame: 4,
          typingChars: Math.max(12, Math.min(code.length || 60, 140)),
          typingRate,
          transitionFrames,
          highlightFrames,
        });
        for (const cue of codeCues) {
          cues.push({
            ...cue,
            atFrame: offset + cue.atFrame,
            seed: (cue.seed ?? 1) + shotIndex * 97,
          });
        }
      } else if (inv.capabilityId === "content.terminal") {
        // Mechanical typing burst + Enter click + completion chime
        const burstCount = Math.min(10, Math.max(4, Math.floor(durationFrames / 12)));
        for (let i = 0; i < burstCount; i += 1) {
          cues.push({
            kind: "keystroke",
            atFrame: offset + 4 + i * 3,
            gain: 0.32,
            seed: 400 + shotIndex * 31 + i,
          });
        }
        cues.push({
          kind: "click",
          atFrame: offset + Math.min(durationFrames - 8, 4 + burstCount * 3 + 3),
          gain: 0.55,
          seed: 500 + shotIndex,
        });
        cues.push({
          kind: "chime",
          atFrame: offset + Math.min(durationFrames - 6, Math.round(durationFrames * 0.62)),
          gain: 0.45,
          seed: 600 + shotIndex,
        });
      } else if (inv.capabilityId === "vcg.character.rig") {
        cues.push({
          kind: "chime",
          atFrame: offset + Math.min(durationFrames - 1, 4),
          gain: 0.35,
          seed: 700 + shotIndex,
        });
      } else if (inv.capabilityId === "transition") {
        cues.push({
          kind: "whoosh",
          atFrame: offset + Math.min(durationFrames - 1, 2),
          gain: 0.58,
          seed: 800 + shotIndex,
        });
      }
    }

    if (
      shot.transitionOut !== undefined &&
      !(shot.capability ?? []).some((inv) => inv.capabilityId === "content.code")
    ) {
      const transitionStart = Math.max(
        0,
        durationFrames - Math.max(6, shot.transitionOut.overlapFrames),
      );
      cues.push({
        kind: "whoosh",
        atFrame: offset + transitionStart,
        gain: 0.58,
        seed: 900 + shotIndex,
      });
    }
  }
  return Object.freeze(cues);
}

/**
 * Synthesize a deterministic 48 kHz PCM16 procedural SFX WAV into CAS and merge
 * it with any existing `base` audio delivery (narration / studio audio clips).
 * Returns `null` when no shot warrants procedural SFX cues.
 */
export function prepareProceduralSfxAudio(
  connection: ProjectStoreConnection,
  casRoot: string,
  projectId: string,
  shots: readonly ShotEntity[],
  offsets: ReadonlyMap<string, number>,
  durationFrames: number,
  fps: number,
  base?: AudioDeliveryRequest,
): AudioDeliveryRequest | null {
  const cues = deriveTimelineSfxCues(shots, offsets, fps);
  if (cues.length === 0) {
    return null;
  }
  const rendered = renderSfxCueTrackWav({
    cues,
    durationFrames: Math.max(1, durationFrames),
    fps,
    sampleRate: 48_000,
  });
  const record = putEditedWave(connection, casRoot, Buffer.from(rendered.wavBytes));
  const sfxTrack: AudioDeliveryTrack = {
    casRef: record.contentHash,
    path: join(casRoot, record.fsRelativePath),
    startSeconds: 0,
    gain: 0.8,
  };
  const store = createCasByteStore(connection, casRoot);
  const previousTracks =
    base === undefined
      ? []
      : (
          JSON.parse(
            Buffer.from(store.readObject(base.audioDocumentRef)).toString("utf8"),
          ) as AudioDocument
        ).tracks;
  const document: AudioDocument = {
    schemaVersion: "0.1",
    tracks: [
      ...previousTracks,
      {
        id: "procedural-sfx",
        kind: "effect",
        clips: [
          {
            sourceRef: record.contentHash,
            startFrame: 0,
            durationInFrames: Math.max(1, durationFrames),
            gain: 0.8,
          },
        ],
      },
    ],
  };
  return {
    audioDocumentRef: putAudioDocument(connection, casRoot, { projectId, document }).ref,
    tracks: [...(base?.tracks ?? []), sfxTrack],
    keepSourceAudio: base?.keepSourceAudio ?? false,
    ...(base?.audioBitrate !== undefined ? { audioBitrate: base.audioBitrate } : {}),
  };
}
