// M1-01 Native Chrome CDP Renderer — native React frame clock.
//
// This is the renderer-neutral React binding for the N04-01 frame contract. It
// has NO dependency on any third-party video framework: the context value is a
// pure `{ frame, config, seed }` snapshot, and the PRNG is the N04-02
// `createSeededRandom` implementation from `@motion/browser-runtime`.
//
// Determinism note (M1-01 A05): a seek re-renders with a new `frame` and resets
// the PRNG to a sequence derived from `(seed, frame)`. Because the sequence is
// a pure function of the frame — never of the previously seeked frame — scene
// output is independent of seek ORDER. Rendering `[0, 17, 45]` and `[45, 0, 17]`
// therefore produces byte-identical frames.

import { createContext, createElement, useContext, type ReactElement, type ReactNode } from "react";

import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import { createSeededRandom, type SeededRandom } from "@motion/browser-runtime/seeded-random";

/** The seed domain reused verbatim from N04-02 (`SeededRandom["seed"]`). */
export type FrameClockSeed = SeededRandom["seed"];

/** The value shared through {@link FrameClockContext}. */
export interface FrameClockValue {
  /** Fixed framing configuration (N04-01). */
  readonly config: FrameClockConfig;
  /** The exact frame currently being rendered. */
  readonly frame: number;
  /** The explicit PRNG seed of the render. */
  readonly seed: FrameClockSeed;
  /** A fresh, frame-stable PRNG instance derived from `(seed, frame)`. */
  readonly random: SeededRandom;
}

const FrameClockContext = createContext<FrameClockValue | null>(null);

/** Props for {@link FrameClockProvider}. */
export interface FrameClockProviderProps {
  readonly config: FrameClockConfig;
  readonly frame: number;
  readonly seed: FrameClockSeed;
  readonly children?: ReactNode;
}

/**
 * Derive the PRNG seed for one exact frame.
 *
 * The composite is stable across processes (plain string concatenation) and
 * encodes both the explicit seed and the frame, so each frame gets a different
 * but reproducible stream while seeking remains order-independent.
 */
export function deriveFrameSeed(seed: FrameClockSeed, frame: number): string {
  return `${String(seed)}#${frame}`;
}

/**
 * Provide the current frame, config and seeded PRNG to a scene tree.
 *
 * Rendering the same `(config, frame, seed)` always yields the same context
 * value; the host harness calls `seek` with a new `frame` to drive animation.
 */
export function FrameClockProvider({
  config,
  frame,
  seed,
  children,
}: FrameClockProviderProps): ReactElement {
  const { fps, durationInFrames, width, height } = config;
  // Constructed fresh on EVERY render, deliberately NOT memoized. A
  // `SeededRandom` instance is mutable: memoizing it would reuse an already
  // advanced stream whenever React re-renders the same `(seed, frame)` (e.g.
  // StrictMode double-render, a parent state update, or a warm-up seek back to
  // the mount frame). A fresh instance guarantees the same `(seed, frame)`
  // always starts at PRNG step 0, so scene output is a pure function of the
  // frame and never of render/seek history.
  const random = createSeededRandom(deriveFrameSeed(seed, frame));
  const value: FrameClockValue = {
    config: { fps, durationInFrames, width, height },
    frame,
    seed,
    random,
  };
  return createElement(FrameClockContext.Provider, { value }, children);
}

/** Read the full frame-clock value; throws outside a {@link FrameClockProvider}. */
export function useFrameClock(): FrameClockValue {
  const value = useContext(FrameClockContext);
  if (value === null) {
    throw new Error("useFrameClock() must be used inside a <FrameClockProvider>");
  }
  return value;
}

/** The exact integer frame currently being rendered. */
export function useCurrentFrame(): number {
  return useFrameClock().frame;
}

/** The fixed `{ fps, durationInFrames, width, height }` framing configuration. */
export function useVideoConfig(): FrameClockConfig {
  return useFrameClock().config;
}

/** The frame-stable seeded PRNG (`Math.random()` is forbidden on this path). */
export function useSeededRandom(): SeededRandom {
  return useFrameClock().random;
}
