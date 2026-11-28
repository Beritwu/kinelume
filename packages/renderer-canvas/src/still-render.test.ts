// N04-05 still-render tests (node doc §10) plus acceptance evidence for §11.
//
// Browser-backed tests launch the Puppeteer-pinned Chrome for Testing 154 and
// are given an explicit long timeout. Non-browser tests (frame clock, asset
// failure, fast-fail config) run without launching a browser.
//
// Rendered artifacts are written to the OS temp dir (outside git, per
// PROOF_PROTOCOL.md §5) so their content hash and path can be recorded in the
// node proof as rendered-artifact + frame-evidence.

import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import puppeteer from "puppeteer";
import { describe, expect, it } from "vitest";

import { FrameClockError, type FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import { createSeededRandom } from "@motion/browser-runtime/seeded-random";
import type { AssetReference, AssetResolver } from "@motion/browser-runtime/asset-reference";

import { isProcessAlive } from "../test/support/process-alive.js";
import { buildStillHostHtml } from "./host/host-page.js";
import { registerCanvasScene } from "./scene-source-gate.js";
import {
  contentHashOf,
  createStillFrameClock,
  renderStill,
} from "./still-render.js";

const CONFIG: FrameClockConfig = {
  fps: 30,
  durationInFrames: 60,
  width: 64,
  height: 48,
};

const BROWSER_TIMEOUT_MS = 60_000;

// A self-contained deterministic scene (node §6.1): only `t`/`random` inputs.
const deterministicScene = registerCanvasScene((ctx, t, random) => {
  const jitter = Math.round(random.next() * 16);
  ctx.fillStyle = "#3366cc";
  ctx.fillRect(3 + jitter, 5 + Math.round(t), 24, 16);
  ctx.fillStyle = "#cc3366";
  ctx.fillRect(40, 30, 10, 10);
});

// Column position is a pure function of `t`, so distinct frames differ.
const frameDependentScene = registerCanvasScene((ctx, t) => {
  const x = Math.round(t * 300) % 48;
  ctx.fillStyle = "#ff00aa";
  ctx.fillRect(x, 8, 12, 12);
});

const throwingScene = registerCanvasScene((): void => {
  throw new Error("boom from scene");
});

const hangingScene = registerCanvasScene((): void => {
  for (;;) {
    void 0;
  }
});

function artifactPath(name: string): string {
  return join(tmpdir(), name);
}

describe("N04-05 renderStill acceptance", () => {
  it(
    "§11.1 same scene/frame/seed yields identical contentHash and a real PNG",
    async () => {
      const first = await renderStill(deterministicScene, 0, CONFIG, {
        seed: "fixed-seed",
      });
      const second = await renderStill(deterministicScene, 0, CONFIG, {
        seed: "fixed-seed",
      });

      expect(first.diagnostics).toEqual([]);
      expect(second.diagnostics).toEqual([]);
      expect(first.contentHash).toBe(second.contentHash);
      expect(first.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(first.imageBytes.equals(second.imageBytes)).toBe(true);

      // Real PNG rendered artifact: signature + IHDR dimensions.
      expect(first.imageBytes.subarray(1, 4).toString("latin1")).toBe("PNG");
      expect(first.imageBytes.readUInt32BE(16)).toBe(CONFIG.width);
      expect(first.imageBytes.readUInt32BE(20)).toBe(CONFIG.height);

      writeFileSync(artifactPath("N04-05-still-frame0.png"), first.imageBytes);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "§11.2 different frames drive different rendered content",
    async () => {
      const frame5 = await renderStill(frameDependentScene, 5, CONFIG, {
        seed: "fixed-seed",
      });
      const frame10 = await renderStill(frameDependentScene, 10, CONFIG, {
        seed: "fixed-seed",
      });

      expect(frame5.diagnostics).toEqual([]);
      expect(frame10.diagnostics).toEqual([]);
      expect(frame5.contentHash).not.toBe(frame10.contentHash);

      writeFileSync(artifactPath("N04-05-still-frame5.png"), frame5.imageBytes);
      writeFileSync(artifactPath("N04-05-still-frame10.png"), frame10.imageBytes);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "§11.3 a scene that throws yields an error diagnostic, not an uncaught throw",
    async () => {
      const result = await renderStill(throwingScene, 0, CONFIG, {
        seed: "fixed-seed",
      });

      expect(result.diagnostics.length).toBeGreaterThan(0);
      expect(result.diagnostics.some((d) => d.severity === "error")).toBe(true);
      expect(result.imageBytes.length).toBe(0);
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "§11.4 wall-clock timeout terminates the render and leaves no browser process",
    async () => {
      const startedAt = Date.now();
      const result = await renderStill(hangingScene, 0, CONFIG, {
        seed: "fixed-seed",
        timeoutMs: 4000,
      });
      const elapsedMs = Date.now() - startedAt;

      const timeoutDiagnostic = result.diagnostics.find((d) => d.code === "STILL_RENDER_TIMEOUT");
      expect(timeoutDiagnostic).toBeDefined();
      expect(timeoutDiagnostic?.phase).toBe("capture");
      expect(timeoutDiagnostic?.severity).toBe("error");
      expect(elapsedMs).toBeLessThan(BROWSER_TIMEOUT_MS);

      const pid = timeoutDiagnostic?.rendererSpecific?.["browserPid"];
      expect(typeof pid).toBe("number");
      if (typeof pid === "number") {
        await waitForProcessExit(pid, 5000);
        expect(isProcessAlive(pid)).toBe(false);
      }
    },
    BROWSER_TIMEOUT_MS,
  );

  it(
    "§11.5 an output exceeding the byte ceiling is rejected without emitting bytes",
    async () => {
      const result = await renderStill(deterministicScene, 0, CONFIG, {
        seed: "fixed-seed",
        maxOutputBytes: 16,
      });

      const limitDiagnostic = result.diagnostics.find(
        (d) => d.code === "STILL_RENDER_OUTPUT_LIMIT",
      );
      expect(limitDiagnostic).toBeDefined();
      expect(limitDiagnostic?.phase).toBe("capture");
      expect(limitDiagnostic?.severity).toBe("error");
      expect(result.imageBytes.length).toBe(0);
    },
    BROWSER_TIMEOUT_MS,
  );
});

describe("N04-05 contract consumption", () => {
  it("asset resolution failure yields a phase=asset error diagnostic", async () => {
    const reference: AssetReference = {
      contentHash: "sha256:deadbeef",
      mimeType: "image/png",
      sizeBytes: 4,
    };
    const resolver: AssetResolver = {
      resolve: () => Promise.reject(new Error("asset not found")),
    };

    const result = await renderStill(deterministicScene, 0, CONFIG, {
      seed: "fixed-seed",
      assets: new Map([["logo", reference]]),
      assetResolver: resolver,
    });

    expect(result.diagnostics.some((d) => d.phase === "asset" && d.severity === "error")).toBe(
      true,
    );
  });

  it("createStillFrameClock implements the N04-01 t = frame / fps law", () => {
    const clock = createStillFrameClock(CONFIG);
    expect(clock.frameToTime(5)).toBe(5 / 30);
    expect(clock.frameToTime(10)).toBe(10 / 30);
    expect(() => clock.seekFrame(0)).not.toThrow();
  });

  it("rejects a non-addressable frame before touching the browser", async () => {
    await expect(
      renderStill(deterministicScene, 60, CONFIG, { seed: "fixed-seed" }),
    ).rejects.toBeInstanceOf(FrameClockError);
  });

  it("rejects a missing seed as an unrecoverable configuration error", async () => {
    await expect(renderStill(deterministicScene, 0, CONFIG, {} as never)).rejects.toBeInstanceOf(
      TypeError,
    );
  });

  it("contentHashOf returns the canonical sha256: form", () => {
    expect(contentHashOf(Buffer.alloc(0))).toBe(
      "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it(
    "the in-page PRNG is byte-identical to N04-02's createSeededRandom",
    async () => {
      const browser = await puppeteer.launch({
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu"],
      });
      try {
        const page = await browser.newPage();
        await page.setContent(buildStillHostHtml({ width: 16, height: 16 }), {
          waitUntil: "load",
        });
        const sequence = await page.evaluate('window.__motionRandomSequence("fixed-seed", 8)');
        const reference = createSeededRandom("fixed-seed");
        const expected = Array.from({ length: 8 }, () => reference.next());
        expect(sequence).toEqual(expected);
      } finally {
        await browser.close();
      }
    },
    BROWSER_TIMEOUT_MS,
  );
});

async function waitForProcessExit(pid: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
