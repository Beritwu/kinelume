// FP09-single-remotion-host — deterministic seeded RNG for the FrameComponent
// contract (ACR-FACTORY-C-HOST-001 §6 item 1).
//
// Components may not use `Math.random` (that would make a frame a function of
// process state, not of the seed). The host constructs this generator from the
// integer render seed; the same seed always yields the same stream, so a
// component that draws only from here is reproducible frame-for-frame.
import type { FrameComponentRng } from "./contract.js";

/**
 * Mulberry32: a small, well-known 32-bit PRNG. Deterministic and dependency
 * free; it is NOT cryptographic and is used only for deterministic visual
 * variation. The host is the sole owner of the seed.
 */
export function createSeededRng(seed: number): FrameComponentRng {
  if (!Number.isInteger(seed)) {
    throw new TypeError(`the FrameComponent seed must be an integer, got ${JSON.stringify(seed)}.`);
  }
  let state = seed >>> 0;
  return {
    seed,
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
  };
}
