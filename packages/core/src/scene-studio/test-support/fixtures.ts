// ACR-SCENE-STUDIO-001: Test fixtures and a seeded RNG.
import type { MotionScene, SceneLayer } from "../fp52.js";

export function textLayer(id: string, text: string, extra: Partial<SceneLayer> = {}): SceneLayer {
  return {
    layerId: id,
    kind: "text",
    inFrame: 0,
    outFrame: 300,
    transform: { position: { kind: "static", value: [10, 10] } },
    effects: [],
    source: { text, fontSize: 32, fill: "#ffffff" },
    ...extra,
  } as SceneLayer;
}

export function rectLayer(
  id: string,
  x: number,
  y: number,
  extra: Partial<SceneLayer> = {},
): SceneLayer {
  return {
    layerId: id,
    kind: "shape",
    inFrame: 0,
    outFrame: 300,
    transform: { position: { kind: "static", value: [x, y] } },
    effects: [],
    source: { shape: "rect", w: 80, h: 40, fill: "#ff0000" },
    ...extra,
  } as SceneLayer;
}

export function makeScene(layers: readonly SceneLayer[], nextLayerSeq = 0): MotionScene {
  return {
    sceneVersion: "1",
    fps: 30,
    compositions: { main: { width: 1280, height: 720, durationFrames: 300, layers } },
    nextLayerSeq,
  };
}

/** Deterministic mulberry32 PRNG for property tests. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A layer without its id: the "allocate from nextLayerSeq" seed. */
export function seedWithoutId(layer: SceneLayer): Omit<SceneLayer, "layerId"> {
  const { layerId: _omit, ...rest } = layer;
  void _omit;
  return rest;
}
