// FP52 §10 items 1, 2, 3, 5, 16: the pure validator, the frame-pure evaluator,
// curve correctness, edit locality and the source guards.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  MotionSceneError,
  canonicalizeSceneJson,
  evaluate,
  validateMotionScene,
  validateMotionSceneValue,
  validateSceneMarker,
  validateSceneReference,
  type MotionScene,
} from "../../src/motion-scene/index.js";
import { bezierSegment1D, solveBezierU, springProgress } from "../../src/motion-scene/evaluate.js";
import {
  SCENE,
  canonicalSceneBytes,
  sceneWithLastKeyEdited,
  sceneWithMiddleKeyEdited,
} from "./fixtures.js";

const HERE = dirname(fileURLToPath(import.meta.url));

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    Object.freeze(value);
  }
  return value;
}

function render(scene: MotionScene, frame: number): string {
  return canonicalizeSceneJson(evaluate(scene, "main", frame, { seed: 7 }));
}

/** A fixed LCG so the frame choice is deterministic but not sequential. */
function lcg(count: number, seed: number): number[] {
  const out: number[] = [];
  let state = seed;
  for (let index = 0; index < count; index += 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    out.push(state % 90);
  }
  return out;
}

describe("FP52 evaluator frame purity (§10 test 1)", () => {
  it("is byte-identical under any frame order and repeated evaluation", () => {
    const scene = deepFreeze(JSON.parse(JSON.stringify(SCENE)) as MotionScene);
    const sequential = Array.from({ length: 90 }, (_, frame) => render(scene, frame));
    const chosen = lcg(10, 12345);
    for (const frame of chosen) {
      expect(render(scene, frame)).toBe(sequential[frame]);
    }
    const reversed = Array.from({ length: 90 }, (_, index) => render(scene, 89 - index));
    expect(reversed.reverse()).toEqual(sequential);
    const shuffled = [...chosen].reverse();
    for (const frame of shuffled) {
      expect(render(scene, frame)).toBe(sequential[frame]);
    }
    const again = Array.from({ length: 90 }, (_, frame) => render(scene, frame));
    expect(again).toEqual(sequential);
  });

  it("detects a deliberately stateful evaluator variant (negative control)", () => {
    let counter = 0;
    const stateful = (frame: number): string => {
      counter += 1;
      return `${frame}:${counter}`;
    };
    const forward = Array.from({ length: 5 }, (_, frame) => stateful(frame));
    const backward = Array.from({ length: 5 }, (_, index) => stateful(4 - index));
    expect(forward).not.toEqual([...backward].reverse());
  });
});

describe("FP52 curve correctness (§10 test 2)", () => {
  it("a closed-form Bezier matches an independent 200-step bisection", () => {
    const sets = [
      { x: 0.25, c1: 0.1, c2: 0.9 },
      { x: 0.5, c1: 1 / 6, c2: 5 / 6 },
      { x: 0.5, c1: 1, c2: 0 },
      { x: 0.5, c1: 0, c2: 1 },
      { x: 0.9, c1: 0.42, c2: 0.58 },
      { x: 0.5, c1: 0.9999, c2: 0.0001 },
    ];
    for (const set of sets) {
      let low = 0;
      let high = 1;
      for (let index = 0; index < 200; index += 1) {
        const middle = (low + high) / 2;
        const inverse = 1 - middle;
        const bx =
          3 * inverse * inverse * middle * set.c1 +
          3 * inverse * middle * middle * set.c2 +
          middle * middle * middle;
        if (bx < set.x) {
          low = middle;
        } else {
          high = middle;
        }
      }
      const truth = (low + high) / 2;
      // 1e-5 on the parameter; the coarse 200-step bisection is the noise floor
      // of this independent oracle (the py-aep oracle test holds the 1e-6 value
      // tolerance).
      expect(Math.abs(solveBezierU(set.x, set.c1, set.c2) - truth)).toBeLessThan(1e-5);
    }
  });

  it("a 1-D segment with 100/100 influence is exact at the midpoint endpoints", () => {
    // Flat-x segment (influence 100/100): the solver must not diverge.
    const mid = bezierSegment1D(0.5, 0, 1, 0, 100, 0, 100, 0, 100);
    expect(Number.isFinite(mid)).toBe(true);
    expect(Math.abs(mid - 50)).toBeLessThan(1e-6);
    expect(bezierSegment1D(0, 0, 1, 0, 100, 0, 100, 0, 100)).toBeCloseTo(0, 10);
    expect(bezierSegment1D(1, 0, 1, 0, 100, 0, 100, 0, 100)).toBeCloseTo(100, 10);
  });

  it("spring agrees with a Runge-Kutta integration including an overdamped case", () => {
    const integrate = (stiffness: number, damping: number, mass: number, t: number): number => {
      // x'' = (-k x - c x') / m, from x=0, v=0 towards 1 by setting x = y + 1.
      const step = t / 20000;
      let y = -1;
      let v = 0;
      const accel = (value: number, velocity: number): number =>
        (-stiffness * value - damping * velocity) / mass;
      for (let index = 0; index < 20000; index += 1) {
        const k1 = accel(y, v);
        const k2 = accel(y + (step / 2) * v, v + (step / 2) * k1);
        const k3 = accel(y + (step / 2) * (v + (step / 2) * k1), v + (step / 2) * k2);
        const k4 = accel(y + step * (v + (step / 2) * k2), v + step * k3);
        const dv = ((k1 + 2 * k2 + 2 * k3 + k4) / 6) * step;
        y += v * step;
        v += dv;
      }
      return y + 1;
    };
    for (const spring of [
      { stiffness: 100, damping: 12, mass: 1 },
      { stiffness: 180, damping: 26, mass: 2 },
      { stiffness: 40, damping: 30, mass: 1 },
    ]) {
      for (const t of [0.1, 0.4, 1.0]) {
        const closed = springProgress(t, spring);
        const numeric = integrate(spring.stiffness, spring.damping, spring.mass, t);
        expect(Math.abs(closed - numeric)).toBeLessThan(1e-4);
      }
    }
  });
});

describe("FP52 edit locality (§10 test 3, evaluator level)", () => {
  it("an edited middle keyframe changes no frame outside its reach", () => {
    const before = Array.from({ length: 90 }, (_, frame) => render(SCENE, frame));
    const after = sceneWithMiddleKeyEdited([760, 420]);
    // p3 at frame 40 participates in segments [p2,p3] and [p3,p4] => 20..60.
    for (let frame = 0; frame < 90; frame += 1) {
      if (frame < 20 || frame > 60) {
        expect(render(after, frame)).toBe(before[frame]);
      }
    }
    expect(render(after, 40)).not.toBe(before[40]);
  });

  it("an edited last keyframe changes no frame before the previous key", () => {
    const before = Array.from({ length: 90 }, (_, frame) => render(SCENE, frame));
    const after = sceneWithLastKeyEdited([1500, 700]);
    // p5 at frame 89: reach is [p4=60, p5=89].
    for (let frame = 0; frame < 60; frame += 1) {
      expect(render(after, frame)).toBe(before[frame]);
    }
    expect(render(after, 89)).not.toBe(before[89]);
  });
});

describe("FP52 validator (§10 test 5, matrix)", () => {
  const clone = (): Record<string, unknown> =>
    JSON.parse(JSON.stringify(SCENE)) as Record<string, unknown>;

  function layerOf(scene: Record<string, unknown>, index: number): Record<string, unknown> {
    const compositions = scene.compositions as Record<
      string,
      { layers: Record<string, unknown>[] }
    >;
    return compositions.main.layers[index] as Record<string, unknown>;
  }

  it("accepts the reference Scene and is order-insensitive", () => {
    const first = validateMotionScene(canonicalSceneBytes(SCENE));
    const reordered = JSON.parse(
      JSON.stringify({ nextLayerSeq: SCENE.nextLayerSeq, ...SCENE }),
    ) as unknown;
    const second = validateMotionSceneValue(reordered);
    expect(second.canonicalBytes).toBe(first.canonicalBytes);
  });

  const cases: Array<{
    name: string;
    code: string;
    mutate: (scene: Record<string, unknown>) => void;
  }> = [
    {
      name: "unknown parent",
      code: "unknown-layer",
      mutate: (scene) => {
        layerOf(scene, 1).parent = "nope";
      },
    },
    {
      name: "unknown matte source",
      code: "unknown-layer",
      mutate: (scene) => {
        (layerOf(scene, 3).matte as Record<string, unknown>).source = "nope";
      },
    },
    {
      name: "self parent",
      code: "parent-cycle",
      mutate: (scene) => {
        layerOf(scene, 1).parent = "card";
      },
    },
    {
      name: "three-cycle",
      code: "parent-cycle",
      mutate: (scene) => {
        layerOf(scene, 1).parent = "matteSrc";
        layerOf(scene, 2).parent = "label";
        layerOf(scene, 3).parent = "card";
      },
    },
    {
      name: "window with in not less than out",
      code: "bad-time-window",
      mutate: (scene) => {
        layerOf(scene, 0).inFrame = 50;
        layerOf(scene, 0).outFrame = 50;
      },
    },
    {
      name: "window beyond duration",
      code: "bad-time-window",
      mutate: (scene) => {
        layerOf(scene, 0).outFrame = 91;
      },
    },
    {
      name: "non-integer frame",
      code: "bad-time-window",
      mutate: (scene) => {
        layerOf(scene, 0).inFrame = 1.5;
      },
    },
    {
      name: "negative frame",
      code: "bad-time-window",
      mutate: (scene) => {
        layerOf(scene, 0).inFrame = -1;
      },
    },
    {
      name: "duplicate layerId",
      code: "duplicate-id",
      mutate: (scene) => {
        layerOf(scene, 1).layerId = "bg";
      },
    },
    {
      name: "keyframes not ascending",
      code: "keyframe-order",
      mutate: (scene) => {
        const track = (layerOf(scene, 1).transform as Record<string, { keys: { frame: number }[] }>)
          .position;
        track.keys[1].frame = 0;
      },
    },
    {
      name: "NaN",
      code: "unsafe-value",
      mutate: (scene) => {
        (
          (layerOf(scene, 1).transform as Record<string, Record<string, unknown>>)
            .opacity as Record<string, unknown>
        ).value = Number.NaN;
      },
    },
    {
      name: "URL",
      code: "asset-ref-invalid",
      mutate: (scene) => {
        (layerOf(scene, 3).source as Record<string, unknown>).text = "https://example.com/a.png";
      },
    },
    {
      name: "file path",
      code: "asset-ref-invalid",
      mutate: (scene) => {
        (layerOf(scene, 3).source as Record<string, unknown>).text = "file:///etc/passwd";
      },
    },
    {
      name: "asset-style sha256",
      code: "asset-ref-invalid",
      mutate: (scene) => {
        (layerOf(scene, 3).source as Record<string, unknown>).text = `sha256:${"a".repeat(64)}`;
      },
    },
    {
      name: "CSS-injection colour",
      code: "unsafe-value",
      mutate: (scene) => {
        (layerOf(scene, 0).source as Record<string, unknown>).fill = "red;background:url(http://x)";
      },
    },
    {
      name: "font outside the whitelist",
      code: "unsafe-value",
      mutate: (scene) => {
        (layerOf(scene, 3).source as Record<string, unknown>).fontFamily = "Comic Sans MS";
      },
    },
    {
      name: "unknown key on the Scene",
      code: "unknown-field",
      mutate: (scene) => {
        scene.extra = true;
      },
    },
    {
      name: "unknown key on a layer",
      code: "unknown-field",
      mutate: (scene) => {
        layerOf(scene, 0).extra = true;
      },
    },
    {
      name: "unknown key on a keyframe",
      code: "unknown-field",
      mutate: (scene) => {
        const track = (
          layerOf(scene, 1).transform as Record<string, { keys: Record<string, unknown>[] }>
        ).position;
        track.keys[0].extra = true;
      },
    },
    {
      name: "version mismatch",
      code: "bad-scene",
      mutate: (scene) => {
        scene.sceneVersion = "2";
      },
    },
    {
      name: "fps out of range",
      code: "unsafe-value",
      mutate: (scene) => {
        scene.fps = 0;
      },
    },
    {
      name: "too many effects",
      code: "scene-too-large",
      mutate: (scene) => {
        const layer = layerOf(scene, 0);
        layer.effects = Array.from({ length: 9 }, (_, index) => ({
          effectId: `e${index}`,
          kind: "blur",
          radius: { kind: "static", value: 1 },
        }));
      },
    },
    {
      name: "opacity out of range",
      code: "unsafe-value",
      mutate: (scene) => {
        (
          (layerOf(scene, 1).transform as Record<string, Record<string, unknown>>)
            .opacity as Record<string, unknown>
        ).value = 2;
      },
    },
    {
      name: "negative zero (-0) in integer field",
      code: "unsafe-value",
      mutate: (scene) => {
        scene.nextLayerSeq = -0;
      },
    },
    {
      name: "negative zero (-0) in float vector",
      code: "unsafe-value",
      mutate: (scene) => {
        (
          (layerOf(scene, 0).transform as Record<string, Record<string, unknown>>)
            .position as Record<string, unknown>
        ).value = [-0, 100];
      },
    },
  ];

  for (const testCase of cases) {
    it(`refuses ${testCase.name}`, () => {
      const scene = clone();
      testCase.mutate(scene);
      try {
        validateMotionSceneValue(scene);
        throw new Error("expected a refusal");
      } catch (error) {
        expect(error).toBeInstanceOf(MotionSceneError);
        expect((error as MotionSceneError).code).toBe(testCase.code);
      }
    });
  }

  it("refuses raw JSON bytes containing -0 so canonical bytes always match stored bytes", () => {
    const rawWithNegativeZero = canonicalizeSceneJson(SCENE).replace(
      '"nextLayerSeq":4',
      '"nextLayerSeq":-0',
    );
    expect(() => validateMotionScene(rawWithNegativeZero)).toThrow(MotionSceneError);
  });

  it("refuses an oversize payload BEFORE parsing", () => {
    const huge = `{"padding":"${"x".repeat(300 * 1024)}"}`;
    try {
      validateMotionScene(huge);
      throw new Error("expected a refusal");
    } catch (error) {
      expect((error as MotionSceneError).code).toBe("scene-too-large");
    }
  });

  it("validates the marker and reference forms with closed keys", () => {
    const ref = `sha256:${"a".repeat(64)}`;
    expect(
      validateSceneMarker({ kind: "scene-ref", sceneRef: ref, sceneBytes: 10, sceneVersion: "1" })
        .sceneRef,
    ).toBe(ref);
    expect(validateSceneReference({ kind: "scene-ref", sceneRef: ref }).sceneRef).toBe(ref);
    expect(() =>
      validateSceneMarker({
        kind: "scene-ref",
        sceneRef: ref,
        sceneBytes: 10,
        sceneVersion: "1",
        extra: 1,
      }),
    ).toThrow(MotionSceneError);
    expect(() =>
      validateSceneReference({ kind: "scene-ref", sceneRef: ref, sceneBytes: 10 }),
    ).toThrow(MotionSceneError);
  });
});

describe("FP52 source guards (§10 test 16)", () => {
  const evaluateSource = readFileSync(join(HERE, "../../src/motion-scene/evaluate.ts"), "utf8");

  it("has no module-level mutable declaration in the evaluator", () => {
    expect(/^(let|var)\s/m.test(evaluateSource)).toBe(false);
  });

  it("does not use Remotion spring or delete CAS bytes", () => {
    expect(evaluateSource.includes("remotion")).toBe(false);
    expect(/rmSync|unlink/.test(evaluateSource)).toBe(false);
  });
});
