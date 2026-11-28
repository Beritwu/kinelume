// N04-05-FIX-02 — asset resolution must be inside the render wall-clock
// deadline.
//
// Finding (HIGH, from the N04-08 harness static audit at impl a85134e2 by
// GPT-6 Luna): `still-render.ts` awaits `resolveAssetsForFrame` BEFORE creating
// the render deadline. An asset resolver that never settles therefore hangs
// `renderStill` forever, and `renderRange`'s per-frame budget (which delegates
// to `renderStill`) cannot bound it either, so the whole range overruns
// `totalTimeoutMs`. ARCHITECTURE.md §3 I-4 and N04-05 §6.3/§11.4 require the
// render path to return a structured diagnostic on wall-clock expiry rather
// than hang; N04-06 §6.4 requires the range-level budget to mark the
// unrendered frames incomplete.
//
// These tests drive the production control flow through the documented
// `launchBrowser` seam. A never-settling `AssetResolver.resolve` is the only
// injected behavior; the deadline, diagnostics and cleanup are production code.
// The `launchBrowser` spies prove that a still that dies during asset
// resolution never launches a browser.
//
// `SAFE_TEST_TIMEOUT_MS` is the safety net: on the unfixed BASE each case hangs
// and is failed by the test-level timeout, which is the recorded RED signal.

import type { Browser } from "puppeteer";
import { describe, expect, it } from "vitest";

import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import type { AssetReference, AssetResolver } from "@motion/browser-runtime/asset-reference";

import { renderRange, RANGE_RENDER_DIAGNOSTIC_CODES } from "./range-render.js";
import { registerCanvasScene } from "./scene-source-gate.js";
import { renderStill, STILL_RENDER_DIAGNOSTIC_CODES } from "./still-render.js";

const CONFIG: FrameClockConfig = {
  fps: 30,
  durationInFrames: 60,
  width: 64,
  height: 48,
};

// Generous enough that a correct call-level deadline returns far below it,
// while an unbounded BASE call is failed (not hung) by the runner.
const SAFE_TEST_TIMEOUT_MS = 3000;

const ASSET_REFERENCE: AssetReference = {
  contentHash: `sha256:${"a".repeat(64)}`,
  mimeType: "image/png",
  sizeBytes: 4,
};

const scene = registerCanvasScene((ctx, t) => {
  ctx.fillStyle = "#3366cc";
  ctx.fillRect(Math.round(t), 0, 4, 4);
});

function assetsWithNeverSettlingResolver(): {
  assets: ReadonlyMap<string, AssetReference>;
  assetResolver: AssetResolver;
} {
  return {
    assets: new Map<string, AssetReference>([["logo", ASSET_REFERENCE]]),
    // Never resolves and never rejects: a resolver stuck on an unavailable
    // backing store. No timer, so only the render deadline can bound it.
    assetResolver: { resolve: () => new Promise<never>(() => undefined) },
  };
}

describe("N04-05-FIX-02 still: asset resolution is inside the render deadline", () => {
  it("returns a capture timeout diagnostic by the timeoutMs budget without launching a browser", async () => {
    let launchCalls = 0;
    const { assets, assetResolver } = assetsWithNeverSettlingResolver();
    const startedAt = Date.now();

    const result = await renderStill(scene, 0, CONFIG, {
      seed: "fixed-seed",
      assets,
      assetResolver,
      timeoutMs: 100,
      launchBrowser: async () => {
        launchCalls += 1;
        return {} as unknown as Browser;
      },
    });
    const elapsedMs = Date.now() - startedAt;

    const timeout = result.diagnostics.find(
      (diagnostic) => diagnostic.code === STILL_RENDER_DIAGNOSTIC_CODES.TIMEOUT,
    );
    expect(timeout).toBeDefined();
    expect(timeout?.severity).toBe("error");
    expect(timeout?.phase).toBe("capture");
    expect(result.imageBytes.length).toBe(0);
    // The hang was in asset resolution, before any browser existed.
    expect(launchCalls).toBe(0);
    // Returned by the budget, not by the test-level safety timeout.
    expect(elapsedMs).toBeLessThan(2000);
  }, SAFE_TEST_TIMEOUT_MS);
});

describe("N04-06 range: a stuck resolver is charged against the total budget", () => {
  it("bounds the range by totalTimeoutMs and marks the unrendered frames incomplete", async () => {
    let launchCalls = 0;
    const { assets, assetResolver } = assetsWithNeverSettlingResolver();
    const totalTimeoutMs = 300;
    const startedAt = Date.now();

    const result = await renderRange(scene, { startFrame: 0, endFrame: 3 }, CONFIG, {
      seed: "fixed-seed",
      assets,
      assetResolver,
      timeoutMs: 1000,
      totalTimeoutMs,
      launchBrowser: async () => {
        launchCalls += 1;
        return {} as unknown as Browser;
      },
    });
    const elapsedMs = Date.now() - startedAt;

    expect(result.frames.length).toBe(3);
    // No frame reached the browser launch because every attempt stalled in
    // asset resolution.
    expect(launchCalls).toBe(0);

    // Frame 0 was attempted and charged to the range budget.
    expect(
      result.frames[0]!.diagnostics.some(
        (diagnostic) => diagnostic.code === STILL_RENDER_DIAGNOSTIC_CODES.TIMEOUT,
      ),
    ).toBe(true);

    // Frames 1 and 2 were never attempted and are explicitly incomplete.
    for (const index of [1, 2]) {
      expect(
        result.frames[index]!.diagnostics.some(
          (diagnostic) =>
            diagnostic.code === RANGE_RENDER_DIAGNOSTIC_CODES.INCOMPLETE_FRAME,
        ),
      ).toBe(true);
    }

    const rangeTimeout = result.diagnostics.find(
      (diagnostic) => diagnostic.code === RANGE_RENDER_DIAGNOSTIC_CODES.TIMEOUT,
    );
    expect(rangeTimeout).toBeDefined();
    expect(rangeTimeout?.rendererSpecific?.["incompleteFrames"]).toEqual([1, 2]);
    expect(rangeTimeout?.rendererSpecific?.["totalTimeoutMs"]).toBe(totalTimeoutMs);

    // The whole range obeyed the total budget instead of hanging.
    expect(elapsedMs).toBeLessThan(2000);
  }, SAFE_TEST_TIMEOUT_MS);
});
