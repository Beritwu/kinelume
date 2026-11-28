// N04-05-FIX-03 — a Browser whose launch outlives the render deadline must still
// be closed.
//
// Finding (HIGH, distinct from N04-05-FIX-02's asset-resolution fact): in
// `still-render.ts` the launch step is
// `browser = await Promise.race([launch(), deadline.promise])`. When the
// deadline wins that race, `browser` is never assigned, so the `finally` closes
// `undefined`; the in-flight `launch()` is abandoned and, when it eventually
// resolves, its Browser (and process tree) leaks. ARCHITECTURE.md §3 I-4 and
// N04-05 §6.3/§11.4 require a render that hits its wall-clock deadline to leave
// no browser process behind.
//
// These tests use the documented `launchBrowser` seam with a deferred launch
// that settles only after the deadline. The deadline, diagnostic mapping and
// cleanup are the production control flow.
//
// N04-05-FIX-03 also hardens the §11.4 process-liveness assertion. The
// `still-render.test.ts` check used a substring match (`stdout.includes(pid)`);
// `tasklistReportHasPid` in test/support/process-alive.ts parses the PID column
// exactly, and the regression below proves a PID that is only a substring of a
// live PID is not reported alive.

import type { Browser } from "puppeteer";
import { describe, expect, it } from "vitest";

import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";

import { tasklistReportHasPid } from "../test/support/process-alive.js";
import { registerCanvasScene } from "./scene-source-gate.js";
import { renderStill, STILL_RENDER_DIAGNOSTIC_CODES } from "./still-render.js";

const CONFIG: FrameClockConfig = {
  fps: 30,
  durationInFrames: 60,
  width: 64,
  height: 48,
};

const scene = registerCanvasScene((ctx, t) => {
  ctx.fillStyle = "#3366cc";
  ctx.fillRect(Math.round(t), 0, 4, 4);
});

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

describe("N04-05-FIX-03 still: a late Browser is closed after the deadline wins", () => {
  it("closes a launch that resolves after the deadline already returned", async () => {
    let closeCalls = 0;
    let resolveLaunch: ((browser: Browser) => void) | undefined;
    const lateBrowser = {
      process: () => null,
      close: async () => {
        closeCalls += 1;
      },
      version: async () => "HeadlessChrome/0",
      newPage: async () => {
        throw new Error("no page may be opened for an abandoned launch");
      },
    } as unknown as Browser;

    const startedAt = Date.now();
    const result = await renderStill(scene, 0, CONFIG, {
      seed: "fixed-seed",
      timeoutMs: 50,
      launchBrowser: () =>
        new Promise<Browser>((resolve) => {
          resolveLaunch = resolve;
        }),
    });
    const elapsedMs = Date.now() - startedAt;

    const timeout = result.diagnostics.find(
      (diagnostic) => diagnostic.code === STILL_RENDER_DIAGNOSTIC_CODES.TIMEOUT,
    );
    expect(timeout).toBeDefined();
    expect(elapsedMs).toBeLessThan(2000);
    // The slow launch has not settled yet: there is nothing to close.
    expect(closeCalls).toBe(0);

    // The abandoned launch now settles; its Browser must be closed, not leaked.
    resolveLaunch!(lateBrowser);
    await waitFor(() => closeCalls === 1, 3000);
    expect(closeCalls).toBe(1);
  }, 10_000);
});

describe("N04-05-FIX-03 isProcessAlive hardening: exact PID matching", () => {
  // Synthetic `tasklist /FO CSV /NH` output: a live PID 4123 must not make the
  // substring 123 (or 412) look alive.
  const REPORT = [
    '"chrome.exe","4123","Console","1","100,000 K"',
    '"node.exe","77","Console","1","50,000 K"',
  ].join("\r\n");

  it("matches an exact PID column", () => {
    expect(tasklistReportHasPid(REPORT, 4123)).toBe(true);
    expect(tasklistReportHasPid(REPORT, 77)).toBe(true);
  });

  it("does not match a PID that is only a substring of a live PID", () => {
    expect(tasklistReportHasPid(REPORT, 123)).toBe(false);
    expect(tasklistReportHasPid(REPORT, 412)).toBe(false);
    expect(tasklistReportHasPid(REPORT, 7)).toBe(false);
  });

  it("treats the no-match INFO line as not alive", () => {
    expect(
      tasklistReportHasPid(
        "INFO: No tasks are running which match the specified criteria.",
        123,
      ),
    ).toBe(false);
  });
});
