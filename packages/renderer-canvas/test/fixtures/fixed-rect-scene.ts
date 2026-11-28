// N04-08 browser-runtime-test-harness — shared deterministic scene fixture.
//
// Source of truth:
//   - docs/construction/N04-browser-runtime/N04-08-browser-runtime-test-harness.md
//     §6.1 (a reusable, self-contained deterministic test scene) and §9 (the
//     fixture is intended to be reusable by N05 series nodes).
//
// `fixedRectScene` is a pure function of `(ctx, t, random)` only: it reads no
// external mutable state, loads no asset and touches no network. Its output is
// therefore fully determined by the frame-derived `t` (N04-01) and the explicit
// seed's PRNG draws (N04-02), which is exactly what an end-to-end determinism
// regression test needs to exercise.
//
// The scene is serialized into the headless page with
// `Function.prototype.toString()` (N04-05 §6.1), so it MUST NOT close over any
// module-scope binding: all constants below are declared inside the function
// body. `N04_E2E_CONFIG` / `N04_E2E_SEED` themselves are passed by the adapter
// as explicit inputs, never captured by the scene.

import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";

import { registerCanvasScene } from "../../src/scene-source-gate.js";

/** Fixed framing inputs shared by every N04-08 deterministic scenario. */
export const N04_E2E_CONFIG: FrameClockConfig = {
  fps: 30,
  durationInFrames: 60,
  width: 64,
  height: 48,
};

/** Fixed PRNG seed shared by every N04-08 deterministic scenario. */
export const N04_E2E_SEED = "n04-08-golden-seed";

/** The single integer frame whose still render is pinned to a golden hash. */
export const N04_E2E_STILL_FRAME = 7;

/** The half-open frame interval whose range render is pinned to golden hashes. */
export const N04_E2E_RANGE = { startFrame: 0, endFrame: 6 } as const;

/**
 * A self-contained deterministic Canvas scene.
 *
 * A blue rect's position is a function of both `t` (integer frame / fps) and the
 * first seeded PRNG draw, so distinct frames are pixel-distinguishable while the
 * same `(frame, seed)` reproduces byte-identical output. A static orange rect
 * keeps the scene from collapsing to a single moving element.
 */
export const fixedRectScene = registerCanvasScene((ctx, t, random) => {
  const jitter = Math.round(random.next() * 12);
  const x = Math.round(t * 120) % 40;
  ctx.fillStyle = "#224488";
  ctx.fillRect(4 + x, 6 + jitter, 18, 14);
  ctx.fillStyle = "#c04020";
  ctx.fillRect(44, 30, 12, 10);
});
