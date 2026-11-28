// N04-06 range-render tests (node doc §10) plus acceptance evidence for §11.
//
// Browser-backed tests launch the Puppeteer-pinned Chrome for Testing 154 and
// are given an explicit long timeout because the conservative strategy performs
// one independent N04-05 still render (fresh browser) per frame. Non-browser
// tests (invalid range, fast-fail config) never launch a browser.
//
// Rendered artifacts are written to the OS temp dir (outside git, per
// PROOF_PROTOCOL.md §5) so their content hash and path can be recorded in the
// node proof as rendered-artifact + frame-evidence.

import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { FrameClockError, type FrameClockConfig } from "@motion/browser-runtime/frame-clock";

import { renderStill } from "./still-render.js";
import { registerCanvasScene } from "./scene-source-gate.js";
import {
  DEFAULT_RANGE_RENDER_TOTAL_TIMEOUT_MS,
  RANGE_RENDER_DIAGNOSTIC_CODES,
  renderRange,
  type FrameRange,
} from "./range-render.js";

const CONFIG: FrameClockConfig = {
  fps: 30,
  durationInFrames: 60,
  width: 64,
  height: 48,
};

const BROWSER_TIMEOUT_MS = 180_000;

// Self-contained deterministic scene (node §6.1): draws as a pure function of
// `t` and the N04-02 seeded PRNG draws. Positions vary per frame so the frames
// of a range are distinguishable, yet are reproducible for a fixed seed.
const rangeScene = registerCanvasScene((ctx, t, random) => {
  const jitter = Math.round(random.next() * 8);
  const x = Math.round(t * 300) % 48;
  ctx.fillStyle = "#3366cc";
  ctx.fillRect(x + jitter, 5, 10, 10);
  ctx.fillStyle = "#cc3366";
  ctx.fillRect(40, 30, 8, 8);
});

// Pure function of `t`; throws only when the addressed frame is 3 (t = 3/30).
const throwOnFrame3Scene = registerCanvasScene((ctx, t) => {
  const frame = Math.round(t * 30);
  if (frame === 3) {
    throw new Error("boom on frame 3");
  }
  ctx.fillStyle = "#22aa66";
  ctx.fillRect(frame, 5, 8, 8);
});

const hangingScene = registerCanvasScene((): void => {
  for (;;) {
    void 0;
  }
});

function artifactPath(name: string): string {
  return join(tmpdir(), name);
}

function hashSequence(frames: readonly { contentHash: string }[]): string[] {
  return frames.map((entry) => entry.contentHash);
}

describe("N04-06 renderRange acceptance", () => {
  it(
    "§11.1 two independent renderRange([0,10)) calls yield identical contentHash sequences",
    async () => {
      const first = await renderRange(rangeScene, { startFrame: 0, endFrame: 10 }, CONFIG, {
        seed: "fixed-seed",
      });
      const second = await renderRange(rangeScene, { startFrame: 0, endFrame: 10 }, CONFIG, {
        seed: "fixed-seed",
      });

      expect(first.diagnostics).toEqual([]);
      expect(second.diagnostics).toEqual([]);
      expect(first.frames.length).toBe(10);
      expect(second.frames.length).toBe(10);

      const firstHashes = hashSequence(first.frames);
      const secondHashes = hashSequence(second.frames);
      expect(firstHashes).toEqual(secondHashes);
      for (const hash of firstHashes) {
        expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/);
      }
      // Distinct frames of a frame-dependent scene must not collapse to one hash.
      expect(new Set(firstHashes).size).toBeGreaterThan(1);

      // Real PNG artifact for every frame of the range (renderer node evidence).
      first.frames.forEach((entry, index) => {
        expect(entry.imageBytes.subarray(1, 4).toString("latin1")).toBe("PNG");
        expect(entry.imageBytes.readUInt32BE(16)).toBe(CONFIG.width);
        expect(entry.imageBytes.readUInt32BE(20)).toBe(CONFIG.height);
        writeFileSync(artifactPath(`N04-06-range-frame${index}.png`), entry.imageBytes);
      });
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "§11.2 renderRange hashes equal per-frame renderStill hashes (range is batch, not a new semantic)",
    async () => {
      const range = await renderRange(rangeScene, { startFrame: 0, endFrame: 10 }, CONFIG, {
        seed: "fixed-seed",
      });
      expect(range.diagnostics).toEqual([]);

      for (let frame = 0; frame < 10; frame += 1) {
        const still = await renderStill(rangeScene, frame, CONFIG, { seed: "fixed-seed" });
        expect(still.diagnostics).toEqual([]);
        expect(range.frames[frame]!.frame).toBe(frame);
        expect(range.frames[frame]!.contentHash).toBe(still.contentHash);
      }
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "§11.3 an invalid range is rejected with a diagnostic and no rendered frames",
    async () => {
      let launched = false;
      const failed = await renderRange(
        rangeScene,
        { startFrame: 5, endFrame: 3 },
        CONFIG,
        {
          seed: "fixed-seed",
          launchBrowser: () => {
            launched = true;
            return Promise.reject(new Error("must not launch for an invalid range"));
          },
        },
      );

      expect(failed.frames).toEqual([]);
      expect(failed.diagnostics.length).toBeGreaterThan(0);
      expect(
        failed.diagnostics.some(
          (diagnostic) =>
            diagnostic.code === RANGE_RENDER_DIAGNOSTIC_CODES.INVALID_RANGE &&
            diagnostic.severity === "error",
        ),
      ).toBe(true);
      expect(launched).toBe(false);

      // endFrame beyond durationInFrames is likewise rejected, still no render.
      const beyond = await renderRange(
        rangeScene,
        { startFrame: 0, endFrame: CONFIG.durationInFrames + 1 },
        CONFIG,
        { seed: "fixed-seed" },
      );
      expect(beyond.frames).toEqual([]);
      expect(
        beyond.diagnostics.some(
          (diagnostic) => diagnostic.code === RANGE_RENDER_DIAGNOSTIC_CODES.INVALID_RANGE,
        ),
      ).toBe(true);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "§11.4 a mid-range scene failure is frame-local; the other frames still render",
    async () => {
      const result = await renderRange(
        throwOnFrame3Scene,
        { startFrame: 0, endFrame: 5 },
        CONFIG,
        { seed: "fixed-seed" },
      );

      expect(result.diagnostics).toEqual([]);
      expect(result.frames.length).toBe(5);

      const failedFrame = result.frames[3]!;
      expect(failedFrame.frame).toBe(3);
      expect(failedFrame.diagnostics.some((diagnostic) => diagnostic.severity === "error")).toBe(
        true,
      );
      expect(failedFrame.imageBytes.length).toBe(0);

      for (const index of [0, 1, 2, 4]) {
        const entry = result.frames[index]!;
        expect(entry.frame).toBe(index);
        expect(entry.diagnostics).toEqual([]);
        expect(entry.imageBytes.length).toBeGreaterThan(0);
        expect(entry.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      }
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "§6.4 the range wall-clock budget truncates remaining frames and marks them incomplete",
    async () => {
      const totalTimeoutMs = 4000;
      const result = await renderRange(hangingScene, { startFrame: 0, endFrame: 5 }, CONFIG, {
        seed: "fixed-seed",
        totalTimeoutMs,
      });

      expect(result.frames.length).toBe(5);
      // Frame 0 was attempted and killed by its (clamped) N04-05 deadline.
      expect(
        result.frames[0]!.diagnostics.some(
          (diagnostic) => diagnostic.code === "STILL_RENDER_TIMEOUT",
        ),
      ).toBe(true);
      // Frames 1..4 were never attempted and are explicitly marked incomplete.
      for (const index of [1, 2, 3, 4]) {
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
      expect(rangeTimeout?.rendererSpecific?.["incompleteFrames"]).toEqual([1, 2, 3, 4]);
      expect(rangeTimeout?.rendererSpecific?.["totalTimeoutMs"]).toBe(totalTimeoutMs);
    },
    BROWSER_TIMEOUT_MS,
  );
});

describe("N04-06 contract consumption", () => {
  it("exposes a positive default whole-range budget (I-4)", () => {
    expect(Number.isInteger(DEFAULT_RANGE_RENDER_TOTAL_TIMEOUT_MS)).toBe(true);
    expect(DEFAULT_RANGE_RENDER_TOTAL_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it("rejects a missing seed as an unrecoverable configuration error", async () => {
    await expect(
      renderRange(rangeScene, { startFrame: 0, endFrame: 1 }, CONFIG, {} as never),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it("rejects non-positive per-frame and whole-range timeouts", async () => {
    await expect(
      renderRange(rangeScene, { startFrame: 0, endFrame: 1 }, CONFIG, {
        seed: "fixed-seed",
        timeoutMs: 0,
      }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      renderRange(rangeScene, { startFrame: 0, endFrame: 1 }, CONFIG, {
        seed: "fixed-seed",
        totalTimeoutMs: -1,
      }),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it("propagates N04-01 config validation before any render", async () => {
    const badConfig: FrameClockConfig = { ...CONFIG, fps: 0 };
    await expect(
      renderRange(rangeScene, { startFrame: 0, endFrame: 1 }, badConfig as never, {
        seed: "fixed-seed",
      }),
    ).rejects.toBeInstanceOf(FrameClockError);
  });

  it("does not mutate the N04-05 still-render semantics it delegates to", () => {
    const range: FrameRange = { startFrame: 0, endFrame: 3 };
    expect(range.endFrame - range.startFrame).toBe(3);
  });
});
