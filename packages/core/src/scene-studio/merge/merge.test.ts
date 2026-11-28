// ACR-SCENE-STUDIO-001: ST-05 three-way merge tests (spec 4.3 group B).
import { describe, expect, it } from "vitest";
import { validateMotionSceneValue } from "../fp52.js";
import type { MotionScene, SceneLayer } from "../fp52.js";
import { applyOps } from "../ops/apply.js";
import type { Op } from "../ops/types.js";
import { deepEqual } from "../json.js";
import { makeScene, rectLayer, rng, textLayer } from "../test-support/fixtures.js";
import { diff3Merge } from "./diff3.js";
import { threeWayMerge } from "./merge.js";

const L = (s: MotionScene): readonly SceneLayer[] => s.compositions.main!.layers;
const ids = (s: MotionScene): string[] => L(s).map((l) => l.layerId);
const edit = (s: MotionScene, ...ops: Op[]): MotionScene => applyOps(s, ops).scene;
const pos = (s: MotionScene, id: string): unknown =>
  (L(s).find((l) => l.layerId === id)!.transform.position as { value: unknown }).value;
const seed = (id: string, x = 0, y = 0): never => ({ ...rectLayer(id, x, y) }) as never;

describe("ST-05 diff3 over id lists", () => {
  it("applies non-overlapping edits from both sides", () => {
    const r = diff3Merge(
      ["a", "b", "c", "d"],
      ["a", "b", "c", "d", "e"],
      ["x", "a", "b", "c", "d"],
    );
    expect(r.merged).toEqual(["x", "a", "b", "c", "d", "e"]);
    expect(r.hardConflicts).toBe(0);
  });

  it("identical edits on both sides are not a conflict", () => {
    const r = diff3Merge(["a", "b", "c"], ["a", "c", "b"], ["a", "c", "b"]);
    expect(r.merged).toEqual(["a", "c", "b"]);
    expect(r.hardConflicts).toBe(0);
  });

  it("different edits of the same region are a hard conflict and theirs wins", () => {
    const r = diff3Merge(["a", "b", "c"], ["a", "x", "c"], ["a", "y", "c"]);
    expect(r.hardConflicts).toBe(1);
    expect(r.merged).toEqual(["a", "x", "c"]);
  });

  it("adjacent edits both apply and are flagged soft", () => {
    const r = diff3Merge(["a", "b", "c", "d"], ["a", "c", "d"], ["a", "b", "d"]);
    expect(r.merged).toEqual(["a", "d"]);
    expect(r.softConflicts).toBe(1);
    expect(r.hardConflicts).toBe(0);
  });
});

describe("ST-05 threeWayMerge", () => {
  const base = makeScene([textLayer("T", "Hello"), rectLayer("R", 100, 100)], 2);

  it("no change on either side is a no-op; one-sided changes pass through", () => {
    expect(threeWayMerge(base, base, base).conflicts).toEqual([]);
    expect(deepEqual(threeWayMerge(base, base, base).merged, base, 0)).toBe(true);
    const changed = edit(base, {
      t: "field.set",
      comp: "main",
      layerId: "T",
      path: "source.text",
      to: "Hi",
    });
    expect(deepEqual(threeWayMerge(base, base, changed).merged, changed, 0)).toBe(true);
    expect(deepEqual(threeWayMerge(base, changed, base).merged, changed, 0)).toBe(true);
    expect(deepEqual(threeWayMerge(base, changed, changed).merged, changed, 0)).toBe(true);
  });

  it("an AI document over a stale base keeps the human's earlier move (SEQ-1 step 3)", () => {
    const head = edit(base, {
      t: "track.setStatic",
      comp: "main",
      layerId: "R",
      prop: "position",
      value: [140, 100],
    });
    const ai = edit(base, {
      t: "field.set",
      comp: "main",
      layerId: "T",
      path: "source.text",
      to: "Hi",
    }); // R still at 100,100
    const r = threeWayMerge(base, head, ai);
    expect(pos(r.merged, "R")).toEqual([140, 100]);
    expect((L(r.merged)[0]!.source as { text: string }).text).toBe("Hi");
    expect(r.conflicts).toEqual([]);
    expect(r.overridden).toEqual([]);
  });

  it("both sides change one field differently: prefer=mine overrides and records, report keeps theirs and reports", () => {
    const t = edit(base, {
      t: "track.setStatic",
      comp: "main",
      layerId: "R",
      prop: "position",
      value: [1, 1],
    });
    const m = edit(base, {
      t: "track.setStatic",
      comp: "main",
      layerId: "R",
      prop: "position",
      value: [2, 2],
    });
    const mine = threeWayMerge(base, t, m);
    expect(pos(mine.merged, "R")).toEqual([2, 2]);
    expect(mine.overridden.length).toBeGreaterThan(0);
    expect(mine.conflicts).toEqual([]);
    const rep = threeWayMerge(base, t, m, { prefer: "report" });
    expect(pos(rep.merged, "R")).toEqual([1, 1]);
    expect(rep.conflicts.some((c) => c.code === "field-changed")).toBe(true);
  });

  it("one side appends a layer while the other edits a field: both land, no conflict", () => {
    const t = edit(base, { t: "layer.add", comp: "main", layer: seed("N") });
    const m = edit(base, {
      t: "field.set",
      comp: "main",
      layerId: "T",
      path: "source.text",
      to: "Hi",
    });
    const r = threeWayMerge(base, t, m);
    expect(ids(r.merged)).toEqual(["T", "R", "N"]);
    expect((L(r.merged)[0]!.source as { text: string }).text).toBe("Hi");
    expect(r.conflicts).toEqual([]);
  });

  it("both add the same id with different fields: merged field-wise, the clashing field is a policy decision", () => {
    const t = edit(base, {
      t: "layer.add",
      comp: "main",
      layer: {
        ...rectLayer("N", 5, 5),
        source: { shape: "rect", w: 10, h: 10, fill: "#ff0000" },
      } as never,
    });
    const m = edit(base, {
      t: "layer.add",
      comp: "main",
      layer: {
        ...rectLayer("N", 5, 5),
        source: { shape: "rect", w: 10, h: 10, fill: "#0000ff", stroke: "#000000" },
      } as never,
    });
    const r = threeWayMerge(base, t, m, { prefer: "report" });
    const n = L(r.merged).find((l) => l.layerId === "N")!;
    expect((n.source as { fill?: string; stroke?: string }).fill).toBe("#ff0000");
    expect((n.source as { stroke?: string }).stroke).toBe("#000000");
    expect(r.conflicts.some((c) => c.code === "field-changed")).toBe(true);
  });

  it("one side moves X, the other deletes it and theirs did not edit it: X is not resurrected", () => {
    const t = edit(base, { t: "layer.move", comp: "main", layerId: "R", afterId: null });
    const m = edit(base, { t: "layer.remove", comp: "main", layerId: "R" });
    const r = threeWayMerge(base, t, m);
    expect(ids(r.merged)).toEqual(["T"]);
    const r2 = threeWayMerge(base, m, t);
    expect(ids(r2.merged)).toEqual(["T"]);
  });

  it("one side deletes, the other edits: a presence conflict and the edit is kept (no silent loss)", () => {
    const t = edit(base, { t: "layer.remove", comp: "main", layerId: "R" });
    const m = edit(base, {
      t: "track.setStatic",
      comp: "main",
      layerId: "R",
      prop: "position",
      value: [7, 7],
    });
    const r = threeWayMerge(base, t, m);
    expect(ids(r.merged)).toContain("R");
    expect(pos(r.merged, "R")).toEqual([7, 7]);
    expect(r.conflicts.some((c) => c.code === "presence")).toBe(true);
  });

  it("the author deleting what the head edited: prefer=mine deletes and records, report keeps the edit", () => {
    const t = edit(base, {
      t: "track.setStatic",
      comp: "main",
      layerId: "R",
      prop: "position",
      value: [7, 7],
    });
    const m = edit(base, { t: "layer.remove", comp: "main", layerId: "R" });
    const mine = threeWayMerge(base, t, m);
    expect(ids(mine.merged)).toEqual(["T"]);
    expect(mine.overridden).toContain("main/layers/R (deleted)");
    const rep = threeWayMerge(base, t, m, { prefer: "report" });
    expect(ids(rep.merged)).toContain("R");
    expect(rep.conflicts.some((c) => c.code === "presence")).toBe(true);
  });

  it("two sides moving X to different places leaves X exactly once and reports an order conflict", () => {
    const b = makeScene(
      [
        rectLayer("A", 0, 0),
        rectLayer("B", 0, 0),
        rectLayer("X", 0, 0),
        rectLayer("C", 0, 0),
        rectLayer("D", 0, 0),
      ],
      0,
    );
    const t = edit(b, { t: "layer.move", comp: "main", layerId: "X", afterId: null });
    const m = edit(b, { t: "layer.move", comp: "main", layerId: "X", afterId: "D" });
    const r = threeWayMerge(b, t, m);
    expect(ids(r.merged).filter((i) => i === "X")).toHaveLength(1);
    expect(ids(r.merged).sort()).toEqual(["A", "B", "C", "D", "X"]);
    expect(r.conflicts.some((c) => c.code === "order-changed")).toBe(true);
    expect(() => validateMotionSceneValue(r.merged)).not.toThrow();
  });

  it("reorders on both sides in different regions both apply; the result is stable", () => {
    const b = makeScene(
      [rectLayer("A", 0, 0), rectLayer("B", 0, 0), rectLayer("C", 0, 0), rectLayer("D", 0, 0)],
      0,
    );
    const t = edit(b, { t: "layer.move", comp: "main", layerId: "A", afterId: "D" }); // B C D A
    const m = edit(b, { t: "layer.move", comp: "main", layerId: "D", afterId: null }); // D A B C
    const r1 = threeWayMerge(b, t, m);
    const r2 = threeWayMerge(b, t, m);
    expect(ids(r1.merged)).toEqual(ids(r2.merged));
    expect(ids(r1.merged).sort()).toEqual(["A", "B", "C", "D"]);
  });

  it("a parent that the head deleted turns the author's reparent into an invariant conflict, reverted", () => {
    const b = makeScene([rectLayer("P", 0, 0), rectLayer("C", 0, 0)], 0);
    const t = edit(b, { t: "layer.remove", comp: "main", layerId: "P" });
    const m = edit(b, { t: "layer.reparent", comp: "main", layerId: "C", parent: "P" });
    const r = threeWayMerge(b, t, m);
    expect(ids(r.merged)).toEqual(["C"]);
    expect(L(r.merged)[0]!.parent).toBeUndefined();
    expect(r.conflicts.some((c) => c.code === "invariant")).toBe(true);
  });

  it("parent edits that combine into a cycle are repaired and reported", () => {
    const b = makeScene([rectLayer("A", 0, 0), rectLayer("B", 0, 0)], 0);
    const t = edit(b, { t: "layer.reparent", comp: "main", layerId: "A", parent: "B" });
    const m = edit(b, { t: "layer.reparent", comp: "main", layerId: "B", parent: "A" });
    const r = threeWayMerge(b, t, m);
    expect(() => validateMotionSceneValue(r.merged)).not.toThrow();
    expect(r.conflicts.some((c) => c.code === "invariant")).toBe(true);
  });

  it("ids named __proto__ and constructor do not crash or pollute", () => {
    const b = edit(
      base,
      { t: "layer.add", comp: "main", layer: seed("__proto__") },
      { t: "layer.add", comp: "main", layer: seed("constructor") },
    );
    const t = edit(b, {
      t: "track.setStatic",
      comp: "main",
      layerId: "__proto__",
      prop: "position",
      value: [3, 3],
    });
    const m = edit(b, {
      t: "field.set",
      comp: "main",
      layerId: "constructor",
      path: "source.fill",
      to: "#00ff00",
    });
    const r = threeWayMerge(b, t, m);
    expect(pos(r.merged, "__proto__")).toEqual([3, 3]);
    expect(
      (L(r.merged).find((l) => l.layerId === "constructor")!.source as { fill: string }).fill,
    ).toBe("#00ff00");
    expect(({} as Record<string, unknown>).fill).toBeUndefined();
  });

  it("effects are merged by effectId: both sides add different effects and both survive", () => {
    const e = (id: string) =>
      ({ effectId: id, kind: "drop-shadow", dx: 1, dy: 1, blur: 1, color: "#000000" }) as const;
    const t = edit(base, { t: "effect.add", comp: "main", layerId: "R", effect: e("e1") });
    const m = edit(base, { t: "effect.add", comp: "main", layerId: "R", effect: e("e2") });
    const r = threeWayMerge(base, t, m);
    expect(
      L(r.merged)[1]!
        .effects.map((x) => x.effectId)
        .sort(),
    ).toEqual(["e1", "e2"]);
  });

  it("keyframes: edits to different keys both apply; two new keys on one frame keep the head track and report", () => {
    const k = (frames: number[]): MotionScene =>
      makeScene([
        rectLayer("K", 0, 0, {
          transform: {
            position: {
              kind: "keyframes",
              keys: frames.map((f, i) => ({
                keyId: `k${i + 1}`,
                frame: f,
                value: [f, 0],
                interp: "linear" as const,
              })),
            },
          },
        }),
      ]);
    const b = k([0, 30]);
    const t = edit(b, {
      t: "key.set",
      comp: "main",
      layerId: "K",
      prop: "position",
      keyId: "k1",
      field: "value",
      to: [9, 9],
    });
    const m = edit(b, {
      t: "key.set",
      comp: "main",
      layerId: "K",
      prop: "position",
      keyId: "k2",
      field: "value",
      to: [8, 8],
    });
    const r = threeWayMerge(b, t, m);
    const keys = (
      r.merged.compositions.main!.layers[0]!.transform.position as unknown as {
        keys: { value: number[] }[];
      }
    ).keys;
    expect(keys.map((x) => x.value)).toEqual([
      [9, 9],
      [8, 8],
    ]);
    const t2 = edit(b, {
      t: "key.add",
      comp: "main",
      layerId: "K",
      prop: "position",
      key: { keyId: "ka", frame: 15, value: [1, 1], interp: "hold" },
    });
    const m2 = edit(b, {
      t: "key.add",
      comp: "main",
      layerId: "K",
      prop: "position",
      key: { keyId: "kb", frame: 15, value: [2, 2], interp: "hold" },
    });
    const r2 = threeWayMerge(b, t2, m2);
    expect(r2.conflicts.some((c) => c.code === "invariant")).toBe(true);
    expect(() => validateMotionSceneValue(r2.merged)).not.toThrow();
  });

  it("fps, composition fields and nextLayerSeq: counters take the maximum", () => {
    const t = edit(
      base,
      { t: "layer.add", comp: "main", layer: seed("a") },
      {
        t: "layer.add",
        comp: "main",
        layer: { ...rectLayer("b", 0, 0), layerId: undefined } as never,
      },
    );
    const m = edit(base, { t: "comp.set", comp: "main", path: "width", to: 1920 });
    const r = threeWayMerge(base, t, m);
    expect(r.merged.nextLayerSeq).toBe(t.nextLayerSeq);
    expect(r.merged.compositions.main!.width).toBe(1920);
  });

  it("scales: 1,000 layers with a change on each side (unvalidated), timing recorded", () => {
    const mk = (): MotionScene =>
      makeScene(
        Array.from({ length: 1000 }, (_v, i) => rectLayer(`L${i}`, i, i)),
        1000,
      );
    const b = mk();
    const t = applyOps(
      b,
      [{ t: "track.setStatic", comp: "main", layerId: "L10", prop: "position", value: [0, 0] }],
      { validate: false },
    ).scene;
    const m = applyOps(
      b,
      [{ t: "field.set", comp: "main", layerId: "L900", path: "source.fill", to: "#00ff00" }],
      { validate: false },
    ).scene;
    const t0 = performance.now();
    const r = threeWayMerge(b, t, m, { validate: false });
    const ms = performance.now() - t0;
    console.info(`[studio-exp-timing] threeWayMerge 1000 layers (unvalidated) ${ms.toFixed(1)} ms`);
    expect(pos(r.merged, "L10")).toEqual([0, 0]);
    expect((L(r.merged)[900]!.source as { fill: string }).fill).toBe("#00ff00");
    expect(ms).toBeLessThan(15000);
  });

  it("FP52 caps a composition at 200 layers, so a 1,000-layer Scene cannot be validated at all", () => {
    const big = makeScene(
      Array.from({ length: 201 }, (_v, i) => rectLayer(`L${i}`, 0, 0)),
      201,
    );
    expect(() => validateMotionSceneValue(big)).toThrow();
  });
});

describe("ST-05 merge properties", () => {
  it("merge(base, X, base) = X, merge(base, base, X) = X, merge(base, X, X) = X, and merged Scenes always validate (150 random pairs)", () => {
    const rand = rng(99);
    const mutate = (s: MotionScene, tag: string): MotionScene => {
      let cur = s;
      for (let i = 0; i < 1 + Math.floor(rand() * 4); i += 1) {
        const lid = ids(cur)[Math.floor(rand() * ids(cur).length)] ?? "T";
        const pick = Math.floor(rand() * 6);
        const ops: Op[] =
          pick === 0
            ? [
                {
                  t: "layer.add",
                  comp: "main",
                  layer: seed(`${tag}${i}`, rand() * 10, 1),
                  afterId: rand() < 0.5 ? null : lid,
                },
              ]
            : pick === 1 && ids(cur).length > 1
              ? [{ t: "layer.remove", comp: "main", layerId: lid }]
              : pick === 2
                ? [
                    {
                      t: "layer.move",
                      comp: "main",
                      layerId: lid,
                      afterId:
                        rand() < 0.4
                          ? null
                          : (ids(cur)[Math.floor(rand() * ids(cur).length)] ?? null),
                    },
                  ]
                : pick === 3
                  ? [
                      {
                        t: "track.setStatic",
                        comp: "main",
                        layerId: lid,
                        prop: "position",
                        value: [Math.round(rand() * 99), 1],
                      },
                    ]
                  : pick === 4
                    ? [
                        {
                          t: "field.set",
                          comp: "main",
                          layerId: lid,
                          path: "inFrame",
                          to: Math.floor(rand() * 100),
                        },
                      ]
                    : [
                        {
                          t: "layer.reparent",
                          comp: "main",
                          layerId: lid,
                          parent:
                            rand() < 0.5
                              ? null
                              : (ids(cur)[Math.floor(rand() * ids(cur).length)] ?? null),
                        },
                      ];
        try {
          cur = applyOps(cur, ops).scene;
        } catch {
          // refused, keep
        }
      }
      return cur;
    };
    for (let n = 0; n < 150; n += 1) {
      const b = makeScene(
        [textLayer("T", "Hello"), rectLayer("R", 1, 2), rectLayer("S", 3, 4), rectLayer("U", 5, 6)],
        0,
      );
      const x = mutate(b, "x");
      const y = mutate(b, "y");
      expect(deepEqual(threeWayMerge(b, x, b).merged, x, 0)).toBe(true);
      expect(deepEqual(threeWayMerge(b, b, x).merged, x, 0)).toBe(true);
      expect(deepEqual(threeWayMerge(b, x, x).merged, x, 0)).toBe(true);
      const both = threeWayMerge(b, x, y);
      expect(() => validateMotionSceneValue(both.merged)).not.toThrow();
    }
  });
});
