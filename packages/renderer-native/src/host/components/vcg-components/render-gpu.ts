// ACR-HOST-COMPOSITE-001 + Blueprints 09 & 10 — Frame-pure WebGL2 / GLSL ES 3.00
// shader renderers for Mainline B I-3 (`VCG-05`, `VCG-06`, `VCG-07`, `VCG-08`).
//
// Invariants enforced:
//   * Pure function of `(props, frame, fps, seed)` — ZERO `Date.now`, `performance.now`,
//     `Math.random`, `fetch`, `XMLHttpRequest`, or mutable cross-frame state (`I-1`, `I-6`).
//   * Single-context reuse inside Chrome (never exceeds Chromium's 16-context limit).
//   * High-dynamic-range linear shader math with Schlick Fresnel, Beer-Lambert volumetric
//     absorption `exp(-sigma * d)`, smooth-minimum `smin`, AgX/ACES/Neutral tone mapping,
//     and TPDF 8-bit dither (`09` §3.3, `10` §3).
//   * Synchronous `canvas.toDataURL("image/png")` capture in browser so Remotion `renderStill`
//     / `renderFrames` captures exact GPU pixels on both SwiftShader and NVIDIA Tesla T4
//     (`ANGLE Vulkan`), with a deterministic SVG preview fallback only in DOM-less Node SSR.

import { createElement } from "react";
import type {
  VcgMaterialGlassProps,
  VcgMaterialLiquidSdfProps,
  VcgMaterialPbrSurfaceProps,
  VcgPostCinematicChainProps,
  VcgSdfField2dProps,
  VcgWaterSurfaceProps,
} from "@motion/core/frame-component";

import { clamp01, easeInOutCubic, parseHexRgb01 } from "./math.js";

/* ------------------------------------------------ WebGL2 shader runtime */

interface MinimalGl2 {
  readonly VERTEX_SHADER: number;
  readonly FRAGMENT_SHADER: number;
  readonly COMPILE_STATUS: number;
  readonly LINK_STATUS: number;
  readonly ARRAY_BUFFER: number;
  readonly STATIC_DRAW: number;
  readonly FLOAT: number;
  readonly TRIANGLES: number;
  readonly COLOR_BUFFER_BIT: number;
  createShader(type: number): unknown;
  shaderSource(shader: unknown, source: string): void;
  compileShader(shader: unknown): void;
  getShaderParameter(shader: unknown, pname: number): unknown;
  getShaderInfoLog(shader: unknown): string | null;
  deleteShader(shader: unknown): void;
  createProgram(): unknown;
  deleteProgram(program: unknown): void;
  attachShader(program: unknown, shader: unknown): void;
  linkProgram(program: unknown): void;
  getProgramParameter(program: unknown, pname: number): unknown;
  getProgramInfoLog(program: unknown): string | null;
  useProgram(program: unknown): void;
  createBuffer(): unknown;
  bindBuffer(target: number, buffer: unknown): void;
  bufferData(target: number, data: Float32Array, usage: number): void;
  getAttribLocation(program: unknown, name: string): number;
  enableVertexAttribArray(index: number): void;
  vertexAttribPointer(
    index: number,
    size: number,
    type: number,
    normalized: boolean,
    stride: number,
    offset: number,
  ): void;
  getUniformLocation(program: unknown, name: string): unknown;
  uniform1f(loc: unknown, x: number): void;
  uniform1i(loc: unknown, x: number): void;
  uniform2f(loc: unknown, x: number, y: number): void;
  uniform3f(loc: unknown, x: number, y: number, z: number): void;
  uniform4f(loc: unknown, x: number, y: number, z: number, w: number): void;
  viewport(x: number, y: number, width: number, height: number): void;
  clearColor(r: number, g: number, b: number, a: number): void;
  clear(mask: number): void;
  drawArrays(mode: number, first: number, count: number): void;
  finish(): void;
  isContextLost?(): boolean;
}

interface MinimalCanvas {
  width: number;
  height: number;
  getContext(id: string, attrs?: Record<string, unknown>): unknown;
  toDataURL(mime: string): string;
}

interface GlRuntimeCache {
  readonly canvas: MinimalCanvas;
  readonly gl: MinimalGl2;
  readonly quadBuffer: unknown;
  readonly programs: Map<string, unknown>;
}

let sharedGlRuntime: GlRuntimeCache | null | undefined;

const FULLSCREEN_VERT = `#version 300 es
precision highp float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

function acquireGlRuntime(): GlRuntimeCache | null {
  const doc = (
    globalThis as unknown as {
      document?: { createElement?: (tag: string) => MinimalCanvas };
    }
  ).document;
  if (typeof doc?.createElement !== "function") {
    return null;
  }
  if (sharedGlRuntime !== undefined && sharedGlRuntime !== null) {
    if (sharedGlRuntime.gl.isContextLost?.() === true) {
      sharedGlRuntime = undefined;
    } else {
      return sharedGlRuntime;
    }
  }
  const canvas = doc.createElement("canvas");
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
  }) as MinimalGl2 | null;
  if (!gl || gl.isContextLost?.() === true) {
    sharedGlRuntime = undefined;
    throw new Error(
      "VCG_WEBGL2_UNAVAILABLE: Browser environment could not acquire an active WebGL2 context (fail-closed I-3)",
    );
  }
  const quadBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
    gl.STATIC_DRAW,
  );
  sharedGlRuntime = {
    canvas,
    gl,
    quadBuffer,
    programs: new Map(),
  };
  return sharedGlRuntime;
}

/** Test-only helper to clear cached WebGL2 state between unit test cases. */
export function resetVcgGpuRuntimeForTests(): void {
  sharedGlRuntime = undefined;
}

function getOrCompileProgram(runtime: GlRuntimeCache, key: string, fragSource: string): unknown {
  const existing = runtime.programs.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const { gl } = runtime;
  const vs = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vs, FULLSCREEN_VERT);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(vs) ?? "vertex compile error";
    gl.deleteShader(vs);
    throw new Error(`VCG_GLSL_COMPILE_ERROR [${key}:vs]: ${log}`);
  }
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fs, fragSource);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(fs) ?? "fragment compile error";
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(`VCG_GLSL_COMPILE_ERROR [${key}:fs]: ${log}`);
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? "link error";
    gl.deleteProgram(prog);
    throw new Error(`VCG_GLSL_LINK_ERROR [${key}]: ${log}`);
  }
  runtime.programs.set(key, prog);
  return prog;
}

function renderQuadToDataUri(
  key: string,
  fragSource: string,
  width: number,
  height: number,
  setUniforms: (gl: MinimalGl2, prog: unknown) => void,
): string | null {
  const runtime = acquireGlRuntime();
  if (runtime === null) {
    return null;
  }
  const w = Math.max(16, Math.min(2048, Math.round(width)));
  const h = Math.max(16, Math.min(2048, Math.round(height)));
  const { canvas, gl, quadBuffer } = runtime;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== h) canvas.height = h;

  const prog = getOrCompileProgram(runtime, key, fragSource);
  gl.viewport(0, 0, w, h);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  const posLoc = gl.getAttribLocation(prog, "a_pos");
  gl.enableVertexAttribArray(posLoc);
  gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

  gl.uniform2f(gl.getUniformLocation(prog, "u_res"), w, h);
  setUniforms(gl, prog);

  gl.drawArrays(gl.TRIANGLES, 0, 6);
  gl.finish();
  return canvas.toDataURL("image/png");
}

function colorUniform3(
  gl: MinimalGl2,
  prog: unknown,
  name: string,
  hex: string | undefined,
  fallback: string,
): void {
  const rgb = parseHexRgb01(hex, fallback);
  gl.uniform3f(gl.getUniformLocation(prog, name), rgb.r, rgb.g, rgb.b);
}

/* ------------------------------------------- shared GLSL color/dither tail */

const GLSL_COLOR_HELPERS = `
vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 toneMapACES(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 toneMapAgX(vec3 col) {
  mat3 agxMat = mat3(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  vec3 v = agxMat * max(col, vec3(1e-6));
  v = clamp(log2(v) * 0.08 + 0.55, 0.0, 1.0);
  v = v * v * (3.0 - 2.0 * v);
  return clamp(v, 0.0, 1.0);
}

float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float tpdfDither(vec2 fragCoord, float seedPhase) {
  float r1 = hash13(vec3(fragCoord, seedPhase));
  float r2 = hash13(vec3(fragCoord + vec2(17.0, 59.0), seedPhase + 1.0));
  return (r1 - r2) / 255.0;
}
`;

/* ------------------------------------------- VCG-05: vcg.sdf.field2d */

const SDF_FIELD2D_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_res;
uniform float u_phase;
uniform int u_preset;
uniform int u_nodes;
uniform float u_smooth;
uniform float u_glow;
uniform vec3 u_primary;
uniform vec3 u_secondary;
uniform vec3 u_bg;
uniform float u_bgAlpha;
uniform float u_seedPhase;

${GLSL_COLOR_HELPERS}

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / max(k, 0.001);
  return min(a, b) - h * h * k * 0.25;
}

float sdBox(vec2 p, vec2 b, float r) {
  vec2 d = abs(p) - b + vec2(r);
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;
}

void main() {
  vec2 p = (v_uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0) * 2.0;
  float d = 10.0;
  float blendAcc = 0.0;

  if (u_preset == 1) {
    // grid-pulse
    for (int i = 0; i < 9; i++) {
      if (i >= u_nodes + 3) break;
      float fx = float(i % 3) - 1.0;
      float fy = float(i / 3) - 1.0;
      float pulse = 0.14 + 0.04 * sin(u_phase * 2.0 + float(i) * 0.9);
      vec2 center = vec2(fx * 0.44, fy * 0.38);
      float di = sdBox(p - center, vec2(pulse), 0.05);
      d = smin(d, di, u_smooth);
      blendAcc += exp(-max(di, 0.0) * 4.0) * (float(i) / 8.0);
    }
  } else if (u_preset == 2) {
    // dual-core
    vec2 c1 = vec2(-0.34 * cos(u_phase), 0.14 * sin(u_phase * 1.5));
    vec2 c2 = -c1;
    float d1 = length(p - c1) - 0.28;
    float d2 = sdBox(p - c2, vec2(0.24), 0.06);
    d = smin(d1, d2, u_smooth * 1.35);
    blendAcc = smoothstep(-0.4, 0.4, p.x);
  } else {
    // metaball-orbit
    for (int i = 0; i < 12; i++) {
      if (i >= u_nodes) break;
      float fi = float(i);
      float ang = u_phase + fi * (6.2831853 / float(max(u_nodes, 1)));
      float rad = 0.34 + 0.12 * sin(u_phase * 1.3 + fi * 1.7);
      vec2 center = vec2(cos(ang), sin(ang * 0.9)) * rad;
      float r = 0.16 + 0.03 * cos(fi * 2.1 + u_phase);
      float di = length(p - center) - r;
      d = smin(d, di, u_smooth);
      blendAcc += (fi / float(max(u_nodes - 1, 1))) * exp(-max(di, 0.0) * 3.0);
    }
    blendAcc = clamp(blendAcc / float(max(u_nodes, 1)) * 2.0, 0.0, 1.0);
  }

  vec3 c1 = srgbToLinear(u_primary);
  vec3 c2 = srgbToLinear(u_secondary);
  vec3 bg = srgbToLinear(u_bg);
  vec3 fieldCol = mix(c1, c2, clamp(blendAcc, 0.0, 1.0));

  float aa = 2.5 / max(min(u_res.x, u_res.y), 1.0);
  float fillMask = 1.0 - smoothstep(-aa, aa, d);
  float rim = exp(-abs(d) * 28.0) * 0.9;
  float halo = exp(-max(d, 0.0) * 4.5) * u_glow * 0.55;

  vec3 hdr = bg * u_bgAlpha + fieldCol * (fillMask * 0.92 + halo) + mix(c2, vec3(1.0), 0.55) * rim;
  vec3 mapped = pow(toneMapACES(hdr), vec3(1.0 / 2.2));
  mapped += vec3(tpdfDither(gl_FragCoord.xy, u_seedPhase));
  float outAlpha = clamp(max(u_bgAlpha, max(fillMask, halo)), 0.0, 1.0);
  outColor = vec4(clamp(mapped, 0.0, 1.0), outAlpha);
}
`;

export function renderVcgSdfField2d(
  props: VcgSdfField2dProps,
  frame: number,
  fps: number,
  seed: number,
): unknown {
  const { width, height } = props;
  const presetIdx = props.preset === "grid-pulse" ? 1 : props.preset === "dual-core" ? 2 : 0;
  const nodes = props.nodeCount ?? 5;
  const smooth = props.smoothRadius ?? 0.28;
  const glow = props.glowIntensity ?? 0.85;
  const speed = props.orbitSpeed ?? 1;
  const phase = (frame / Math.max(1, fps)) * speed * 1.65;
  const isTransparent = props.background === "transparent";
  const bgHex = isTransparent ? "#090614" : (props.background ?? "#090614");

  const dataUri = renderQuadToDataUri(
    "vcg.sdf.field2d",
    SDF_FIELD2D_FRAG,
    width,
    height,
    (gl, p) => {
      gl.uniform1f(gl.getUniformLocation(p, "u_phase"), phase);
      gl.uniform1i(gl.getUniformLocation(p, "u_preset"), presetIdx);
      gl.uniform1i(gl.getUniformLocation(p, "u_nodes"), nodes);
      gl.uniform1f(gl.getUniformLocation(p, "u_smooth"), smooth);
      gl.uniform1f(gl.getUniformLocation(p, "u_glow"), glow);
      colorUniform3(gl, p, "u_primary", props.primaryColor, "#a855f7");
      colorUniform3(gl, p, "u_secondary", props.secondaryColor, "#38bdf8");
      colorUniform3(gl, p, "u_bg", bgHex, "#090614");
      gl.uniform1f(gl.getUniformLocation(p, "u_bgAlpha"), isTransparent ? 0 : 1);
      gl.uniform1f(gl.getUniformLocation(p, "u_seedPhase"), (seed % 997) + frame * 0.37);
    },
  );

  if (dataUri !== null) {
    return createElement("img", {
      src: dataUri,
      alt: "",
      width,
      height,
      style: { width, height, display: "block" },
    });
  }

  // Deterministic Node SSR fallback (used only when `document` is absent in Node unit tests).
  return createElement(
    "svg",
    {
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      "data-vcg-operator": "vcg.sdf.field2d",
      "data-phase": phase.toFixed(4),
    },
    !isTransparent ? createElement("rect", { width, height, fill: bgHex }) : null,
    createElement("circle", {
      cx: (width * (0.5 + 0.18 * Math.cos(phase))).toFixed(2),
      cy: (height * (0.5 + 0.14 * Math.sin(phase))).toFixed(2),
      r: (Math.min(width, height) * (0.18 + smooth * 0.15)).toFixed(2),
      fill: props.primaryColor ?? "#a855f7",
      opacity: clamp01(0.55 + glow * 0.2),
    }),
  );
}

/* ------------------------------------------- VCG-06: vcg.material.glass */

const MATERIAL_GLASS_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_res;
uniform float u_phase;
uniform float u_ior;
uniform float u_dispersion;
uniform float u_roughness;
uniform float u_frost;
uniform float u_tiltRad;
uniform vec3 u_tint;
uniform vec3 u_rim;
uniform vec3 u_bg;
uniform float u_bgAlpha;
uniform float u_seedPhase;

${GLSL_COLOR_HELPERS}

mat2 rot2(float a) {
  float c = cos(a), s = sin(a);
  return mat2(c, -s, s, c);
}

float sdRoundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

float mapGlass(vec3 p) {
  p.xz = rot2(u_tiltRad + 0.22 * sin(u_phase)) * p.xz;
  p.yz = rot2(-0.16 + 0.08 * cos(u_phase * 0.8)) * p.yz;
  return sdRoundBox(p, vec3(0.95, 0.56, 0.075), 0.065);
}

vec3 calcNormal(vec3 p) {
  vec2 e = vec2(0.002, 0.0);
  return normalize(vec3(
    mapGlass(p + e.xyy) - mapGlass(p - e.xyy),
    mapGlass(p + e.yxy) - mapGlass(p - e.yxy),
    mapGlass(p + e.yyx) - mapGlass(p - e.yyx)
  ));
}

vec3 backdropField(vec2 uv, float phase) {
  vec3 base = srgbToLinear(u_bg);
  vec2 p = uv * 2.0 - 1.0;
  float orb1 = exp(-length(p - vec2(-0.38 + 0.2 * sin(phase), 0.18)) * 2.8);
  float orb2 = exp(-length(p - vec2(0.42 - 0.18 * cos(phase * 0.9), -0.22)) * 3.1);
  float grid = smoothstep(0.96, 1.0, max(cos(p.x * 18.0), cos(p.y * 12.0))) * 0.08;
  return base + srgbToLinear(u_tint) * (orb1 * 0.95 + grid) + srgbToLinear(u_rim) * (orb2 * 0.85);
}

void main() {
  vec2 aspectUv = (v_uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  vec3 ro = vec3(0.0, 0.0, 2.65);
  vec3 rd = normalize(vec3(aspectUv, -1.45));

  vec3 bgCol = backdropField(v_uv, u_phase);
  float t = 0.0;
  bool hit = false;
  for (int i = 0; i < 48; i++) {
    vec3 pos = ro + rd * t;
    float d = mapGlass(pos);
    if (d < 0.0015) {
      hit = true;
      break;
    }
    t += d;
    if (t > 5.0) break;
  }

  vec3 hdr = bgCol * u_bgAlpha;
  float outAlpha = u_bgAlpha;

  if (hit) {
    vec3 pos = ro + rd * t;
    vec3 n = calcNormal(pos);
    vec3 v = -rd;
    float cosTheta = clamp(dot(n, v), 0.0, 1.0);

    // Schlick Fresnel F0 from physical index of refraction (u_ior).
    float f0 = pow((u_ior - 1.0) / (u_ior + 1.0), 2.0);
    float fresnel = f0 + (1.0 - f0) * pow(1.0 - cosTheta, 5.0);

    // Chromatic dispersion + frosted micro-offset across R/G/B channels.
    vec2 refrBase = n.xy * ((1.0 - 1.0 / u_ior) * 0.42);
    float frostBlur = (u_frost * 0.025) + (u_roughness * 0.015);
    vec3 refrR = backdropField(v_uv - refrBase * (1.0 - u_dispersion) + vec2(frostBlur, 0.0), u_phase);
    vec3 refrG = backdropField(v_uv - refrBase, u_phase);
    vec3 refrB = backdropField(v_uv - refrBase * (1.0 + u_dispersion) - vec2(0.0, frostBlur), u_phase);
    vec3 transmitted = vec3(refrR.r, refrG.g, refrB.b);

    // Beer-Lambert slab absorption.
    float slabPath = 0.22 / max(cosTheta, 0.22);
    vec3 absorb = exp(-(vec3(1.0) - srgbToLinear(u_tint)) * slabPath * 2.4);
    transmitted *= absorb;

    // Dual studio specular highlights + rim glow.
    vec3 l1 = normalize(vec3(0.55, 0.72, 0.68));
    vec3 l2 = normalize(vec3(-0.65, -0.35, 0.55));
    float shininess = mix(140.0, 14.0, clamp(u_roughness, 0.0, 1.0));
    float spec1 = pow(max(dot(reflect(-l1, n), v), 0.0), shininess);
    float spec2 = pow(max(dot(reflect(-l2, n), v), 0.0), shininess * 0.6) * 0.45;
    vec3 rimGlow = srgbToLinear(u_rim) * pow(1.0 - cosTheta, 3.2) * 1.35;

    hdr = mix(transmitted, srgbToLinear(u_rim) * 0.9 + vec3(0.45), fresnel) + vec3(spec1 + spec2) + rimGlow;
    outAlpha = 1.0;
  }

  vec3 mapped = pow(toneMapAgX(hdr), vec3(1.0 / 2.2));
  mapped += vec3(tpdfDither(gl_FragCoord.xy, u_seedPhase));
  outColor = vec4(clamp(mapped, 0.0, 1.0), clamp(outAlpha, 0.0, 1.0));
}
`;

export function renderVcgMaterialGlass(
  props: VcgMaterialGlassProps,
  frame: number,
  fps: number,
  seed: number,
): unknown {
  const { width, height } = props;
  const ior = props.ior ?? 1.52;
  const dispersion = props.dispersion ?? 0.035;
  const roughness = props.roughness ?? 0.12;
  const frost = props.frost ?? 0.18;
  const tiltRad = ((props.tiltDeg ?? 16) * Math.PI) / 180;
  const speed = props.orbitSpeed ?? 1;
  const phase = (frame / Math.max(1, fps)) * speed * 1.4;
  const isTransparent = props.background === "transparent";
  const bgHex = isTransparent ? "#070b14" : (props.background ?? "#070b14");

  const dataUri = renderQuadToDataUri(
    "vcg.material.glass",
    MATERIAL_GLASS_FRAG,
    width,
    height,
    (gl, p) => {
      gl.uniform1f(gl.getUniformLocation(p, "u_phase"), phase);
      gl.uniform1f(gl.getUniformLocation(p, "u_ior"), ior);
      gl.uniform1f(gl.getUniformLocation(p, "u_dispersion"), dispersion);
      gl.uniform1f(gl.getUniformLocation(p, "u_roughness"), roughness);
      gl.uniform1f(gl.getUniformLocation(p, "u_frost"), frost);
      gl.uniform1f(gl.getUniformLocation(p, "u_tiltRad"), tiltRad);
      colorUniform3(gl, p, "u_tint", props.tintColor, "#38bdf8");
      colorUniform3(gl, p, "u_rim", props.rimColor, "#22d3ee");
      colorUniform3(gl, p, "u_bg", bgHex, "#070b14");
      gl.uniform1f(gl.getUniformLocation(p, "u_bgAlpha"), isTransparent ? 0 : 1);
      gl.uniform1f(gl.getUniformLocation(p, "u_seedPhase"), (seed % 997) + frame * 0.41);
    },
  );

  const badge =
    props.cardTitle && props.cardTitle.trim().length > 0
      ? createElement(
          "div",
          {
            style: {
              position: "absolute",
              left: "50%",
              top: "50%",
              transform: "translate(-50%, -50%)",
              padding: "10px 20px",
              borderRadius: 10,
              color: "#f8fafc",
              fontFamily: "Inter, system-ui, sans-serif",
              fontSize: Math.max(12, Math.round(Math.min(width, height) * 0.045)),
              fontWeight: 600,
              letterSpacing: "0.02em",
              textShadow: "0 2px 12px rgba(0,0,0,0.65)",
              pointerEvents: "none",
              whiteSpace: "nowrap",
            },
          },
          props.cardTitle,
        )
      : null;

  if (dataUri !== null) {
    return createElement(
      "div",
      { style: { position: "relative", width, height } },
      createElement("img", {
        src: dataUri,
        alt: "",
        width,
        height,
        style: { width, height, display: "block" },
      }),
      badge,
    );
  }

  return createElement(
    "div",
    {
      "data-vcg-operator": "vcg.material.glass",
      "data-ior": ior.toFixed(3),
      "data-phase": phase.toFixed(4),
      style: {
        position: "relative",
        width,
        height,
        backgroundColor: isTransparent ? "transparent" : bgHex,
      },
    },
    badge,
  );
}

/* ------------------------------------------- VCG-07: vcg.material.liquid-sdf */

const MATERIAL_LIQUID_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_res;
uniform float u_morph;
uniform float u_phase;
uniform float u_sigma;
uniform float u_viscosity;
uniform int u_blobs;
uniform int u_emblem;
uniform vec3 u_liquid;
uniform vec3 u_core;
uniform vec3 u_bg;
uniform float u_bgAlpha;
uniform float u_seedPhase;

${GLSL_COLOR_HELPERS}

float smin(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / max(k, 0.001);
  return min(a, b) - h * h * k * 0.25;
}

float sdTorus(vec3 p, vec2 t) {
  vec2 q = vec2(length(p.xy) - t.x, p.z);
  return length(q) - t.y;
}

float sdOctahedron(vec3 p, float s) {
  p = abs(p);
  return (p.x + p.y + p.z - s) * 0.57735027;
}

float sdHexPrism(vec3 p, vec2 h) {
  const vec3 k = vec3(-0.8660254, 0.5, 0.57735);
  p = abs(p);
  p.xy -= 2.0 * min(dot(k.xy, p.xy), 0.0) * k.xy;
  vec2 d = vec2(
    length(p.xy - vec2(clamp(p.x, -k.z * h.x, k.z * h.x), h.x)) * sign(p.y - h.x),
    p.z - h.y
  );
  return min(max(d.x, d.y), 0.0) + length(max(d, 0.0));
}

float mapLiquid(vec3 p) {
  float k = mix(0.45, 0.12, u_morph) * (0.6 + u_viscosity);
  float droplets = 10.0;
  for (int i = 0; i < 8; i++) {
    if (i >= u_blobs) break;
    float fi = float(i);
    float ang = fi * (6.2831853 / float(max(u_blobs, 1))) + u_phase * 0.9;
    float spread = (1.0 - u_morph) * 0.85;
    vec3 c = vec3(cos(ang) * spread, sin(ang * 1.2) * spread, 0.18 * sin(u_phase + fi));
    float r = mix(0.24, 0.14, u_morph);
    droplets = smin(droplets, length(p - c) - r, k);
  }

  float targetD;
  if (u_emblem == 1) {
    targetD = sdOctahedron(p, 0.62) - 0.04;
  } else if (u_emblem == 2) {
    targetD = sdHexPrism(p, vec2(0.48, 0.14)) - 0.04;
  } else {
    targetD = sdTorus(p, vec2(0.46, 0.14));
  }
  return mix(droplets, smin(droplets, targetD, 0.18), u_morph);
}

vec3 calcLiquidNormal(vec3 p) {
  vec2 e = vec2(0.0025, 0.0);
  return normalize(vec3(
    mapLiquid(p + e.xyy) - mapLiquid(p - e.xyy),
    mapLiquid(p + e.yxy) - mapLiquid(p - e.yxy),
    mapLiquid(p + e.yyx) - mapLiquid(p - e.yyx)
  ));
}

void main() {
  vec2 aspectUv = (v_uv - 0.5) * vec2(u_res.x / max(u_res.y, 1.0), 1.0);
  vec3 ro = vec3(0.0, 0.0, 2.4);
  vec3 rd = normalize(vec3(aspectUv, -1.4));

  float t = 0.0;
  bool hit = false;
  float minDist = 10.0;
  for (int i = 0; i < 52; i++) {
    vec3 pos = ro + rd * t;
    float d = mapLiquid(pos);
    minDist = min(minDist, d);
    if (d < 0.0018) {
      hit = true;
      break;
    }
    t += d * 0.85;
    if (t > 5.0) break;
  }

  vec3 bg = srgbToLinear(u_bg);
  vec3 liq = srgbToLinear(u_liquid);
  vec3 core = srgbToLinear(u_core);
  float aura = exp(-max(minDist, 0.0) * 5.0) * 0.35;
  vec3 hdr = bg * u_bgAlpha + liq * aura;
  float outAlpha = max(u_bgAlpha, aura);

  if (hit) {
    vec3 pos = ro + rd * t;
    vec3 n = calcLiquidNormal(pos);
    vec3 v = -rd;
    float cosTheta = clamp(dot(n, v), 0.0, 1.0);

    // Beer-Lambert volumetric thickness approximation along refracted ray.
    vec3 refrDir = refract(rd, n, 1.0 / 1.38);
    float innerThickness = clamp(0.35 - mapLiquid(pos + refrDir * 0.32), 0.06, 0.85);
    vec3 transmittance = exp(-(vec3(1.0) - liq) * u_sigma * innerThickness * 2.2);

    float fresnel = 0.04 + 0.96 * pow(1.0 - cosTheta, 5.0);
    vec3 l1 = normalize(vec3(0.6, 0.75, 0.65));
    float spec = pow(max(dot(reflect(-l1, n), v), 0.0), 96.0);
    vec3 subsurface = core * transmittance * (0.65 + 0.35 * cosTheta);

    hdr = mix(subsurface, liq * 1.25 + vec3(0.35), fresnel) + vec3(spec * 1.15);
    outAlpha = 1.0;
  }

  vec3 mapped = pow(toneMapAgX(hdr), vec3(1.0 / 2.2));
  mapped += vec3(tpdfDither(gl_FragCoord.xy, u_seedPhase));
  outColor = vec4(clamp(mapped, 0.0, 1.0), clamp(outAlpha, 0.0, 1.0));
}
`;

export function renderVcgMaterialLiquidSdf(
  props: VcgMaterialLiquidSdfProps,
  frame: number,
  fps: number,
  seed: number,
): unknown {
  const { width, height } = props;
  const morphSpan = Math.max(1, props.morphFrames ?? props.durationInFrames ?? 36);
  const morph = easeInOutCubic(frame / morphSpan);
  const phase = (frame / Math.max(1, fps)) * 1.6;
  const sigma = props.absorptionSigma ?? 1.8;
  const viscosity = props.viscosity ?? 0.36;
  const blobs = props.blobCount ?? 5;
  const emblemIdx = props.emblemShape === "prism" ? 1 : props.emblemShape === "hex" ? 2 : 0;
  const isTransparent = props.background === "transparent";
  const bgHex = isTransparent ? "#090614" : (props.background ?? "#090614");

  const dataUri = renderQuadToDataUri(
    "vcg.material.liquid-sdf",
    MATERIAL_LIQUID_FRAG,
    width,
    height,
    (gl, p) => {
      gl.uniform1f(gl.getUniformLocation(p, "u_morph"), morph);
      gl.uniform1f(gl.getUniformLocation(p, "u_phase"), phase);
      gl.uniform1f(gl.getUniformLocation(p, "u_sigma"), sigma);
      gl.uniform1f(gl.getUniformLocation(p, "u_viscosity"), viscosity);
      gl.uniform1i(gl.getUniformLocation(p, "u_blobs"), blobs);
      gl.uniform1i(gl.getUniformLocation(p, "u_emblem"), emblemIdx);
      colorUniform3(gl, p, "u_liquid", props.liquidColor, "#a855f7");
      colorUniform3(gl, p, "u_core", props.coreColor, "#ec4899");
      colorUniform3(gl, p, "u_bg", bgHex, "#090614");
      gl.uniform1f(gl.getUniformLocation(p, "u_bgAlpha"), isTransparent ? 0 : 1);
      gl.uniform1f(gl.getUniformLocation(p, "u_seedPhase"), (seed % 997) + frame * 0.53);
    },
  );

  if (dataUri !== null) {
    return createElement("img", {
      src: dataUri,
      alt: "",
      width,
      height,
      style: { width, height, display: "block" },
    });
  }

  return createElement(
    "svg",
    {
      width,
      height,
      viewBox: `0 0 ${width} ${height}`,
      "data-vcg-operator": "vcg.material.liquid-sdf",
      "data-morph": morph.toFixed(4),
      "data-sigma": sigma.toFixed(3),
    },
    !isTransparent ? createElement("rect", { width, height, fill: bgHex }) : null,
    createElement("circle", {
      cx: width / 2,
      cy: height / 2,
      r: (Math.min(width, height) * (0.22 + 0.08 * morph)).toFixed(2),
      fill: props.liquidColor ?? "#a855f7",
    }),
  );
}

/* ------------------------------------------- VCG-08: vcg.post.cinematic-chain */

const POST_CINEMATIC_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_res;
uniform float u_phase;
uniform float u_bloom;
uniform float u_threshold;
uniform int u_toneMode;
uniform float u_vignette;
uniform float u_dither;
uniform float u_grain;
uniform vec3 u_tint;
uniform float u_seedPhase;

${GLSL_COLOR_HELPERS}

void main() {
  vec2 centered = v_uv - 0.5;
  float r2 = dot(centered, centered) * 2.2;

  // Bounded anamorphic bloom veil + subtle slow drift (never > 0.25 Hz, M11 safe!).
  float flareX = exp(-abs(centered.y) * 7.5) * exp(-abs(centered.x - 0.12 * sin(u_phase * 0.5)) * 2.4);
  float cornerGlow = exp(-length(centered - vec2(-0.28, 0.22)) * 3.2);
  float lum = max(flareX, cornerGlow);
  float bloomMask = smoothstep(u_threshold * 0.5, 1.0, lum) * u_bloom * 0.42;

  vec3 tintLin = srgbToLinear(u_tint);
  vec3 bloomHdr = tintLin * bloomMask;

  vec3 graded;
  if (u_toneMode == 0) {
    graded = toneMapAgX(bloomHdr);
  } else if (u_toneMode == 1) {
    graded = toneMapACES(bloomHdr * 1.15);
  } else {
    graded = clamp(bloomHdr / (vec3(1.0) + bloomHdr), 0.0, 1.0);
  }

  float vigAlpha = clamp(r2 * u_vignette * 0.85, 0.0, 0.78);
  float grainNoise = (hash13(vec3(gl_FragCoord.xy, u_seedPhase)) - 0.5) * u_grain;
  float dither = tpdfDither(gl_FragCoord.xy, u_seedPhase + 3.0) * u_dither * 255.0 * (1.0 / 255.0);

  // Premultiplied-safe composite: bright bloom center + dark optical vignette edges + grain/dither.
  float totalAlpha = clamp(max(vigAlpha, bloomMask * 0.85 + abs(grainNoise) * 0.6), 0.02, 0.88);
  vec3 srgb = pow(max(graded, vec3(0.0)), vec3(1.0 / 2.2));
  vec3 finalRgb = clamp(mix(vec3(0.02, 0.03, 0.05), srgb + vec3(0.18), clamp(bloomMask * 1.8, 0.0, 1.0)) + grainNoise + dither, 0.0, 1.0);
  outColor = vec4(finalRgb, totalAlpha);
}
`;

export function renderVcgPostCinematicChain(
  props: VcgPostCinematicChainProps,
  frame: number,
  fps: number,
  seed: number,
): unknown {
  const { width, height } = props;
  const bloom = props.bloomStrength ?? 0.45;
  const threshold = props.bloomThreshold ?? 0.65;
  const toneMode = props.toneMapping === "aces" ? 1 : props.toneMapping === "neutral" ? 2 : 0;
  const vignette = props.vignette ?? 0.32;
  const dither = props.ditherStrength ?? 0.5;
  const grain = props.grainAmount ?? 0.035;
  // M11 photosensitivity safety: slow continuous phase, zero high-frequency strobe.
  const phase = (frame / Math.max(1, fps)) * 0.9;

  const dataUri = renderQuadToDataUri(
    "vcg.post.cinematic-chain",
    POST_CINEMATIC_FRAG,
    width,
    height,
    (gl, p) => {
      gl.uniform1f(gl.getUniformLocation(p, "u_phase"), phase);
      gl.uniform1f(gl.getUniformLocation(p, "u_bloom"), bloom);
      gl.uniform1f(gl.getUniformLocation(p, "u_threshold"), threshold);
      gl.uniform1i(gl.getUniformLocation(p, "u_toneMode"), toneMode);
      gl.uniform1f(gl.getUniformLocation(p, "u_vignette"), vignette);
      gl.uniform1f(gl.getUniformLocation(p, "u_dither"), dither);
      gl.uniform1f(gl.getUniformLocation(p, "u_grain"), grain);
      colorUniform3(gl, p, "u_tint", props.tintColor, "#38bdf8");
      gl.uniform1f(gl.getUniformLocation(p, "u_seedPhase"), (seed % 997) + frame * 0.71);
    },
  );

  if (dataUri !== null) {
    return createElement("img", {
      src: dataUri,
      alt: "",
      width,
      height,
      style: { width, height, display: "block", pointerEvents: "none" },
    });
  }

  return createElement("div", {
    "data-vcg-operator": "vcg.post.cinematic-chain",
    "data-tone": props.toneMapping ?? "agx",
    "data-bloom": bloom.toFixed(3),
    "data-phase": phase.toFixed(4),
    style: { width, height, opacity: clamp01(vignette + bloom * 0.3) },
  });
}

/* ------------------------------------------- VCG-12/15/16: vcg.water.surface */

const WATER_SURFACE_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_res;
uniform float u_time;
uniform int u_profile;
uniform float u_amp;
uniform float u_chop;
uniform float u_flow;
uniform float u_depth;
uniform float u_sunElevRad;
uniform float u_mist;
uniform float u_shore;
uniform vec3 u_waterCol;
uniform vec3 u_bankCol;
uniform vec3 u_skyCol;
uniform float u_seedPhase;

${GLSL_COLOR_HELPERS}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash13(vec3(i, 17.0));
  float b = hash13(vec3(i + vec2(1.0, 0.0), 17.0));
  float c = hash13(vec3(i + vec2(0.0, 1.0), 17.0));
  float d = hash13(vec3(i + vec2(1.0, 1.0), 17.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm4(vec2 p) {
  float v = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    v += amp * valueNoise(p);
    p = rot * p * 2.03 + vec2(11.3, 7.1);
    amp *= 0.5;
  }
  return v;
}

float voronoiStone(vec2 p) {
  vec2 g = floor(p);
  vec2 f = fract(p);
  float minDist = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 lattice = vec2(float(x), float(y));
      vec2 offset = vec2(
        hash13(vec3(g + lattice, 31.0)),
        hash13(vec3(g + lattice, 47.0))
      );
      vec2 diff = lattice + offset - f;
      minDist = min(minDist, dot(diff, diff));
    }
  }
  return sqrt(minDist);
}

// Multi-wave Gerstner/sine superposition returning vec3(height, dH/dx, dH/dz).
vec3 evalWaterWaves(vec2 wp, float t, int profile, float amp, float chop, float flow) {
  float h = 0.0;
  vec2 grad = vec2(0.0);
  float freqScale = profile == 2 ? 1.55 : (profile == 1 ? 1.25 : 0.82);
  float speedScale = profile == 2 ? 1.45 : (profile == 1 ? 1.85 : 0.55);

  vec2 dirs[5];
  dirs[0] = normalize(vec2(0.92, 0.39));
  dirs[1] = normalize(vec2(-0.62, 0.78));
  dirs[2] = normalize(vec2(0.31, -0.95));
  dirs[3] = normalize(vec2(0.81, -0.58));
  dirs[4] = normalize(vec2(-0.94, -0.34));

  float freqs[5];
  freqs[0] = 2.1 * freqScale;
  freqs[1] = 3.7 * freqScale;
  freqs[2] = 6.2 * freqScale;
  freqs[3] = 10.4 * freqScale;
  freqs[4] = 16.8 * freqScale;

  float weights[5];
  weights[0] = 0.42;
  weights[1] = 0.26;
  weights[2] = 0.16;
  weights[3] = 0.10;
  weights[4] = 0.06;

  vec2 advected = wp + (profile == 1 ? vec2(-t * flow * 1.15, 0.0) : vec2(0.0));
  for (int i = 0; i < 5; i++) {
    float k = freqs[i];
    float a = amp * weights[i] * (profile == 0 && i > 2 ? 0.45 : 1.0);
    float omega = sqrt(9.81 * k) * 0.45 * speedScale * max(0.15, flow);
    float theta = dot(dirs[i], advected) * k - t * omega + float(i) * 1.37;
    float s = sin(theta);
    float c = cos(theta);
    // Steepened Gerstner-like crest controlled by choppiness
    float sharp = 1.0 + chop * 0.45 * c;
    h += a * s * sharp;
    grad += dirs[i] * (a * k * c * sharp);
  }
  return vec3(h, grad.x, grad.y);
}

void main() {
  // v_uv.y = 1 is top of screen (horizon/sky), v_uv.y = 0 is foreground shore/water.
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y); // uv.y = 0 at top, 1 at bottom

  vec3 skyLin = srgbToLinear(u_skyCol);
  vec3 waterDeepLin = srgbToLinear(u_waterCol);
  vec3 bankLin = srgbToLinear(u_bankCol);
  vec3 sunDir = normalize(vec3(0.32, sin(u_sunElevRad), -cos(u_sunElevRad)));

  float horizonY = 0.22;
  if (uv.y < horizonY) {
    // Atmospheric sky + low-frequency mist band near horizon
    float skyGrad = clamp(uv.y / horizonY, 0.0, 1.0);
    vec3 zenith = skyLin * 0.55 + vec3(0.02, 0.05, 0.12);
    vec3 horCol = mix(skyLin, vec3(0.95, 0.88, 0.78), 0.35);
    vec3 col = mix(zenith, horCol, pow(skyGrad, 1.4));
    float mistNoise = fbm4(vec2(uv.x * 4.5 + u_time * 0.06, uv.y * 8.0));
    col = mix(col, vec3(0.86, 0.91, 0.94), u_mist * smoothstep(0.45, 1.0, skyGrad) * (0.55 + 0.45 * mistNoise));
    vec3 mapped = pow(toneMapAgX(col * 1.15), vec3(1.0 / 2.2));
    outColor = vec4(clamp(mapped + tpdfDither(gl_FragCoord.xy, u_seedPhase), 0.0, 1.0), 1.0);
    return;
  }

  // Perspective plane projection from horizon to foreground
  float py = max(0.015, (uv.y - horizonY) / (1.0 - horizonY));
  float worldZ = 1.6 / py;
  float worldX = (uv.x - 0.5) * aspect * worldZ;
  vec2 worldPos = vec2(worldX, worldZ);

  // World-space procedural shoreline curve (VCG-15 non-repeating FBM + Voronoi stones)
  float shoreCurve = u_shore + 0.055 * (fbm4(vec2(worldX * 0.45, 2.3)) - 0.5);
  float bankDist = (1.0 - py) - shoreCurve; // < 0 near foreground bottom => stone bank

  if (bankDist < 0.0 && u_shore > 0.01) {
    float wetness = smoothstep(-0.14, 0.0, bankDist);
    float pebbles = voronoiStone(worldPos * 2.4);
    float micro = fbm4(worldPos * 6.5);
    vec3 dryStone = bankLin * (0.65 + 0.55 * (1.0 - pebbles)) * (0.82 + 0.35 * micro);
    // Wet stones darken via porosity & gain specular sky sheen (VCG-15)
    vec3 wetStone = dryStone * 0.42 + skyLin * 0.14 * pow(wetness, 2.0);
    vec3 stoneHdr = mix(dryStone, wetStone, wetness);
    float fogFactor = 1.0 - exp(-worldZ * 0.045 * (0.25 + u_mist * 1.6));
    stoneHdr = mix(stoneHdr, skyLin * 0.85, clamp(fogFactor, 0.0, 0.82));
    vec3 srgbStone = pow(toneMapAgX(stoneHdr * 1.2), vec3(1.0 / 2.2));
    outColor = vec4(clamp(srgbStone + tpdfDither(gl_FragCoord.xy, u_seedPhase), 0.0, 1.0), 1.0);
    return;
  }

  vec3 wave = evalWaterWaves(worldPos, u_time, u_profile, u_amp, u_chop, u_flow);
  vec3 normal = normalize(vec3(-wave.y * 0.55, 1.0, -wave.z * 0.55));
  vec3 viewDir = normalize(vec3((0.5 - uv.x) * aspect * 0.75, 0.42 + py * 0.85, 1.0));

  // Schlick Fresnel (F0 = 0.02 for water, IOR 1.333)
  float cosTheta = clamp(dot(normal, viewDir), 0.0, 1.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - cosTheta, 5.0);

  // Beer-Lambert depth absorption (VCG-12): shallow near shore, deeper offshore
  float localDepth = u_depth * clamp(0.18 + bankDist * 2.4 + py * 0.5, 0.08, 2.5);
  vec3 sigma = vec3(0.46, 0.16, 0.11); // red absorbs fastest in natural water
  vec3 transmittance = exp(-sigma * localDepth);
  vec3 scatterCol = waterDeepLin * (vec3(0.28) + 0.72 * transmittance) + bankLin * 0.18 * transmittance;

  // Sky + solar specular reflection
  vec3 reflDir = reflect(-viewDir, normal);
  vec3 reflSky = mix(skyLin * 0.72, skyLin * 1.25, clamp(reflDir.y * 0.8 + 0.3, 0.0, 1.0));
  vec3 halfVec = normalize(sunDir + viewDir);
  float sunSpec = pow(max(dot(normal, halfVec), 0.0), u_profile == 0 ? 180.0 : 96.0);
  vec3 sunGlint = vec3(1.35, 1.18, 0.95) * sunSpec * (u_profile == 2 ? 1.35 : 0.9);

  // Shoreline & wave-crest foam (stream and ocean carry higher foam)
  float crestFoam = u_profile == 0 ? 0.0 : smoothstep(u_amp * 0.52, u_amp * 0.98, wave.x) * (u_profile == 2 ? 0.55 : 0.32);
  float edgeFoam = u_shore > 0.01 ? exp(-max(bankDist, 0.0) * 38.0) * (0.25 + 0.25 * sin(u_time * 2.4 + worldX * 4.0)) : 0.0;

  vec3 waterHdr = mix(scatterCol, reflSky, fresnel) + sunGlint + vec3(0.88, 0.93, 0.96) * (crestFoam + edgeFoam);

  // Exponential distance mist (VCG-16)
  float mistAdv = fbm4(vec2(worldX * 0.35 + u_time * 0.09, worldZ * 0.22 - u_time * 0.05));
  float mistAmount = (1.0 - exp(-worldZ * 0.075 * (0.15 + u_mist * 1.85))) * (0.68 + 0.32 * mistAdv);
  vec3 finalHdr = mix(waterHdr, skyLin * 0.92, clamp(mistAmount, 0.0, 0.88));

  vec3 srgb = pow(toneMapAgX(finalHdr * 1.25), vec3(1.0 / 2.2));
  outColor = vec4(clamp(srgb + tpdfDither(gl_FragCoord.xy, u_seedPhase), 0.0, 1.0), 1.0);
}
`;

export function renderVcgWaterSurface(
  props: VcgWaterSurfaceProps,
  frame: number,
  fps: number,
  seed: number,
): unknown {
  const { width, height } = props;
  const profileCode = props.profile === "ocean" ? 2 : props.profile === "stream" ? 1 : 0;
  const t = frame / Math.max(1, fps);
  const sunElevRad = ((props.sunElevationDeg ?? 28) * Math.PI) / 180;

  const dataUri = renderQuadToDataUri(
    "vcg.water.surface",
    WATER_SURFACE_FRAG,
    width,
    height,
    (gl, p) => {
      gl.uniform1f(gl.getUniformLocation(p, "u_time"), t);
      gl.uniform1i(gl.getUniformLocation(p, "u_profile"), profileCode);
      gl.uniform1f(gl.getUniformLocation(p, "u_amp"), props.waveAmplitude ?? 0.32);
      gl.uniform1f(gl.getUniformLocation(p, "u_chop"), props.choppiness ?? 0.45);
      gl.uniform1f(gl.getUniformLocation(p, "u_flow"), props.flowSpeed ?? 0.65);
      gl.uniform1f(gl.getUniformLocation(p, "u_depth"), props.depthMeters ?? 2.4);
      gl.uniform1f(gl.getUniformLocation(p, "u_sunElevRad"), sunElevRad);
      gl.uniform1f(gl.getUniformLocation(p, "u_mist"), props.mistDensity ?? 0.28);
      gl.uniform1f(gl.getUniformLocation(p, "u_shore"), props.shorePosition ?? 0.24);
      colorUniform3(gl, p, "u_waterCol", props.waterColor, "#0f766e");
      colorUniform3(gl, p, "u_bankCol", props.bankColor, "#44403c");
      colorUniform3(gl, p, "u_skyCol", props.skyColor, "#bae6fd");
      gl.uniform1f(gl.getUniformLocation(p, "u_seedPhase"), (seed % 997) + frame * 0.53);
    },
  );

  if (dataUri !== null) {
    return createElement("img", {
      src: dataUri,
      alt: "",
      width,
      height,
      style: { width, height, display: "block", pointerEvents: "none" },
    });
  }

  return createElement("div", {
    "data-vcg-operator": "vcg.water.surface",
    "data-profile": props.profile ?? "still-pond",
    "data-time": t.toFixed(4),
    style: { width, height, backgroundColor: props.waterColor ?? "#0f766e" },
  });
}

/* --------------------------------------- VCG-10/14: vcg.material.pbr-surface */

const PBR_SURFACE_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 outColor;

uniform vec2 u_res;
uniform float u_time;
uniform int u_finish;
uniform float u_metallic;
uniform float u_roughness;
uniform float u_aniso;
uniform float u_clearcoat;
uniform float u_vapor;
uniform float u_lightRad;
uniform vec3 u_baseCol;
uniform vec3 u_accentCol;
uniform vec3 u_bg;
uniform float u_bgAlpha;
uniform float u_seedPhase;

${GLSL_COLOR_HELPERS}

float valueNoisePbr(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash13(vec3(i, 61.0));
  float b = hash13(vec3(i + vec2(1.0, 0.0), 61.0));
  float c = hash13(vec3(i + vec2(0.0, 1.0), 61.0));
  float d = hash13(vec3(i + vec2(1.0, 1.0), 61.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

void main() {
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = (v_uv - 0.5) * vec2(aspect, 1.0) * 2.0;

  // Rounded industrial product chassis / medallion SDF
  vec2 halfExt = vec2(0.76 * aspect * 0.68, 0.58);
  vec2 q = abs(p) - halfExt + vec2(0.16);
  float sdChassis = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - 0.16;

  vec3 baseLin = srgbToLinear(u_baseCol);
  vec3 accentLin = srgbToLinear(u_accentCol);
  vec3 bgLin = srgbToLinear(u_bg);

  // Soft advected atmospheric vapor / studio volumetric haze (VCG-14)
  vec2 vapUv = p * 1.8 + vec2(u_time * 0.18, -u_time * 0.11);
  float vap = valueNoisePbr(vapUv) * 0.6 + valueNoisePbr(vapUv * 2.3 + 4.1) * 0.4;
  vec3 bgHdr = bgLin + accentLin * (u_vapor * 0.28 * smoothstep(0.32, 0.88, vap) * exp(-dot(p, p) * 0.65));

  if (sdChassis > 0.015) {
    vec3 srgbBg = pow(toneMapAgX(bgHdr * 1.15), vec3(1.0 / 2.2));
    outColor = vec4(clamp(srgbBg + tpdfDither(gl_FragCoord.xy, u_seedPhase), 0.0, 1.0), u_bgAlpha);
    return;
  }

  // Bevel + curved product surface normal
  float bevel = clamp(-sdChassis / 0.14, 0.0, 1.0);
  vec2 bevelGrad = normalize(p + vec2(1e-5)) * (1.0 - bevel) * 0.62;
  // Brushed micro-grooves for brushed-metal finish
  float groove = u_finish == 0 ? sin((p.y * 190.0) + valueNoisePbr(p * 18.0) * 2.5) * 0.035 * u_aniso : 0.0;
  vec3 N = normalize(vec3(-bevelGrad.x - p.x * 0.22, -bevelGrad.y - p.y * 0.22 + groove, 1.0));
  vec3 T = normalize(vec3(1.0, 0.0, p.x * 0.22));
  vec3 B = normalize(cross(N, T));
  vec3 V = normalize(vec3(-p.x * 0.25, -p.y * 0.25, 1.25));

  float dynAngle = u_lightRad + 0.38 * sin(u_time * 1.15);
  vec3 L = normalize(vec3(cos(dynAngle) * 0.78, sin(dynAngle) * 0.64, 0.82));
  vec3 H = normalize(L + V);

  float NdotL = max(dot(N, L), 0.001);
  float NdotV = max(dot(N, V), 0.001);
  float NdotH = max(dot(N, H), 0.001);
  float TdotH = dot(T, H);
  float BdotH = dot(B, H);

  // Anisotropic GGX microfacet distribution (VCG-10)
  float rough = clamp(u_roughness, 0.04, 1.0);
  float ax = max(0.02, rough * rough * (1.0 + u_aniso * 1.6));
  float ay = max(0.02, rough * rough * max(0.12, 1.0 - u_aniso * 0.78));
  float denom = (TdotH * TdotH) / (ax * ax) + (BdotH * BdotH) / (ay * ay) + NdotH * NdotH;
  float D = 1.0 / max(3.14159 * ax * ay * denom * denom, 1e-4);

  // Anodized / metallic F0 reflectance
  vec3 albedo = u_finish == 2 ? mix(baseLin, accentLin, 0.5 + 0.5 * sin(NdotV * 6.0)) : baseLin;
  vec3 F0 = mix(vec3(0.04), albedo, u_metallic);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - clamp(dot(H, V), 0.0, 1.0), 5.0);

  vec3 diffuse = (1.0 - u_metallic) * albedo / 3.14159;
  vec3 spec = (D * F) / max(4.0 * NdotL * NdotV, 0.05);

  // Clearcoat secondary lobe (VCG-10 ceramic / automotive clearcoat)
  float ccRough = 0.06;
  float ccA2 = ccRough * ccRough;
  float ccDen = NdotH * NdotH * (ccA2 - 1.0) + 1.0;
  float ccD = ccA2 / max(3.14159 * ccDen * ccDen, 1e-4);
  float ccF = 0.04 + 0.96 * pow(1.0 - clamp(dot(H, V), 0.0, 1.0), 5.0);
  float clearcoatSpec = u_clearcoat * ccD * ccF * 0.25;

  // Studio softbox environment reflection
  vec3 R = reflect(-V, N);
  float softbox = smoothstep(0.15, 0.85, R.y * 0.6 + 0.4) * (0.65 + 0.35 * cos(R.x * 3.0));
  vec3 envHdr = mix(vec3(0.04, 0.06, 0.10), vec3(0.95, 0.97, 1.0) + accentLin * 0.35, softbox) * F;

  vec3 surfHdr = (diffuse + spec) * NdotL * 2.4 + envHdr * (1.0 - rough * 0.55) + vec3(clearcoatSpec * NdotL * 2.0);
  // Subtle vapor veil passing across foreground edge
  surfHdr += accentLin * (u_vapor * 0.16 * smoothstep(0.45, 0.92, vap));

  float edgeAa = smoothstep(0.015, -0.015, sdChassis);
  vec3 compHdr = mix(bgHdr, surfHdr, edgeAa);
  float outAlpha = mix(u_bgAlpha, 1.0, edgeAa);

  vec3 srgb = pow(toneMapAgX(compHdr * 1.22), vec3(1.0 / 2.2));
  outColor = vec4(clamp(srgb + tpdfDither(gl_FragCoord.xy, u_seedPhase), 0.0, 1.0), outAlpha);
}
`;

export function renderVcgMaterialPbrSurface(
  props: VcgMaterialPbrSurfaceProps,
  frame: number,
  fps: number,
  seed: number,
): unknown {
  const { width, height } = props;
  const finishCode = props.finish === "anodized" ? 2 : props.finish === "ceramic-clearcoat" ? 1 : 0;
  const t = frame / Math.max(1, fps);
  const lightRad = ((props.lightAngleDeg ?? 35) * Math.PI) / 180;
  const bgTransparent = props.background === "transparent";

  const dataUri = renderQuadToDataUri(
    "vcg.material.pbr-surface",
    PBR_SURFACE_FRAG,
    width,
    height,
    (gl, p) => {
      gl.uniform1f(gl.getUniformLocation(p, "u_time"), t);
      gl.uniform1i(gl.getUniformLocation(p, "u_finish"), finishCode);
      gl.uniform1f(gl.getUniformLocation(p, "u_metallic"), props.metallic ?? 0.88);
      gl.uniform1f(gl.getUniformLocation(p, "u_roughness"), props.roughness ?? 0.22);
      gl.uniform1f(gl.getUniformLocation(p, "u_aniso"), props.anisotropy ?? 0.65);
      gl.uniform1f(gl.getUniformLocation(p, "u_clearcoat"), props.clearcoat ?? 0.4);
      gl.uniform1f(gl.getUniformLocation(p, "u_vapor"), props.vaporAmount ?? 0.25);
      gl.uniform1f(gl.getUniformLocation(p, "u_lightRad"), lightRad);
      colorUniform3(gl, p, "u_baseCol", props.baseColor, "#94a3b8");
      colorUniform3(gl, p, "u_accentCol", props.accentColor, "#38bdf8");
      colorUniform3(gl, p, "u_bg", bgTransparent ? "#090d16" : props.background, "#090d16");
      gl.uniform1f(gl.getUniformLocation(p, "u_bgAlpha"), bgTransparent ? 0.0 : 1.0);
      gl.uniform1f(gl.getUniformLocation(p, "u_seedPhase"), (seed % 997) + frame * 0.67);
    },
  );

  if (dataUri !== null) {
    return createElement("img", {
      src: dataUri,
      alt: "",
      width,
      height,
      style: { width, height, display: "block", pointerEvents: "none" },
    });
  }

  return createElement("div", {
    "data-vcg-operator": "vcg.material.pbr-surface",
    "data-finish": props.finish ?? "brushed-metal",
    "data-time": t.toFixed(4),
    style: {
      width,
      height,
      backgroundColor: bgTransparent ? "transparent" : (props.background ?? "#090d16"),
    },
  });
}
