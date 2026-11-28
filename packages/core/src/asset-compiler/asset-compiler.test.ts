import { describe, expect, it } from "vitest";

import { compileSvgAsset } from "./svg-compiler.js";
import { CONVERSION_FIDELITY_CHECK_IDS } from "./contract.js";
import {
  evaluateNodeTransform,
  type VectorAnimTrack,
  type VectorSceneNode,
} from "../vector-scene/contract.js";

function trackValues(track: VectorAnimTrack | undefined): number[] {
  return Array.isArray(track) ? track.map((keyframe) => keyframe.value) : [];
}

const FIXTURE_WINDMILL = `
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

const FIXTURE_CLAUDE_SPEAKING = `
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

const FIXTURE_GRADIENT_CLIP = `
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

function findNode(nodes: readonly VectorSceneNode[], id: string): VectorSceneNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.children !== undefined) {
      const found = findNode(node.children, id);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

describe("M4-01 asset compiler — structured SVG/CSS compilation", () => {
  it("compiles the breakdance windmill losslessly (defs/use/static transform/CSS vars)", () => {
    const result = compileSvgAsset(FIXTURE_WINDMILL, { fps: 30, assetId: "breakdance_windmill" });
    expect(result.capabilityGaps).toEqual([]);
    expect(result.report.passed).toBe(true);
    expect(result.report.checks.map((entry) => entry.id)).toEqual([
      ...CONVERSION_FIDELITY_CHECK_IDS,
    ]);

    expect(result.scene.viewBoxWidth).toBe(640);
    expect(result.scene.defs?.map((def) => def.id)).toEqual(["sky", "blade"]);
    const blades = findNode(result.scene.nodes, "windmill-blades");
    expect(blades).toBeDefined();
    const body = findNode(result.scene.nodes, "windmill-body");
    expect(body?.staticTransform).toBe("translate(180 204)");

    const spin = result.animationsById["windmill-blades"];
    expect(spin?.loopFrames).toBe(144);
    expect(spin?.rotateDeg).toEqual([
      { frame: 0, value: 0, ease: "linear" },
      { frame: 144, value: 720, ease: "linear" },
    ]);
    const pop = result.animationsById["windmill-body"];
    expect(trackValues(pop?.ty)).toContain(-12);
    const squash = result.animationsById["windmill-squash"];
    expect(trackValues(squash?.scaleX)).toContain(1.15);
    expect(trackValues(squash?.scaleY)).toContain(0.85);
  });

  it("compiles the claudeSpeaking character with staggered delays and dash growth", () => {
    const result = compileSvgAsset(FIXTURE_CLAUDE_SPEAKING, { fps: 30 });
    expect(result.capabilityGaps).toEqual([]);
    expect(result.report.passed).toBe(true);

    expect(result.animationsById["body"]?.ty).toBeDefined();
    expect(result.animationsById["mouth"]?.scaleY).toBeDefined();
    expect(result.animationsById["ear-left"]?.direction).toBe("alternate");
    expect(result.animationsById["wave-2"]?.delayFrames).toBe(6);
    expect(result.animationsById["wave-3"]?.delayFrames).toBe(12);
    expect(result.animationsById["wave-1"]?.strokeDashoffset).toEqual([
      { frame: 0, value: 120, ease: "easeOut" },
      { frame: 48, value: 0, ease: "easeOut" },
    ]);
    expect(result.animationsById["note-2"]?.delayFrames).toBe(9);
    expect(result.animationsById["note-1"]?.opacity).toBeDefined();
  });

  it("compiles linearGradient + clipPath + staticTransform + use losslessly", () => {
    const result = compileSvgAsset(FIXTURE_GRADIENT_CLIP, { fps: 30 });
    expect(result.capabilityGaps).toEqual([]);
    expect(result.report.passed).toBe(true);
    const ids = result.scene.defs?.map((def) => def.id) ?? [];
    expect(ids).toContain("grad");
    expect(ids).toContain("round");
    expect(ids).toContain("spark");
    const badge = findNode(result.scene.nodes, "badge");
    expect(badge?.staticTransform).toBe("translate(0 0)");
    expect(badge?.clipPath).toBe("url(#round)");
    expect(result.animationsById["badge"]?.loopFrames).toBe(60);
  });

  it("surfaces <filter><feTurbulence> as a capability gap, never as generic bobbing", () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
        <defs><filter id="noise"><feTurbulence baseFrequency="0.9" numOctaves="2" /></filter></defs>
        <rect x="0" y="0" width="100" height="100" fill="#22d3ee" filter="url(#noise)" />
      </svg>`;
    const result = compileSvgAsset(svg, { fps: 30 });
    const codes = result.capabilityGaps.map((gap) => gap.code);
    expect(codes).toContain("svg-filter-unsupported");
    expect(result.capabilityGaps.some((gap) => gap.feature.includes("feTurbulence"))).toBe(true);
    expect(result.report.passed).toBe(false);
    expect(result.scene.nodes[0]?.animate).toBeUndefined();
  });

  it("surfaces unresolved CSS custom properties instead of dropping them silently", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">
      <rect x="0" y="0" width="10" height="10" fill="var(--missing)" />
    </svg>`;
    const result = compileSvgAsset(svg);
    expect(result.capabilityGaps.map((gap) => gap.code)).toContain("css-var-unresolved");
    expect(result.report.checks.find((check) => check.id === "CF-02")?.passed).toBe(false);
  });

  it("evaluates compiled tracks deterministically at random frames", () => {
    const result = compileSvgAsset(FIXTURE_WINDMILL, { fps: 30 });
    const blades = findNode(result.scene.nodes, "windmill-blades");
    expect(blades).toBeDefined();
    const node = blades as unknown as Parameters<typeof evaluateNodeTransform>[0];
    const forward = [0, 36, 72].map((frame) => evaluateNodeTransform(node, frame));
    const shuffled = [72, 0, 36].map((frame) => evaluateNodeTransform(node, frame));
    expect(shuffled[1]).toEqual(forward[0]);
    expect(shuffled[2]).toEqual(forward[1]);
    expect(shuffled[0]).toEqual(forward[2]);
    expect(forward[1]!.rotateDeg).toBe(180);
  });

  it("does not inject spurious transform stops for partial-property keyframes", () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
        <style>
          #dot { animation: partial 2s linear infinite; }
          @keyframes partial {
            0% { transform: translate(10px, 0px); opacity: 0; }
            50% { opacity: 1; }
            100% { transform: translate(0px, 0px); opacity: 1; }
          }
        </style>
        <rect id="dot" x="0" y="0" width="10" height="10" fill="#ffffff" />
      </svg>`;
    const result = compileSvgAsset(svg, { fps: 30 });
    expect(result.capabilityGaps).toEqual([]);
    const animation = result.animationsById["dot"];
    expect(animation).toBeDefined();
    if (animation === undefined) return;

    // Transform is authored at 0% and 100% only: the 50% stop (opacity only)
    // must NOT create an identity `(0, 0)` translation keyframe at frame 30.
    const tx = animation.tx as readonly { frame: number; value: number }[];
    expect(tx.map((keyframe) => keyframe.frame)).toEqual([0, 60]);
    expect(tx.map((keyframe) => keyframe.value)).toEqual([10, 0]);

    // Opacity is authored at all three stops and must remain complete.
    const opacity = animation.opacity as readonly { frame: number; value: number }[];
    expect(opacity.map((keyframe) => keyframe.frame)).toEqual([0, 30, 60]);
    expect(opacity.map((keyframe) => keyframe.value)).toEqual([0, 1, 1]);
  });
});
