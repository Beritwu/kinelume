// N04-02 Seeded Random Contract — reference implementation.
//
// Algorithm: FNV-1a 32-bit string hash to fold the seed into a uint32 state,
// followed by the mulberry32 PRNG. Both are pure integer/float algorithms with no
// external entropy source, no platform-specific APIs, and no dependency on
// Node.js `crypto` — satisfying the N04-02 §8 constraint that the contract be
// purely algorithmic and cross-platform reproducible.
//
// This reference implementation is provided so Canvas adapters (N04-05/N04-06)
// and other renderers reuse one PRNG instead of each rolling its own.

import type { SeededRandom, SeededRandomFactory } from "./contract.js";

const FNV_OFFSET_BASIS_32 = 0x811c9dc5;
const FNV_PRIME_32 = 0x01000193;
const MULBERRY32_INCREMENT = 0x6d2b79f5;
const UINT32_RANGE = 4294967296;

/**
 * Fold an arbitrary seed into an unsigned 32-bit integer using FNV-1a.
 *
 * Strings are hashed by UTF-16 code unit; numbers are hashed via their base-10
 * string form (`String(seed)`), so a numeric seed and its string spelling map to
 * the same state. This keeps the contract's `string | number` seed domain
 * deterministic and platform-independent.
 */
export function normalizeSeed(seed: string | number): number {
  const text = typeof seed === "number" ? String(seed) : seed;
  let hash = FNV_OFFSET_BASIS_32;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, FNV_PRIME_32);
  }
  return hash >>> 0;
}

/**
 * Create a {@link SeededRandom} backed by the mulberry32 algorithm.
 *
 * Conforms to {@link SeededRandomFactory}. `next()` returns a value in `[0, 1)`;
 * `nextInt(min, max)` returns an integer in the closed interval `[min, max]`.
 */
export const createSeededRandom: SeededRandomFactory = (seed) => {
  let state = normalizeSeed(seed);

  const next = (): number => {
    state = (state + MULBERRY32_INCREMENT) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / UINT32_RANGE;
  };

  const rng: SeededRandom = {
    seed,
    next,
    nextInt(min: number, max: number): number {
      if (!Number.isInteger(min) || !Number.isInteger(max)) {
        throw new RangeError(
          `SeededRandom.nextInt requires integer bounds, received min=${min}, max=${max}`,
        );
      }
      if (max < min) {
        throw new RangeError(
          `SeededRandom.nextInt requires min <= max, received min=${min}, max=${max}`,
        );
      }
      return min + Math.floor(next() * (max - min + 1));
    },
  };

  return rng;
};
