// N04-05-FIX-01 (Round 2) — Chrome version-lock enforcement on the still/range
// launch path.
//
// Finding `AF-N04-05-001` (HIGH): the default still-render startup path launched
// headless Chrome and rendered without ever reading `browser.version()` or
// calling the N04-07 `assertChromeVersionLocked`; range render reuses that same
// path per frame. Per N04-07 policy §8/§9 the check must be the first
// post-launch step and must be fail-closed.
//
// These tests drive the REAL post-launch control flow: the only thing replaced
// is the launch itself (the documented `launchBrowser` seam, exactly the seam
// production falls back from). `browser.version()`, the deadline race, the
// `newPage`/capture step and `browser.close()` are all the production code.
// The mock/real distinction is therefore "same path, mocked vs measured
// browser", not a re-implementation of the check.
//
// `STILL_RENDER_CHROME_VERSION_LOCK_MISMATCH` is referenced as a literal so the
// fail-closed tests are RED (behavioral) on the unfixed BASE rather than a
// compile error.

import type { Browser } from "puppeteer";
import { describe, expect, it } from "vitest";

import { type FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import { type DiagnosticEnvelope } from "@motion/browser-runtime/diagnostic";

import { renderRange } from "./range-render.js";
import { registerCanvasScene } from "./scene-source-gate.js";
import { renderStill } from "./still-render.js";

const CONFIG: FrameClockConfig = {
  fps: 30,
  durationInFrames: 60,
  width: 64,
  height: 48,
};

const LOCK_CODE = "STILL_RENDER_CHROME_VERSION_LOCK_MISMATCH";
const LOCKED_VERSION = "154.0.8037.57";
const BROWSER_TIMEOUT_MS = 60_000;

// Self-contained deterministic scene: draws only from `t` / seeded `random`.
const deterministicScene = registerCanvasScene((ctx, t, random) => {
  const jitter = Math.round(random.next() * 16);
  ctx.fillStyle = "#3366cc";
  ctx.fillRect(3 + jitter, 5 + Math.round(t), 24, 16);
});

interface MockCounters {
  versionReads: number;
  pageOpens: number;
  closeCalls: number;
}

function newCounters(): MockCounters {
  return { versionReads: 0, pageOpens: 0, closeCalls: 0 };
}

/**
 * A functional mock page so that on the UNFIXED path (where `newPage` is still
 * reached) a frame is actually captured — that is the observable error: a frame
 * rendered from a non-locked engine.
 */
function makeMockPage(bytes: readonly number[]) {
  return {
    setViewport: async () => undefined,
    setContent: async () => undefined,
    evaluate: async () => undefined,
    screenshot: async () => new Uint8Array(bytes),
    close: async () => undefined,
  };
}

function makeMockBrowser(report: () => string, counters: MockCounters): Browser {
  return {
    version: async () => {
      counters.versionReads += 1;
      return report();
    },
    process: () => null,
    newPage: async () => {
      counters.pageOpens += 1;
      return makeMockPage([1, 2, 3, 4]);
    },
    close: async () => {
      counters.closeCalls += 1;
    },
  } as unknown as Browser;
}

function lockDiagnostic(result: {
  diagnostics: readonly DiagnosticEnvelope[];
}): DiagnosticEnvelope | undefined {
  return result.diagnostics.find((diagnostic) => diagnostic.code === LOCK_CODE);
}

describe("N04-05-FIX-01 still path: fail-closed Chrome version lock", () => {
  it("fail-closes on a non-locked Chrome version without opening a page, and closes the browser", async () => {
    const counters = newCounters();
    const browser = makeMockBrowser(() => "HeadlessChrome/999.0.0.1", counters);

    const result = await renderStill(deterministicScene, 0, CONFIG, {
      seed: "fixed-seed",
      launchBrowser: async () => browser,
    });

    // The lock must be consulted first post-launch, no frame may be captured
    // from a drifting engine, and the failure must be structured (not thrown,
    // not silently continued).
    expect(counters.versionReads).toBeGreaterThanOrEqual(1);
    expect(counters.pageOpens).toBe(0);
    expect(result.imageBytes.length).toBe(0);

    const diagnostic = lockDiagnostic(result);
    expect(diagnostic).toBeDefined();
    expect(diagnostic?.severity).toBe("error");
    expect(diagnostic?.phase).toBe("load");
    expect(diagnostic?.message).toContain(LOCKED_VERSION);
    expect(diagnostic?.message).toContain("999.0.0.1");

    // I-4 cleanup: the rejected browser must still be closed.
    expect(counters.closeCalls).toBe(1);
  });

  it("fail-closes when the browser reports no usable version information", async () => {
    const counters = newCounters();
    const browser = makeMockBrowser(() => "HeadlessChrome/", counters);

    const result = await renderStill(deterministicScene, 0, CONFIG, {
      seed: "fixed-seed",
      launchBrowser: async () => browser,
    });

    expect(counters.versionReads).toBeGreaterThanOrEqual(1);
    expect(counters.pageOpens).toBe(0);
    expect(result.imageBytes.length).toBe(0);
    expect(lockDiagnostic(result)?.severity).toBe("error");
    expect(counters.closeCalls).toBe(1);
  });

  it("renders normally when the browser reports the locked version", async () => {
    const counters = newCounters();
    const browser = makeMockBrowser(() => `HeadlessChrome/${LOCKED_VERSION}`, counters);

    const result = await renderStill(deterministicScene, 0, CONFIG, {
      seed: "fixed-seed",
      launchBrowser: async () => browser,
    });

    expect(counters.versionReads).toBeGreaterThanOrEqual(1);
    expect(counters.pageOpens).toBe(1);
    expect(result.diagnostics).toEqual([]);
    expect(result.imageBytes.length).toBe(4);
    expect(counters.closeCalls).toBe(1);
  });

  it("bounds an unresolved version read by the existing render deadline", async () => {
    const counters = newCounters();
    const browser = makeMockBrowser(() => "", counters);
    browser.version = () => new Promise<string>(() => undefined);

    const result = await renderStill(deterministicScene, 0, CONFIG, {
      seed: "fixed-seed",
      timeoutMs: 25,
      launchBrowser: async () => browser,
    });

    expect(result.imageBytes.length).toBe(0);
    expect(result.diagnostics.some((diagnostic) => diagnostic.code === "STILL_RENDER_TIMEOUT")).toBe(
      true,
    );
    expect(counters.pageOpens).toBe(0);
    expect(counters.closeCalls).toBeGreaterThanOrEqual(1);
  });
});

describe("N04-05-FIX-01 range path: version lock propagates through N04-06 reuse", () => {
  it("fail-closes on every frame when the launched Chrome version is not locked", async () => {
    const counters = newCounters();
    const browser = makeMockBrowser(() => "HeadlessChrome/999.0.0.1", counters);

    const result = await renderRange(deterministicScene, { startFrame: 0, endFrame: 3 }, CONFIG, {
      seed: "fixed-seed",
      launchBrowser: async () => browser,
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.frames.length).toBe(3);
    // None of the three frames may reach the capture step.
    expect(counters.pageOpens).toBe(0);
    expect(counters.versionReads).toBeGreaterThanOrEqual(3);
    for (const entry of result.frames) {
      expect(entry.imageBytes.length).toBe(0);
      expect(
        entry.diagnostics.some(
          (diagnostic) => diagnostic.code === LOCK_CODE && diagnostic.severity === "error",
        ),
      ).toBe(true);
    }
    // Every reused still render closes its browser (I-4).
    expect(counters.closeCalls).toBeGreaterThanOrEqual(3);
  });
});

describe("N04-05-FIX-01 real pinned Chrome positive (measured, not mocked)", () => {
  it(
    "the default launch path passes the lock against the real pinned build and renders a PNG",
    async () => {
      const result = await renderStill(deterministicScene, 0, CONFIG, { seed: "fixed-seed" });

      expect(result.diagnostics).toEqual([]);
      expect(result.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      // Real PNG signature — proves the real browser actually rendered.
      expect(result.imageBytes.subarray(1, 4).toString("latin1")).toBe("PNG");
    },
    BROWSER_TIMEOUT_MS,
  );
});
