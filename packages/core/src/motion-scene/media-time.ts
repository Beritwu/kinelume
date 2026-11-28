import type { SceneMediaSource } from "./types.js";

export const MEDIA_TICKS_PER_FRAME = 1000;

export function mediaDuration(
  source: Pick<SceneMediaSource, "sourceIn" | "sourceOut" | "rateMilli">,
): number {
  return Math.ceil((source.sourceOut - source.sourceIn) / source.rateMilli);
}

/** Shared by split/trim, Studio playback, audio sampling and the production host. */
export function mediaSourceTick(
  source: Pick<SceneMediaSource, "sourceIn" | "rateMilli">,
  localFrame: number,
): number {
  return source.sourceIn + localFrame * source.rateMilli;
}
