import { describe, expect, it } from "vitest";
import { applyOps } from "./apply.js";
import { evaluate, type SceneLayer } from "../fp52.js";
import { makeScene } from "../test-support/fixtures.js";
import { validateMotionSceneValue } from "../fp52.js";

const clip: SceneLayer = {
  layerId: "v",
  kind: "media",
  inFrame: 3,
  outFrame: 11,
  transform: {},
  effects: [],
  source: {
    mediaKind: "video",
    sourceRef: "sha256:" + "a".repeat(64),
    sourceIn: 2000,
    sourceOut: 12000,
    rateMilli: 1250,
    track: 0,
    w: 32,
    h: 32,
  },
};
const base = makeScene([clip]);
const target = { comp: "main", layerId: "v" } as const;

describe("media edits on the native Studio journal", () => {
  it("preserves every fractional source position across a split, then trims and changes track", () => {
    const { scene } = applyOps(base, [{ ...target, t: "clip.split", frame: 6, rightId: "right" }]);
    for (let i = 3; i < 11; i++)
      expect(evaluate(scene, "main", i).layers[0]!.source.sourceFrame).toBe(
        evaluate(base, "main", i).layers[0]!.source.sourceFrame,
      );
    const right = { comp: "main", layerId: "right" } as const;
    const trimmed = applyOps(scene, [
      { ...right, t: "clip.trim", inFrame: 7, outFrame: 10 },
      { ...right, t: "clip.move", inFrame: 3, track: 1 },
    ]);
    expect(
      evaluate(trimmed.scene, "main", 3).layers.map((x) => [x.layerId, x.source.sourceFrame]),
    ).toEqual([
      ["v", 2],
      ["right", 7],
    ]);
    expect(() =>
      applyOps(trimmed.scene, [{ ...right, t: "clip.move", inFrame: 3, track: 0 }]),
    ).toThrow(/overlap/);
    expect(() => applyOps(base, [{ ...target, t: "clip.split", frame: 3 }])).toThrow(/inside/);
  });
  it("changes playback speed while preserving the original source endpoints", () => {
    const fast = applyOps(base, [{ ...target, t: "clip.speed", rate: 2 }]).scene;
    expect(fast.compositions.main!.layers[0]!.outFrame).toBe(8);
    expect(evaluate(fast, "main", 7).layers[0]!.source.sourceFrame).toBe(10);
    expect(applyOps(fast, [{ ...target, t: "clip.speed", rate: 1.25 }]).scene).toEqual(base);
    expect(() => applyOps(base, [{ ...target, t: "clip.speed", rate: 0 }])).toThrow();
    expect(() =>
      validateMotionSceneValue(
        makeScene([
          { ...clip, source: { ...clip.source, sourceRef: "file:///x.mp4" } } as SceneLayer,
        ]),
      ),
    ).toThrow();
  });
});
