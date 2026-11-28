// ACR-SCENE-STUDIO-001: ST-03 applyOps tests.
import { describe, expect, it } from "vitest";
import { canonicalizeSceneJson, validateMotionSceneValue } from "../fp52.js";
import type { MotionScene, SceneLayer } from "../fp52.js";
import { StudioError } from "../errors.js";
import { makeScene, rectLayer, rng, seedWithoutId, textLayer } from "../test-support/fixtures.js";
import { applyOps } from "./apply.js";
import type { Op } from "./types.js";

function keyedLayer(id: string): SceneLayer {
  return rectLayer(id, 0, 0, {
    transform: {
      position: {
        kind: "keyframes",
        keys: [
          { keyId: "k1", frame: 0, value: [0, 0], interp: "linear" },
          { keyId: "k2", frame: 30, value: [100, 0], interp: "linear" },
          { keyId: "k3", frame: 60, value: [100, 100], interp: "linear" },
        ],
      },
    },
  });
}

const bytes = (s: MotionScene): string => canonicalizeSceneJson(s);
const layers = (s: MotionScene): readonly SceneLayer[] => s.compositions.main!.layers;
const errorOf = (fn: () => unknown): StudioError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StudioError) {
      return e;
    }
    throw e;
  }
  throw new Error("expected a StudioError");
};

describe("ST-03 applyOps", () => {
  const base = makeScene([textLayer("T", "Hello"), rectLayer("R", 100, 100)], 0);

  it("records the real `from` of every change and never mutates the input", () => {
    const before = bytes(base);
    const r = applyOps(base, [
      { t: "field.set", comp: "main", layerId: "T", path: "source.text", to: "Hi" },
      { t: "track.setStatic", comp: "main", layerId: "R", prop: "position", value: [140, 100] },
    ]);
    expect(bytes(base)).toBe(before);
    expect(r.recs[0]).toMatchObject({
      r: "field.set",
      path: "source.text",
      from: "Hello",
      to: "Hi",
    });
    expect(r.recs[1]).toMatchObject({
      r: "field.set",
      path: "transform.position",
      from: { kind: "static", value: [100, 100] },
    });
    expect(() => validateMotionSceneValue(r.scene)).not.toThrow();
  });

  it("allocates layer ids from nextLayerSeq and never reuses one after a removal", () => {
    const a = applyOps(base, [
      { t: "layer.add", comp: "main", layer: rectLayer("x", 0, 0) as never },
    ]).scene; // explicit id
    expect(layers(a).map((l) => l.layerId)).toEqual(["T", "R", "x"]);
    const seed = seedWithoutId(rectLayer("ignored", 1, 1));
    const one = applyOps(base, [{ t: "layer.add", comp: "main", layer: seed as never }]);
    expect(layers(one.scene).at(-1)!.layerId).toBe("l0");
    expect(one.scene.nextLayerSeq).toBe(1);
    const removed = applyOps(one.scene, [{ t: "layer.remove", comp: "main", layerId: "l0" }]).scene;
    const two = applyOps(removed, [{ t: "layer.add", comp: "main", layer: seed as never }]);
    expect(layers(two.scene).at(-1)!.layerId).toBe("l1");
  });

  it("refuses -0 in Studio operations so canonicalizeSceneJson never silently normalizes -0 to 0", () => {
    expect(
      errorOf(() =>
        applyOps(base, [
          { t: "track.setStatic", comp: "main", layerId: "R", prop: "position", value: [-0, 100] },
        ]),
      ).code,
    ).toBe("non-finite");
    expect(
      errorOf(() =>
        applyOps(base, [{ t: "field.set", comp: "main", layerId: "R", path: "inFrame", to: -0 }]),
      ).code,
    ).toBe("non-finite");
  });

  it("a batch with one bad target fails as a whole and the input stays byte-identical", () => {
    const before = bytes(base);
    const e = errorOf(() =>
      applyOps(base, [
        { t: "field.set", comp: "main", layerId: "T", path: "source.text", to: "Changed" },
        { t: "field.set", comp: "main", layerId: "nope", path: "source.text", to: "x" },
      ]),
    );
    expect(e.code).toBe("unknown-layer");
    expect(bytes(base)).toBe(before);
  });

  it("layer.reparent that would close a cycle is refused with parent-cycle", () => {
    const s = makeScene([rectLayer("A", 0, 0), rectLayer("B", 0, 0, { parent: "A" })]);
    expect(
      errorOf(() => applyOps(s, [{ t: "layer.reparent", comp: "main", layerId: "A", parent: "B" }]))
        .code,
    ).toBe("parent-cycle");
    expect(
      errorOf(() => applyOps(s, [{ t: "layer.reparent", comp: "main", layerId: "A", parent: "A" }]))
        .code,
    ).toBe("parent-cycle");
  });

  it("key.moveFrames clamps a group move at the nearest unselected neighbour", () => {
    const s = makeScene([keyedLayer("K")]);
    const up = applyOps(s, [
      {
        t: "key.moveFrames",
        comp: "main",
        layerId: "K",
        prop: "position",
        keyIds: ["k1"],
        delta: 100,
      },
    ]);
    expect(up.clamped).toBe(true);
    const frames = (sc: MotionScene): number[] =>
      (layers(sc)[0]!.transform.position as unknown as { keys: { frame: number }[] }).keys.map(
        (k) => k.frame,
      );
    expect(frames(up.scene)).toEqual([29, 30, 60]);
    const down = applyOps(s, [
      {
        t: "key.moveFrames",
        comp: "main",
        layerId: "K",
        prop: "position",
        keyIds: ["k2", "k3"],
        delta: -100,
      },
    ]);
    expect(frames(down.scene)).toEqual([0, 1, 31]);
    const exact = applyOps(s, [
      {
        t: "key.moveFrames",
        comp: "main",
        layerId: "K",
        prop: "position",
        keyIds: ["k2", "k3"],
        delta: 5,
      },
    ]);
    expect(exact.clamped).toBe(false);
    expect(frames(exact.scene)).toEqual([0, 35, 65]);
  });

  it("key operations never produce duplicate frames or unordered keys, and collisions are refused", () => {
    const s = makeScene([keyedLayer("K")]);
    expect(
      errorOf(() =>
        applyOps(s, [
          {
            t: "key.add",
            comp: "main",
            layerId: "K",
            prop: "position",
            key: { keyId: "k9", frame: 30, value: [1, 1], interp: "hold" },
          },
        ]),
      ).code,
    ).toBe("key-collision");
    expect(
      errorOf(() =>
        applyOps(s, [
          {
            t: "key.set",
            comp: "main",
            layerId: "K",
            prop: "position",
            keyId: "k1",
            field: "frame",
            to: 60,
          },
        ]),
      ).code,
    ).toBe("key-collision");
    expect(
      errorOf(() =>
        applyOps(s, [
          {
            t: "key.moveFrames",
            comp: "main",
            layerId: "K",
            prop: "position",
            keyIds: ["k1"],
            delta: 1.5,
          },
        ]),
      ).code,
    ).toBe("bad-op");
  });

  it("rejects NaN and Infinity anywhere in an operation", () => {
    expect(
      errorOf(() =>
        applyOps(base, [
          {
            t: "track.setStatic",
            comp: "main",
            layerId: "R",
            prop: "position",
            value: [Number.NaN, 0],
          },
        ]),
      ).code,
    ).toBe("non-finite");
    expect(
      errorOf(() =>
        applyOps(base, [
          {
            t: "field.set",
            comp: "main",
            layerId: "R",
            path: "source.w",
            to: Number.POSITIVE_INFINITY,
          },
        ]),
      ).code,
    ).toBe("non-finite");
  });

  it("wraps an FP52 validator refusal as a typed invalid-scene error carrying the FP52 code", () => {
    const e = errorOf(() =>
      applyOps(base, [
        { t: "field.set", comp: "main", layerId: "R", path: "outFrame", to: 999_999 },
      ]),
    );
    expect(e.code).toBe("invalid-scene");
    expect(e.sceneCode).toBeDefined();
    const dangling = errorOf(() =>
      applyOps(base, [
        { t: "matte.set", comp: "main", layerId: "R", matte: { mode: "alpha", source: "ghost" } },
      ]),
    );
    expect(dangling.code).toBe("invalid-scene");
  });

  it("removing a layer another layer still points at is refused as a whole (no silent reparent)", () => {
    const s = makeScene([rectLayer("A", 0, 0), rectLayer("B", 0, 0, { parent: "A" })]);
    expect(
      errorOf(() => applyOps(s, [{ t: "layer.remove", comp: "main", layerId: "A" }])).code,
    ).toBe("invalid-scene");
    const ok = applyOps(s, [
      { t: "layer.reparent", comp: "main", layerId: "B", parent: null },
      { t: "layer.remove", comp: "main", layerId: "A" },
    ]);
    expect(layers(ok.scene).map((l) => l.layerId)).toEqual(["B"]);
  });

  it("strict replay refuses a record whose `from` no longer matches", () => {
    const first = applyOps(base, [
      { t: "field.set", comp: "main", layerId: "T", path: "source.text", to: "Hi" },
    ]);
    const drifted = applyOps(base, [
      { t: "field.set", comp: "main", layerId: "T", path: "source.text", to: "Other" },
    ]).scene;
    expect(errorOf(() => applyOps(drifted, first.recs, { strict: true })).code).toBe(
      "from-mismatch",
    );
    expect(
      applyOps(base, first.recs, { strict: true }).scene.compositions.main!.layers[0]!.source,
    ).toMatchObject({ text: "Hi" });
  });

  it("is safe for ids named __proto__ and constructor and does not pollute Object.prototype", () => {
    const seed = (id: string): never => ({ ...rectLayer(id, 1, 1) }) as never;
    const r = applyOps(base, [
      { t: "layer.add", comp: "main", layer: seed("__proto__") },
      { t: "layer.add", comp: "main", layer: seed("constructor") },
      { t: "track.setStatic", comp: "main", layerId: "__proto__", prop: "position", value: [5, 5] },
      { t: "layer.move", comp: "main", layerId: "constructor", afterId: null },
    ]);
    expect(layers(r.scene).map((l) => l.layerId)).toEqual(["constructor", "T", "R", "__proto__"]);
    expect(({} as Record<string, unknown>).value).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, "polluted")).toBe(false);
    const comp = applyOps(r.scene, [
      {
        t: "comp.add",
        comp: "__proto__",
        composition: { width: 100, height: 100, durationFrames: 30, layers: [] },
      },
    ]).scene;
    expect(Object.keys(comp.compositions)).toContain("__proto__");
    expect(Object.getPrototypeOf(comp.compositions)).toBe(Object.prototype);
  });

  it("supports effect add, move, set and remove by effectId", () => {
    const e1 = {
      effectId: "e1",
      kind: "drop-shadow",
      dx: 1,
      dy: 1,
      blur: 2,
      color: "#000000",
    } as const;
    const e2 = {
      effectId: "e2",
      kind: "drop-shadow",
      dx: 2,
      dy: 2,
      blur: 3,
      color: "#111111",
    } as const;
    const a = applyOps(base, [
      { t: "effect.add", comp: "main", layerId: "R", effect: e1 },
      { t: "effect.add", comp: "main", layerId: "R", effect: e2 },
      { t: "effect.move", comp: "main", layerId: "R", effectId: "e2", afterId: null },
    ]).scene;
    expect(layers(a)[1]!.effects.map((e) => e.effectId)).toEqual(["e2", "e1"]);
    const b = applyOps(a, [
      { t: "effect.set", comp: "main", layerId: "R", effectId: "e1", to: { ...e1, dx: 9 } },
      { t: "effect.remove", comp: "main", layerId: "R", effectId: "e2" },
    ]).scene;
    expect(layers(b)[1]!.effects).toHaveLength(1);
  });

  it("property: 400 random operations keep the Scene valid; failed ones change nothing", () => {
    const rand = rng(20261024);
    let scene = makeScene([textLayer("T", "Hello"), keyedLayer("K")], 0);
    let ok = 0;
    let refused = 0;
    const ids = (): string[] => layers(scene).map((l) => l.layerId);
    for (let i = 0; i < 400; i += 1) {
      const layerId = ids()[Math.floor(rand() * ids().length)] ?? "T";
      const pick = Math.floor(rand() * 9);
      const ops: Op[] = [];
      if (pick === 0) {
        ops.push({
          t: "layer.add",
          comp: "main",
          layer: seedWithoutId(rectLayer("tmp", rand() * 100, rand() * 100)),
          afterId: rand() < 0.5 ? null : layerId,
        });
      } else if (pick === 1) {
        ops.push({ t: "layer.remove", comp: "main", layerId });
      } else if (pick === 2) {
        ops.push({
          t: "layer.move",
          comp: "main",
          layerId,
          afterId: rand() < 0.3 ? null : (ids()[Math.floor(rand() * ids().length)] ?? null),
        });
      } else if (pick === 3) {
        ops.push({
          t: "track.setStatic",
          comp: "main",
          layerId,
          prop: "position",
          value: [Math.round(rand() * 500), Math.round(rand() * 500)],
        });
      } else if (pick === 4) {
        ops.push({
          t: "key.moveFrames",
          comp: "main",
          layerId,
          prop: "position",
          keyIds: ["k1", "k2"].filter(() => rand() < 0.6),
          delta: Math.round((rand() - 0.5) * 100),
        });
      } else if (pick === 5) {
        ops.push({
          t: "field.set",
          comp: "main",
          layerId,
          path: "inFrame",
          to: Math.round(rand() * 400),
        });
      } else if (pick === 6) {
        ops.push({
          t: "layer.reparent",
          comp: "main",
          layerId,
          parent: rand() < 0.3 ? null : (ids()[Math.floor(rand() * ids().length)] ?? null),
        });
      } else if (pick === 7) {
        ops.push({
          t: "key.add",
          comp: "main",
          layerId,
          prop: "position",
          key: { keyId: `n${i}`, frame: Math.round(rand() * 120), value: [1, 2], interp: "hold" },
        });
      } else {
        ops.push({ t: "field.set", comp: "main", layerId, path: "source.text", to: `t${i}` });
      }
      const before = bytes(scene);
      try {
        scene = applyOps(scene, ops).scene;
        ok += 1;
        expect(() => validateMotionSceneValue(scene)).not.toThrow();
      } catch (e) {
        expect(e).toBeInstanceOf(StudioError);
        expect(bytes(scene)).toBe(before);
        refused += 1;
      }
    }
    expect(ok).toBeGreaterThan(100);
    expect(refused).toBeGreaterThan(0);
  });
});
