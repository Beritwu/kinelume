// ACR-SCENE-STUDIO-001: Facts about FP52's public surface that the
// prototype depends on or works around. These assert what is TRUE today, so a later FP52
// change that alters them shows up here.
import { describe, expect, it } from "vitest";
import * as fp52 from "../motion-scene/index.js";
import { applyOps } from "./ops/apply.js";
import { makeScene, rectLayer } from "./test-support/fixtures.js";

describe("FP52 surface facts", () => {
  it("exports bezierSegment1D, solveBezierU, and springProgress per ACR-SCENE-STUDIO-001", () => {
    expect(Object.keys(fp52)).toContain("bezierSegment1D");
    expect(Object.keys(fp52)).toContain("solveBezierU");
    expect(Object.keys(fp52)).toContain("springProgress");
    expect(Object.keys(fp52)).toContain("evaluateTrack");
    expect(Object.keys(fp52)).toContain("validateMotionSceneValue");
  });

  it("accepts __proto__ and constructor as layer ids and composition ids, and evaluates them", () => {
    const s = makeScene([rectLayer("__proto__", 1, 1), rectLayer("constructor", 2, 2)], 0);
    expect(() => fp52.validateMotionSceneValue(s)).not.toThrow();
    const withComp = applyOps(s, [
      {
        t: "comp.add",
        comp: "__proto__",
        composition: { width: 64, height: 64, durationFrames: 30, layers: [] },
      },
    ]).scene;
    const tree = fp52.evaluate(withComp, "main", 0);
    expect(tree.layers.map((l) => l.layerId)).toEqual(["__proto__", "constructor"]);
    expect(() => fp52.evaluate(withComp, "__proto__", 0)).not.toThrow();
    expect(() => fp52.evaluate(s, "constructor", 0)).toThrow();
  });

  it("caps a composition at 200 layers (so 1,000-layer scenarios cannot be validated)", () => {
    const at = makeScene(
      Array.from({ length: 200 }, (_v, i) => rectLayer(`L${i}`, 0, 0)),
      200,
    );
    expect(() => fp52.validateMotionSceneValue(at)).not.toThrow();
    const over = makeScene(
      Array.from({ length: 201 }, (_v, i) => rectLayer(`L${i}`, 0, 0)),
      201,
    );
    expect(() => fp52.validateMotionSceneValue(over)).toThrow();
    expect(fp52.MOTION_SCENE_LIMITS.maxLayers).toBe(200);
  });

  it("only requires nextLayerSeq to be a non-negative integer: it is not tied to the ids in use", () => {
    const s = makeScene([rectLayer("l5", 0, 0)], 0);
    expect(() => fp52.validateMotionSceneValue(s)).not.toThrow();
  });
});
