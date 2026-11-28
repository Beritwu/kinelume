// Minimal headless-HTML host page for the Canvas still-render adapter (N04-05 §7).
//
// The page exposes two globals consumed over the CDP boundary:
//   - `window.__motionRun(payload)`           : execute a serialized CanvasScene
//                                                against one integer frame.
//   - `window.__motionRandomSequence(seed, n)`: emit the first `n` draws of the
//                                                seeded PRNG, used by the
//                                                cross-check test to prove the
//                                                in-page PRNG is byte-identical
//                                                to N04-02's implementation.
//
// The in-page PRNG is NOT a handwritten re-implementation: it is injected from
// the *actual source* of N04-02's `normalizeSeed` and `createSeededRandom`
// (`Function.prototype.toString()`), so the adapter consumes the N04-02
// reference implementation rather than a drifting copy. The four FNV/mulberry32
// numeric constants the reference implementation closes over are re-declared in
// the injected scope because a function's `toString()` does not capture its
// module-scope bindings.
//
// Frame bytes never cross this module's boundary: the host only returns PNG
// bytes to the already-in-process CDP call (AI-18); the adapter hashes them and
// the caller decides on-disk placement.

import { createSeededRandom, normalizeSeed } from "@motion/browser-runtime/seeded-random";
import type { SceneSourceEntry } from "@motion/core/scene-source";

/** Framing inputs the host page needs to size its canvas element. */
export interface StillHostConfig {
  readonly width: number;
  readonly height: number;
}

/**
 * Build the self-contained HTML document driven by headless Chrome.
 *
 * The document contains no external references (no network, no fonts), so
 * `page.setContent` with `waitUntil: "load"` is deterministic and does not wait
 * on the network. The `<canvas>` is placed at the page origin and sized to the
 * exact output pixel dimensions so the adapter can capture it with a fixed clip.
 *
 * FP10 (ACR-VL-07): `sceneSources` are the reviewed, hash-locked registry entries
 * the page may execute. They are embedded by content address; `__motionRun`
 * resolves the requested address and refuses an unregistered one fail-closed, so
 * no source string outside the registry can ever reach `new Function`.
 */
export function buildStillHostHtml(
  config: StillHostConfig,
  sceneSources: readonly SceneSourceEntry[] = [],
): string {
  const prngSource = buildSeededRandomSource();
  const sourceTable: Record<string, string> = {};
  for (const entry of sceneSources) {
    sourceTable[entry.hash] = entry.source;
  }
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; padding: 0; background: #ffffff; }
      #motion-stage { display: block; width: ${config.width}px; height: ${config.height}px; }
    </style>
  </head>
  <body>
    <canvas id="motion-stage" width="${config.width}" height="${config.height}"></canvas>
    <script>
      ${prngSource}

      window.__motionSceneSources = ${JSON.stringify(sourceTable)};

      window.__motionRun = async function (payload) {
        var canvas = document.getElementById("motion-stage");
        var ctx = canvas.getContext("2d");
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        var random = createSeededRandom(payload.seed);
        var assets = new Map(payload.assets);
        var source = window.__motionSceneSources[payload.sceneSourceHash];
        if (typeof source !== "string") {
          throw new Error("SCENE_SOURCE_NOT_REGISTERED: " + payload.sceneSourceHash);
        }
        var scene = new Function(
          "ctx",
          "t",
          "random",
          "assets",
          "return (" + source + ")(ctx, t, random, assets);",
        );
        await scene(ctx, payload.t, random, assets);
      };

      window.__motionRandomSequence = function (seed, count) {
        var random = createSeededRandom(seed);
        var out = [];
        for (var i = 0; i < count; i += 1) {
          out.push(random.next());
        }
        return out;
      };
    </script>
  </body>
</html>`;
}

/**
 * Assemble the in-page PRNG from N04-02's real implementation source.
 *
 * `normalizeSeed` is a hoisted function declaration and `createSeededRandom` an
 * arrow function; both serialize to plain JS that only reference the four
 * numeric constants declared immediately above them.
 */
export function buildSeededRandomSource(): string {
  return [
    "var FNV_OFFSET_BASIS_32 = 0x811c9dc5;",
    "var FNV_PRIME_32 = 0x01000193;",
    "var MULBERRY32_INCREMENT = 0x6d2b79f5;",
    "var UINT32_RANGE = 4294967296;",
    `var normalizeSeed = ${normalizeSeed.toString()};`,
    `var createSeededRandom = ${createSeededRandom.toString()};`,
  ].join("\n");
}
