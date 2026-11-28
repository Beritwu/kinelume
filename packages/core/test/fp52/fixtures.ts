// FP52 §10 test fixtures: a reference Scene exercising every L0 feature, plus a
// helper that admits it to CAS and binds it to a shot revision.
import { canonicalizeSceneJson, type MotionScene } from "../../src/motion-scene/index.js";

export const SCENE: MotionScene = {
  sceneVersion: "1",
  fps: 30,
  nextLayerSeq: 4,
  compositions: {
    main: {
      width: 1920,
      height: 1080,
      durationFrames: 90,
      layers: [
        {
          layerId: "bg",
          kind: "shape",
          inFrame: 0,
          outFrame: 90,
          transform: { position: { kind: "static", value: [0, 0] } },
          effects: [],
          source: { shape: "rect", w: 1920, h: 1080, fill: "#101010" },
        },
        {
          layerId: "card",
          kind: "shape",
          parent: "bg",
          inFrame: 0,
          outFrame: 90,
          transform: {
            position: {
              kind: "keyframes",
              keys: [
                {
                  keyId: "p1",
                  frame: 0,
                  value: [100, 100],
                  interp: "bezier",
                  bezier: { outSpeed: [0, 0], outInfluence: 100 },
                },
                { keyId: "p2", frame: 20, value: [400, 300], interp: "linear" },
                { keyId: "p3", frame: 40, value: [700, 400], interp: "linear" },
                {
                  keyId: "p4",
                  frame: 60,
                  value: [900, 500],
                  interp: "spring",
                  spring: { stiffness: 100, damping: 12, mass: 1 },
                },
                { keyId: "p5", frame: 89, value: [1200, 600], interp: "hold" },
              ],
            },
            scale: { kind: "static", value: [1, 1] },
            rotation: { kind: "static", value: 0 },
            anchor: { kind: "static", value: [100, 60] },
            opacity: { kind: "static", value: 1 },
          },
          effects: [
            {
              effectId: "blur1",
              kind: "blur",
              radius: {
                kind: "keyframes",
                keys: [
                  { keyId: "b1", frame: 0, value: 0, interp: "linear" },
                  { keyId: "b2", frame: 60, value: 18, interp: "hold" },
                ],
              },
            },
          ],
          source: { shape: "rect", w: 200, h: 120, fill: "#e0a030", radius: 8 },
        },
        {
          layerId: "matteSrc",
          kind: "shape",
          inFrame: 0,
          outFrame: 90,
          transform: { position: { kind: "static", value: [300, 300] } },
          effects: [],
          source: { shape: "ellipse", w: 150, h: 150, fill: "#ffffff" },
        },
        {
          layerId: "label",
          kind: "text",
          inFrame: 0,
          outFrame: 90,
          transform: {
            position: { kind: "static", value: [500, 500] },
            opacity: {
              kind: "keyframes",
              keys: [
                { keyId: "o1", frame: 0, value: 0, interp: "linear" },
                { keyId: "o2", frame: 20, value: 1, interp: "hold" },
              ],
            },
          },
          matte: { mode: "alpha", source: "matteSrc" },
          effects: [],
          source: { text: "FP52", fontSize: 64, fill: "#ffffff", fontFamily: "Segoe UI" },
        },
      ],
    },
  },
};

export function sceneWithMiddleKeyEdited(value: readonly [number, number]): MotionScene {
  const scene = JSON.parse(JSON.stringify(SCENE)) as MotionScene;
  const main = scene.compositions.main;
  const card = main?.layers.find((layer) => layer.layerId === "card");
  const position = card?.transform.position;
  if (position?.kind === "keyframes") {
    const key = position.keys.find((entry) => entry.keyId === "p3");
    if (key !== undefined) {
      (key as { value: unknown }).value = value;
    }
  }
  return scene;
}

export function sceneWithLastKeyEdited(value: readonly [number, number]): MotionScene {
  const scene = JSON.parse(JSON.stringify(SCENE)) as MotionScene;
  const main = scene.compositions.main;
  const card = main?.layers.find((layer) => layer.layerId === "card");
  const position = card?.transform.position;
  if (position?.kind === "keyframes") {
    const key = position.keys.find((entry) => entry.keyId === "p5");
    if (key !== undefined) {
      (key as { value: unknown }).value = value;
    }
  }
  return scene;
}

export function canonicalSceneBytes(scene: MotionScene): Uint8Array {
  return new TextEncoder().encode(canonicalizeSceneJson(scene));
}
