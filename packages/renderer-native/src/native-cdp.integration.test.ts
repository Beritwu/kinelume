// M1-01 Native Chrome CDP Renderer — real headless Chrome integration suite.
//
// This suite launches the local Chrome binary over raw CDP (no Puppeteer) and
// verifies the acceptance criteria that need real pixels:
//   A04 — renderStill / renderRange over a concurrent page pool produce valid
//         PNGs at the exact requested size, with different frames differing,
//   A05 — random-seek determinism: the same frames in a different order produce
//         byte-identical SHA-256 hashes,
//   A06 — the throwaway Chrome profile is removed after every render.
//
// It runs directly whenever a Chrome binary exists; the skip branch is a real
// environment guard, not an artificial bypass.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  checkRendererAdapterConformance,
  type AdapterRenderParams,
  type ContentHash,
  type FramesAdapterOutput,
} from "@motion/core/renderer-adapter";

import { resolveChromeBinary } from "./cdp-client.js";
import type { NativeCompositionDocument, NativeRenderEngine } from "./contracts.js";
import { sha256OfBuffer, sha256OfFile } from "./hash.js";
import { createNativeRendererAdapter } from "./native-adapter.js";
import { createNativeCdpRenderEngine, nativeFrameFileName } from "./native-engine.js";
import { hasPngMagic, readPngDimensions } from "./png.js";
import { NATIVE_TEMP_PREFIX } from "./temp-cleanup.js";

const CHROME_BINARY = resolveChromeBinary();

const CONFIG = { fps: 30, durationInFrames: 60, width: 320, height: 180 } as const;
const SEED = "native-cdp-integration-seed";
const RANGE_END = 48;

const SCENE_SOURCE = `
import { useCurrentFrame, useSeededRandom, useVideoConfig } from "@motion/renderer-native/frame-clock-context";

const PALETTE = ["#e11d48", "#2563eb", "#16a34a", "#ca8a04", "#9333ea", "#0891b2"];

export default function Scene() {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const random = useSeededRandom();
  const rotation = (frame * 7) % 360;
  const circleX = 24 + ((frame * 5) % (width - 48));
  const circleY = 40 + ((frame * 3) % (height - 80));
  const shapes = [];
  for (let index = 0; index < 6; index += 1) {
    const x = Math.floor(random.next() * (width - 30));
    const y = Math.floor(random.next() * (height - 30));
    const size = 8 + Math.floor(random.next() * 18);
    const color = PALETTE[Math.floor(random.next() * PALETTE.length) % PALETTE.length];
    shapes.push(
      <rect key={index} x={x} y={y} width={size} height={size} fill={color} opacity={0.8} />,
    );
  }
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={width} height={height} viewBox={\`0 0 \${width} \${height}\`}>
      <rect width={width} height={height} fill="#ffffff" />
      <g transform={\`rotate(\${rotation} \${width / 2} \${height / 2})\`}>
        <rect x={width / 2 - 30} y={height / 2 - 30} width={60} height={60} fill="#0f172a" />
      </g>
      {shapes}
      <circle cx={circleX} cy={circleY} r={18} fill="#f97316" />
      <text x={12} y={height - 14} fontSize={20} fontFamily="monospace" fill="#111827">
        {String(frame)}
      </text>
    </svg>
  );
}
`;

// A scene that renders at frame 0 but throws as soon as it is seeked forward.
// It forces a real failure AFTER Chrome and the worker tabs already exist, so
// the error-teardown path (not just argument validation) is exercised.
const FAILING_SCENE_SOURCE = `
import { useCurrentFrame, useVideoConfig } from "@motion/renderer-native/frame-clock-context";

export default function FailingScene() {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  if (frame >= 1) {
    throw new Error("forced scene failure at frame " + frame);
  }
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={width} height={height}>
      <rect width={width} height={height} fill="#ffffff" />
    </svg>
  );
}
`;

async function listChromeTempDirs(): Promise<string[]> {
  const entries = await readdir(tmpdir(), { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(`${NATIVE_TEMP_PREFIX}chrome-`))
    .map((entry) => join(tmpdir(), entry.name))
    .sort();
}

const suite = CHROME_BINARY === null ? describe.skip : describe;

suite("native Chrome CDP integration", () => {
  let workspace: string;
  let outputRoot: string;
  let document: NativeCompositionDocument;
  let engine: NativeRenderEngine;
  let adapter: ReturnType<typeof createNativeRendererAdapter>;
  let params: AdapterRenderParams;
  let chromeTempDirsBefore: string[];
  let rangeOutput: FramesAdapterOutput;

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), `${NATIVE_TEMP_PREFIX}integration-`));
    outputRoot = join(workspace, "out");
    await mkdir(outputRoot, { recursive: true });
    const entryPoint = join(workspace, "Scene.tsx");
    await writeFile(entryPoint, SCENE_SOURCE, "utf8");
    document = {
      kind: "native-composition",
      ref: `sha256:${"c".repeat(64)}` as ContentHash,
      entryPoint,
    };
    params = { config: CONFIG, seed: SEED };

    engine = createNativeCdpRenderEngine({
      ...(CHROME_BINARY === null ? {} : { chromeBinary: CHROME_BINARY }),
      concurrency: 2,
      timeoutMs: 180_000,
    });
    adapter = createNativeRendererAdapter({
      outputRoot,
      document,
      engine,
      concurrency: 2,
      timeoutMs: 180_000,
    });
    chromeTempDirsBefore = await listChromeTempDirs();
  }, 180_000);

  afterAll(async () => {
    if (engine !== undefined) await engine.dispose();
    if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
  });

  it("has a real Chrome binary available for the suite", () => {
    expect(CHROME_BINARY).not.toBeNull();
    expect(CHROME_BINARY === null ? "" : CHROME_BINARY.length).toBeGreaterThan(0);
  });

  it("conforms to the unified RendererAdapter contract", () => {
    const result = checkRendererAdapterConformance(adapter);
    expect(result.ok).toBe(true);
    expect(result.outputKindEnforced).toBe(true);
  });

  it("renderStill writes a valid PNG at the exact requested dimensions", async () => {
    const output = await adapter.renderStill(0, params);
    expect(output.kind).toBe("still");
    expect(output.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);

    const stillPath = join(outputRoot, "still-frame-0.png");
    expect(existsSync(stillPath)).toBe(true);
    const bytes = await readFile(stillPath);
    expect(hasPngMagic(bytes)).toBe(true);
    expect(readPngDimensions(bytes)).toEqual({ width: CONFIG.width, height: CONFIG.height });
    expect(await sha256OfFile(stillPath)).toBe(output.contentHash);
    expect(sha256OfBuffer(bytes)).toBe(output.contentHash);
  }, 180_000);

  it("renderRange captures every frame concurrently with distinct hashes across animated frames", async () => {
    rangeOutput = await adapter.renderRange(0, RANGE_END, params);
    expect(rangeOutput.kind).toBe("frames");
    expect(rangeOutput.frames.length).toBe(RANGE_END);
    expect(rangeOutput.frames.map((entry) => entry.frame)).toEqual(
      Array.from({ length: RANGE_END }, (_unused, index) => index),
    );

    const outputDir = join(outputRoot, "frames-0-48");
    const fileNames = (await readdir(outputDir)).sort();
    expect(fileNames.length).toBe(RANGE_END);
    expect(fileNames[0]).toBe(nativeFrameFileName(0));
    expect(fileNames[RANGE_END - 1]).toBe(nativeFrameFileName(RANGE_END - 1));

    const hashesByFrame = new Map(
      rangeOutput.frames.map((entry) => [entry.frame, entry.contentHash]),
    );
    for (const frame of [0, 17, 45]) {
      const path = join(outputDir, nativeFrameFileName(frame));
      const bytes = await readFile(path);
      expect(hasPngMagic(bytes), `frame ${frame} magic`).toBe(true);
      expect(readPngDimensions(bytes), `frame ${frame} dimensions`).toEqual({
        width: CONFIG.width,
        height: CONFIG.height,
      });
      expect(await sha256OfFile(path), `frame ${frame} hash`).toBe(hashesByFrame.get(frame));
    }

    const frame0 = hashesByFrame.get(0);
    const frame17 = hashesByFrame.get(17);
    const frame45 = hashesByFrame.get(45);
    expect(new Set([frame0, frame17, frame45]).size).toBe(3);
  }, 180_000);

  it("A05: random-seek determinism — [0,17,45] vs [45,0,17] are byte-identical", async () => {
    const common = { config: CONFIG, seed: SEED, concurrency: 2, timeoutMs: 180_000 };
    const forward = await engine.captureFrames({
      document,
      frames: [0, 17, 45],
      options: common,
    });
    const shuffled = await engine.captureFrames({
      document,
      frames: [45, 0, 17],
      options: common,
    });

    const forwardByFrame = new Map(forward.frames.map((entry) => [entry.frame, entry]));
    const shuffledByFrame = new Map(shuffled.frames.map((entry) => [entry.frame, entry]));
    expect([...forwardByFrame.keys()].sort((a, b) => a - b)).toEqual([0, 17, 45]);
    expect([...shuffledByFrame.keys()].sort((a, b) => a - b)).toEqual([0, 17, 45]);

    const rangeHashes = new Map(
      (rangeOutput?.frames ?? []).map((entry) => [entry.frame, entry.contentHash]),
    );

    for (const frame of [0, 17, 45]) {
      const forwardEntry = forwardByFrame.get(frame);
      const shuffledEntry = shuffledByFrame.get(frame);
      expect(forwardEntry, `forward frame ${frame}`).toBeDefined();
      expect(shuffledEntry, `shuffled frame ${frame}`).toBeDefined();
      if (forwardEntry === undefined || shuffledEntry === undefined) continue;

      expect(shuffledEntry.contentHash, `frame ${frame} shuffled hash`).toBe(
        forwardEntry.contentHash,
      );
      expect(Buffer.from(shuffledEntry.png).equals(Buffer.from(forwardEntry.png))).toBe(true);

      // The adapter-produced range is the same pixel program, so its hash must
      // match too (proves the adapter never alters the capture pipeline).
      if (rangeHashes.has(frame)) {
        expect(rangeHashes.get(frame), `frame ${frame} adapter hash`).toBe(
          forwardEntry.contentHash,
        );
      }
    }
  }, 180_000);

  it("A05: per-tab warm-up makes every frame byte-identical across worker layouts", async () => {
    const common = { config: CONFIG, seed: SEED, concurrency: 2, timeoutMs: 180_000 };
    const pairs: readonly (readonly [readonly number[], readonly number[]])[] = [
      [
        [0, 1],
        [1, 0],
      ],
      [
        [17, 45, 0],
        [0, 17, 45],
      ],
    ];

    for (const [left, right] of pairs) {
      const leftResult = await engine.captureFrames({ document, frames: left, options: common });
      const rightResult = await engine.captureFrames({ document, frames: right, options: common });

      const leftByFrame = new Map(leftResult.frames.map((entry) => [entry.frame, entry]));
      const rightByFrame = new Map(rightResult.frames.map((entry) => [entry.frame, entry]));
      expect(leftByFrame.size).toBe(left.length);
      expect(rightByFrame.size).toBe(right.length);

      for (const frame of left) {
        const leftEntry = leftByFrame.get(frame);
        const rightEntry = rightByFrame.get(frame);
        expect(leftEntry, `left frame ${frame}`).toBeDefined();
        expect(rightEntry, `right frame ${frame}`).toBeDefined();
        if (leftEntry === undefined || rightEntry === undefined) continue;
        expect(rightEntry.contentHash, `frame ${frame} hash`).toBe(leftEntry.contentHash);
        expect(
          Buffer.from(rightEntry.png).equals(Buffer.from(leftEntry.png)),
          `frame ${frame} bytes`,
        ).toBe(true);
      }
    }
  }, 240_000);

  it("A06: removes the throwaway Chrome profile after a forced scene failure", async () => {
    const failingEntryPoint = join(workspace, "FailingScene.tsx");
    await writeFile(failingEntryPoint, FAILING_SCENE_SOURCE, "utf8");
    const failingDocument: NativeCompositionDocument = {
      kind: "native-composition",
      ref: `sha256:${"d".repeat(64)}` as ContentHash,
      entryPoint: failingEntryPoint,
    };
    const tempDirsBefore = await listChromeTempDirs();

    await expect(
      engine.captureFrames({
        document: failingDocument,
        // Frame 0 mounts cleanly; the per-tab warm-up also seeks to 0, so the
        // failure happens on the real capture seek to frame 1.
        frames: [1],
        options: { config: CONFIG, seed: SEED, concurrency: 2, timeoutMs: 180_000 },
      }),
    ).rejects.toMatchObject({ code: "NATIVE_READINESS_FAILED" });

    const report = engine.lastCleanupReport();
    expect(report.complete).toBe(true);
    for (const removed of report.removed) {
      expect(existsSync(removed), `still present: ${removed}`).toBe(false);
    }
    expect(await listChromeTempDirs()).toEqual(tempDirsBefore);
  }, 180_000);

  it("A06: removes the throwaway Chrome profile after renders", async () => {
    const report = engine.lastCleanupReport();
    expect(report.complete).toBe(true);
    for (const removed of report.removed) {
      expect(existsSync(removed), `still present: ${removed}`).toBe(false);
    }
    const after = await listChromeTempDirs();
    expect(after).toEqual(chromeTempDirsBefore);
  }, 60_000);
});
