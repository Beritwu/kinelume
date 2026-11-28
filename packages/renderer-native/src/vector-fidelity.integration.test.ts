// M4-01 — real Chrome CDP vector fidelity & determinism proof (RA-20).
//
// Renders three authentic compiled SVG fixtures (breakdance windmill,
// claudeSpeaking, gradient+clipPath composite) through the shipped native host
// composition (`createDefaultNativeHostDocument`) and the unified
// `createNativeRendererAdapter` on a real headless Chrome over raw CDP.
//
// It proves:
//   CF-01..CF-10 — the compiler reports zero capability gaps for supported
//                  assets and fails closed on unsupported ones;
//   RA-20       — multiple frames render as genuinely distinct PNGs and random
//                  seek order ([0,36,72] vs [72,0,36]) is 100% byte-identical.
//
// The suite is unconditional: a missing Chrome binary is a real failure, not a
// silent skip.

import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createEffectModuleRegistry,
  resolveCapabilityEffects,
  type CapabilityInvocationLike,
} from "@motion/core";
import { compileSvgAsset } from "@motion/core/asset-compiler";
import type { FrameClockConfig } from "@motion/browser-runtime/frame-clock";
import { validateVectorSceneData, type VectorSceneData } from "@motion/core/vector-scene";
import type { AdapterRenderParams, ContentHash } from "@motion/core/renderer-adapter";

import { NATIVE_RENDERER_ID, type NativeRenderEngine } from "./contracts.js";
import { createNativeCapabilityEffectModule } from "./host/effect-module.js";
import { createDefaultNativeHostDocument } from "./host-document.js";
import { sha256OfBuffer } from "./hash.js";
import { createNativeRendererAdapter, nativeStillOutputPath } from "./native-adapter.js";
import { createNativeCdpRenderEngine } from "./native-engine.js";
import { hasPngMagic, readPngDimensions } from "./png.js";
import { resolveChromeBinary } from "./cdp-client.js";
import { decodePngRgba } from "./testing/png.js";

const CHROME_BINARY = resolveChromeBinary();
const FPS = 30;
const SEED = "m4-01-vector-fidelity";

/* ------------------------------------------------------------- fixtures */

export const FIXTURE_WINDMILL = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
  <style>
    :root { --sky-top: #bae6fd; --sky-bottom: #38bdf8; --blade: #f59e0b; --hub: #ef4444; --ink: #1f2937; }
    #windmill-body { animation: pop 4.8s ease-out infinite; transform-origin: 0 0; }
    #windmill-blades { animation: spin 4.8s linear infinite; }
    #windmill-squash { animation: squash 4.8s ease-in-out infinite; transform-origin: 0 0; }
    @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(720deg); } }
    @keyframes pop { 0% { transform: translate(0px, 0px); } 25% { transform: translate(0px, -12px); } 50% { transform: translate(0px, 0px); } 100% { transform: translate(0px, 0px); } }
    @keyframes squash { 0%, 100% { transform: scale(1, 1); } 33% { transform: scale(1.15, 0.85); } 66% { transform: scale(0.9, 1.1); } }
  </style>
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="var(--sky-top)" />
      <stop offset="100%" stop-color="var(--sky-bottom)" />
    </linearGradient>
    <g id="blade">
      <path d="M 0 0 L 92 10 L 0 26 Z" fill="var(--blade)" stroke="var(--ink)" stroke-width="2" />
    </g>
  </defs>
  <rect x="0" y="0" width="640" height="360" fill="url(#sky)" />
  <g id="windmill-body" transform="translate(180 204)">
    <g id="windmill-squash">
      <g id="windmill-blades">
        <use href="#blade" transform="rotate(0)" />
        <use href="#blade" transform="rotate(90)" />
        <use href="#blade" transform="rotate(180)" />
        <use href="#blade" transform="rotate(270)" />
      </g>
      <circle cx="0" cy="0" r="9" fill="var(--hub)" stroke="var(--ink)" stroke-width="2" />
    </g>
  </g>
</svg>
`;

export const FIXTURE_CLAUDE_SPEAKING = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 270">
  <style>
    :root { --fur: #d97706; --fur-dark: #b45309; --ink: #111827; --mouth: #7c2d12; --wave: #38bdf8; --note: #a78bfa; --ground: #000000; }
    #body { animation: bob 1.2s ease-in-out infinite; transform-origin: 50% 100%; }
    #mouth { animation: talk 0.4s step-end infinite; transform-origin: 50% 50%; }
    #ear-left { animation: wiggle 0.8s ease-in-out 0s infinite alternate; transform-origin: 50% 100%; }
    #ear-right { animation: wiggle 0.8s ease-in-out 0s infinite alternate; transform-origin: 50% 100%; }
    .wave-1 { animation: waveGrow 1.6s ease-out infinite; }
    .wave-2 { animation: waveGrow 1.6s ease-out 0.2s infinite; }
    .wave-3 { animation: waveGrow 1.6s ease-out 0.4s infinite; }
    .note-1 { animation: noteFloat 2s cubic-bezier(0.42, 0, 0.58, 1) infinite; }
    .note-2 { animation: noteFloat 2s cubic-bezier(0.42, 0, 0.58, 1) 0.3s infinite; }
    #shadow { animation: shadowPulse 1.2s ease-in-out infinite; transform-origin: 50% 50%; }
    @keyframes bob { 0%, 100% { transform: translate(0px, 0px); } 50% { transform: translate(0px, -6px); } }
    @keyframes talk { 0%, 100% { transform: scale(1, 1); } 50% { transform: scale(1.1, 0.6); } }
    @keyframes wiggle { 0% { transform: rotate(-8deg); } 100% { transform: rotate(8deg); } }
    @keyframes waveGrow { from { stroke-dashoffset: 120; } to { stroke-dashoffset: 0; } }
    @keyframes noteFloat { 0% { transform: translate(0px, 0px); opacity: 0.2; } 50% { opacity: 1; } 100% { transform: translate(6px, -18px); opacity: 0; } }
    @keyframes shadowPulse { 0%, 100% { transform: scale(1, 1); } 50% { transform: scale(0.86, 0.7); } }
  </style>
  <ellipse id="shadow" cx="240" cy="238" rx="86" ry="14" fill="var(--ground)" opacity="0.18" />
  <g id="body">
    <ellipse cx="240" cy="160" rx="58" ry="66" fill="var(--fur)" stroke="var(--fur-dark)" stroke-width="3" />
    <path id="mouth" d="M 226 168 Q 240 182 254 168 Z" fill="var(--mouth)" />
    <circle id="ear-left" cx="192" cy="116" r="16" fill="var(--fur-dark)" />
    <circle id="ear-right" cx="288" cy="116" r="16" fill="var(--fur-dark)" />
    <circle cx="222" cy="146" r="5" fill="var(--ink)" />
    <circle cx="258" cy="146" r="5" fill="var(--ink)" />
    <path id="wave-1" class="wave-1" d="M 306 120 Q 330 140 306 160" stroke="var(--wave)" stroke-width="5" fill="none" stroke-dasharray="120" />
    <path id="wave-2" class="wave-2" d="M 322 108 Q 352 140 322 172" stroke="var(--wave)" stroke-width="5" fill="none" stroke-dasharray="140" />
    <path id="wave-3" class="wave-3" d="M 338 96 Q 374 140 338 184" stroke="var(--wave)" stroke-width="5" fill="none" stroke-dasharray="160" />
    <path id="note-1" class="note-1" d="M 360 84 L 382 74 L 382 92 L 360 102 Z" fill="var(--note)" />
    <path id="note-2" class="note-2" d="M 396 60 L 418 50 L 418 68 L 396 78 Z" fill="var(--note)" />
  </g>
</svg>
`;

export const FIXTURE_GRADIENT_CLIP = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">
  <style>
    :root { --a: #6366f1; --b: #22d3ee; }
    #badge { animation: float 2s ease-in-out infinite; transform-origin: 50% 50%; }
    @keyframes float { 0%, 100% { transform: translate(0, 0); } 50% { transform: translate(0, -8px); } }
  </style>
  <defs>
    <linearGradient id="grad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="var(--a)" />
      <stop offset="100%" stop-color="var(--b)" />
    </linearGradient>
    <clipPath id="round"><rect x="80" y="50" width="160" height="80" rx="18" /></clipPath>
    <g id="spark"><path d="M 0 0 L 12 6 L 0 12 Z" fill="#fde047" /></g>
  </defs>
  <g id="badge" transform="translate(0 0)" clip-path="url(#round)">
    <rect x="80" y="50" width="160" height="80" fill="url(#grad)" />
    <use href="#spark" transform="translate(110 84)" />
    <use href="#spark" transform="translate(200 84)" />
  </g>
</svg>
`;

/* ------------------------------------------------------- render harness */

interface FixtureRuntime {
  readonly adapter: ReturnType<typeof createNativeRendererAdapter>;
  readonly config: FrameClockConfig;
  readonly params: AdapterRenderParams;
  readonly outputRoot: string;
}

interface RenderedFrame {
  readonly hash: ContentHash;
  readonly bytes: Buffer;
}

describe("M4-01 vector asset compiler — real Chrome CDP fidelity (RA-20)", () => {
  let workspace: string;
  let engine: NativeRenderEngine;
  const effectRegistry = createEffectModuleRegistry([
    createNativeCapabilityEffectModule({ bindingId: NATIVE_RENDERER_ID }),
  ]);

  function inputPropsFor(scene: VectorSceneData, instanceKey: string, config: FrameClockConfig) {
    const invocation: CapabilityInvocationLike = {
      capabilityId: "vcg.vector.scene",
      version: "1",
      params: {
        width: config.width,
        height: config.height,
        x: 0,
        y: 0,
        zIndex: 0,
        instanceKey,
        scene,
      },
      time: { atFrame: 0, durationInFrames: config.durationInFrames },
    };
    const resolved = resolveCapabilityEffects({
      bindingId: NATIVE_RENDERER_ID,
      registry: effectRegistry,
      invocations: [invocation],
    });
    return { seed: SEED, ...resolved.inputProps };
  }

  async function makeRuntime(
    name: string,
    scene: VectorSceneData,
    config: FrameClockConfig,
  ): Promise<FixtureRuntime> {
    const outputRoot = join(workspace, name);
    await mkdir(outputRoot, { recursive: true });
    const document = createDefaultNativeHostDocument({
      inputProps: inputPropsFor(scene, name, config),
    });
    const adapter = createNativeRendererAdapter({
      outputRoot,
      document,
      engine,
      concurrency: 2,
      timeoutMs: 300_000,
    });
    return {
      adapter,
      config,
      params: { config, seed: SEED },
      outputRoot,
    };
  }

  async function renderFrame(runtime: FixtureRuntime, frame: number): Promise<RenderedFrame> {
    const output = await runtime.adapter.renderStill(frame, runtime.params);
    const bytes = await readFile(nativeStillOutputPath(runtime.outputRoot, frame));
    expect(hasPngMagic(bytes), `frame ${frame} PNG magic`).toBe(true);
    expect(readPngDimensions(bytes), `frame ${frame} dimensions`).toEqual({
      width: runtime.config.width,
      height: runtime.config.height,
    });
    expect(sha256OfBuffer(bytes), `frame ${frame} content hash`).toBe(output.contentHash);
    return { hash: output.contentHash, bytes };
  }

  function assertNonBlank(bytes: Buffer, width: number, height: number, label: string): void {
    const decoded = decodePngRgba(bytes);
    expect(decoded.width).toBe(width);
    expect(decoded.height).toBe(height);
    const first = [decoded.rgba[0], decoded.rgba[1], decoded.rgba[2]] as const;
    let varied = false;
    for (let index = 4; index < decoded.rgba.length; index += 16) {
      if (
        decoded.rgba[index] !== first[0] ||
        decoded.rgba[index + 1] !== first[1] ||
        decoded.rgba[index + 2] !== first[2]
      ) {
        varied = true;
        break;
      }
    }
    expect(varied, `${label} rendered a uniform blank frame`).toBe(true);
  }

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "vm-m4-01-vector-fidelity-"));
    // Keep throwaway Chrome profiles inside this suite's workspace so the
    // global `/tmp/motion-native-chrome-*` sweep in the sibling native-cdp
    // suite never observes (or races) this suite's profiles.
    const chromeTempRoot = join(workspace, "chrome-temp");
    await mkdir(chromeTempRoot, { recursive: true });
    engine = createNativeCdpRenderEngine({
      ...(CHROME_BINARY === null ? {} : { chromeBinary: CHROME_BINARY }),
      concurrency: 2,
      timeoutMs: 300_000,
      tempRoot: chromeTempRoot,
    });
  }, 300_000);

  afterAll(async () => {
    if (engine !== undefined) await engine.dispose();
    if (workspace !== undefined) await rm(workspace, { recursive: true, force: true });
  });

  it("has a real Chrome binary available (unconditional suite)", () => {
    expect(CHROME_BINARY).not.toBeNull();
  });

  it("compiles & renders the breakdance windmill with 0 gaps and distinct frames", async () => {
    const compiled = compileSvgAsset(FIXTURE_WINDMILL, {
      fps: FPS,
      assetId: "breakdance_windmill",
    });
    expect(compiled.capabilityGaps).toEqual([]);
    expect(compiled.report.passed).toBe(true);
    expect(compiled.report.checks).toHaveLength(10);

    const config: FrameClockConfig = {
      fps: FPS,
      durationInFrames: 144,
      width: 640,
      height: 360,
    };
    const runtime = await makeRuntime("windmill", compiled.scene, config);
    const frames = [0, 18, 36, 72, 108];
    const rendered: RenderedFrame[] = [];
    for (const frame of frames) {
      const result = await renderFrame(runtime, frame);
      assertNonBlank(result.bytes, config.width, config.height, `windmill frame ${frame}`);
      rendered.push(result);
    }
    expect(new Set(rendered.map((entry) => entry.hash)).size).toBe(frames.length);
  }, 300_000);

  it("is 100% byte-identical across random seek order [0,36,72] vs [72,0,36]", async () => {
    const compiled = compileSvgAsset(FIXTURE_WINDMILL, { fps: FPS });
    const config: FrameClockConfig = {
      fps: FPS,
      durationInFrames: 144,
      width: 640,
      height: 360,
    };
    const runtime = await makeRuntime("windmill-seek", compiled.scene, config);
    const order = [0, 36, 72];
    const shuffledOrder = [72, 0, 36];

    const forward = new Map<number, RenderedFrame>();
    for (const frame of order) forward.set(frame, await renderFrame(runtime, frame));
    const shuffled = new Map<number, RenderedFrame>();
    for (const frame of shuffledOrder) shuffled.set(frame, await renderFrame(runtime, frame));

    for (const frame of order) {
      const left = forward.get(frame);
      const right = shuffled.get(frame);
      expect(left, `forward frame ${frame}`).toBeDefined();
      expect(right, `shuffled frame ${frame}`).toBeDefined();
      if (left === undefined || right === undefined) continue;
      expect(right.hash, `frame ${frame} SHA-256 across seek orders`).toBe(left.hash);
      expect(
        Buffer.from(right.bytes).equals(Buffer.from(left.bytes)),
        `frame ${frame} bytes across seek orders`,
      ).toBe(true);
      expect(sha256OfBuffer(right.bytes)).toBe(left.hash);
    }
    expect(new Set([...forward.values()].map((entry) => entry.hash)).size).toBe(order.length);
  }, 300_000);

  it("compiles & renders claudeSpeaking with staggered motion and 0 gaps", async () => {
    const compiled = compileSvgAsset(FIXTURE_CLAUDE_SPEAKING, {
      fps: FPS,
      assetId: "claudeSpeaking",
    });
    expect(compiled.capabilityGaps).toEqual([]);
    expect(compiled.report.passed).toBe(true);
    expect(compiled.animationsById["wave-2"]?.delayFrames).toBe(6);
    expect(compiled.animationsById["wave-3"]?.delayFrames).toBe(12);

    const config: FrameClockConfig = {
      fps: FPS,
      durationInFrames: 60,
      width: 480,
      height: 270,
    };
    const runtime = await makeRuntime("claude-speaking", compiled.scene, config);
    const frames = [0, 6, 12, 18, 24];
    const rendered: RenderedFrame[] = [];
    for (const frame of frames) {
      const result = await renderFrame(runtime, frame);
      assertNonBlank(result.bytes, config.width, config.height, `claudeSpeaking frame ${frame}`);
      rendered.push(result);
    }
    expect(new Set(rendered.map((entry) => entry.hash)).size).toBe(frames.length);
  }, 300_000);

  it("compiles & renders linearGradient + clipPath + staticTransform + use cleanly", async () => {
    const compiled = compileSvgAsset(FIXTURE_GRADIENT_CLIP, { fps: FPS, assetId: "gradient-clip" });
    expect(compiled.capabilityGaps).toEqual([]);
    expect(compiled.report.passed).toBe(true);

    const config: FrameClockConfig = {
      fps: FPS,
      durationInFrames: 60,
      width: 320,
      height: 180,
    };
    const runtime = await makeRuntime("gradient-clip", compiled.scene, config);
    const frames = [0, 15, 30];
    const rendered: RenderedFrame[] = [];
    for (const frame of frames) {
      const result = await renderFrame(runtime, frame);
      assertNonBlank(result.bytes, config.width, config.height, `gradient-clip frame ${frame}`);
      rendered.push(result);
    }
    expect(new Set(rendered.map((entry) => entry.hash)).size).toBe(frames.length);
  }, 300_000);

  it("fails closed: <filter><feTurbulence> is an explicit gap and `waves` is rejected", () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
        <defs><filter id="noise"><feTurbulence baseFrequency="0.9" numOctaves="2" /></filter></defs>
        <rect x="0" y="0" width="100" height="100" fill="#22d3ee" filter="url(#noise)" />
      </svg>`;
    const compiled = compileSvgAsset(svg, { fps: FPS });
    expect(compiled.capabilityGaps.map((gap) => gap.code)).toContain("svg-filter-unsupported");
    expect(compiled.report.passed).toBe(false);
    expect(compiled.scene.nodes[0]?.animate).toBeUndefined();

    const rejected = validateVectorSceneData({
      viewBoxWidth: 100,
      viewBoxHeight: 100,
      nodes: [],
      waves: [],
    });
    expect(rejected.valid).toBe(false);
    expect(rejected.issues.map((issue) => issue.path)).toContain("scene.waves");
  });
});
