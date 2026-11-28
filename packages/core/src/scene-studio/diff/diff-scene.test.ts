// ACR-SCENE-STUDIO-001: ST-04 diffScene tests.
import { describe, expect, it } from "vitest";
import type { MotionScene, SceneLayer } from "../fp52.js";
import { applyOps } from "../ops/apply.js";
import type { Op } from "../ops/types.js";
import { deepEqual } from "../json.js";
import { makeScene, rectLayer, rng, seedWithoutId, textLayer } from "../test-support/fixtures.js";
import { attribute, diffScene, roundTrips } from "./diff-scene.js";

const layers = (s: MotionScene): readonly SceneLayer[] => s.compositions.main!.layers;
const kinds = (a: MotionScene, b: MotionScene): string[] => diffScene(a, b).recs.map((r) => r.r);

function keyed(id: string, frames: readonly number[]): SceneLayer {
  return rectLayer(id, 0, 0, {
    transform: {
      position: {
        kind: "keyframes",
        keys: frames.map((f, i) => ({
          keyId: `k${i + 1}`,
          frame: f,
          value: [f, f],
          interp: "linear" as const,
        })),
      },
    },
  });
}

describe("ST-04 diffScene", () => {
  const base = makeScene(
    [textLayer("T", "Hello"), rectLayer("R", 100, 100), rectLayer("S", 5, 5)],
    3,
  );

  it("diff of identical scenes is empty and idempotent", () => {
    expect(diffScene(base, base).recs).toEqual([]);
    const next = applyOps(base, [
      { t: "field.set", comp: "main", layerId: "T", path: "source.text", to: "Hi" },
    ]).scene;
    const again = applyOps(base, diffScene(base, next).recs).scene;
    expect(diffScene(again, next).recs).toEqual([]);
  });

  it("only a reorder produces layer.move records, never delete-and-add", () => {
    const next = applyOps(base, [
      { t: "layer.move", comp: "main", layerId: "S", afterId: null },
    ]).scene;
    expect(kinds(base, next)).toEqual(["layer.move"]);
    expect(roundTrips(base, next)).toBe(true);
  });

  it("an insert in the middle is one layer.add with the right anchor; a delete of the first is one layer.remove", () => {
    const withMid = applyOps(base, [
      { t: "layer.add", comp: "main", layer: { ...rectLayer("M", 1, 1) } as never, afterId: "T" },
    ]).scene;
    const d = diffScene(base, withMid).recs;
    expect(d.filter((r) => r.r === "layer.add")).toHaveLength(1);
    expect(d.find((r) => r.r === "layer.add")).toMatchObject({ layerId: "M", afterId: "T" });
    expect(roundTrips(base, withMid)).toBe(true);
    const noFirst = applyOps(base, [{ t: "layer.remove", comp: "main", layerId: "T" }]).scene;
    expect(kinds(base, noFirst)).toEqual(["layer.remove"]);
    expect(roundTrips(base, noFirst)).toBe(true);
  });

  it("a single changed keyframe value is a single key.set", () => {
    const a = makeScene([keyed("K", [0, 30, 60])]);
    const b = applyOps(a, [
      {
        t: "key.set",
        comp: "main",
        layerId: "K",
        prop: "position",
        keyId: "k2",
        field: "value",
        to: [9, 9],
      },
    ]).scene;
    const d = diffScene(a, b).recs;
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({
      r: "key.set",
      keyId: "k2",
      field: "value",
      from: [30, 30],
      to: [9, 9],
    });
  });

  it("object key order does not create operations", () => {
    const reversed = JSON.parse(
      JSON.stringify(base, (_k, v: unknown) =>
        v !== null && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).reverse())
          : v,
      ),
    ) as MotionScene;
    expect(diffScene(base, reversed).recs).toEqual([]);
  });

  it("an AI that regenerated every keyId degrades to remove plus add", () => {
    const a = makeScene([keyed("K", [0, 30])]);
    const b = makeScene([
      rectLayer("K", 0, 0, {
        transform: {
          position: {
            kind: "keyframes",
            keys: [
              { keyId: "z1", frame: 0, value: [0, 0], interp: "linear" },
              { keyId: "z2", frame: 30, value: [30, 30], interp: "linear" },
            ],
          },
        },
      }),
    ]);
    const k = kinds(a, b);
    expect(k.filter((x) => x === "key.remove")).toHaveLength(2);
    expect(k.filter((x) => x === "key.add")).toHaveLength(2);
    expect(roundTrips(a, b)).toBe(true);
  });

  it("a frame swap (A to B's frame and B to A's) falls back to a whole-track record and still round-trips", () => {
    const a = makeScene([keyed("K", [10, 20])]);
    const b = makeScene([
      rectLayer("K", 0, 0, {
        transform: {
          position: {
            kind: "keyframes",
            keys: [
              { keyId: "k2", frame: 10, value: [20, 20], interp: "linear" },
              { keyId: "k1", frame: 20, value: [10, 10], interp: "linear" },
            ],
          },
        },
      }),
    ]);
    const d = diffScene(a, b).recs;
    expect(d.some((r) => r.r === "field.set" && r.path === "transform.position")).toBe(true);
    expect(roundTrips(a, b)).toBe(true);
  });

  it("reports id presence transitions (disappeared, appeared)", () => {
    const next = applyOps(base, [
      { t: "layer.remove", comp: "main", layerId: "R" },
      { t: "layer.add", comp: "main", layer: { ...rectLayer("N", 1, 1) } as never },
    ]).scene;
    const t = diffScene(base, next).presenceTransitions;
    expect(t).toContainEqual({ comp: "main", layerId: "R", change: "disappeared" });
    expect(t).toContainEqual({ comp: "main", layerId: "N", change: "appeared" });
  });

  it("stamps records with an actor and a group through the attribution hook", () => {
    const next = applyOps(base, [
      { t: "field.set", comp: "main", layerId: "T", path: "source.text", to: "Hi" },
    ]).scene;
    const a = attribute(diffScene(base, next).recs, { actor: "ai", groupId: "g1" });
    expect(a).toMatchObject({ actor: "ai", groupId: "g1" });
    expect(a.recs).toHaveLength(1);
  });

  it("property: applyOps(base, diffScene(base, next)) deep-equals next for 150 random pairs", () => {
    const rand = rng(77);
    for (let n = 0; n < 150; n += 1) {
      let a = makeScene(
        [textLayer("T", "Hello"), keyed("K", [0, 30, 60]), rectLayer("R", 1, 2)],
        0,
      );
      let b = a;
      const steps = 1 + Math.floor(rand() * 6);
      for (let i = 0; i < steps; i += 1) {
        const ids = layers(b).map((l) => l.layerId);
        const layerId = ids[Math.floor(rand() * ids.length)] ?? "T";
        const pick = Math.floor(rand() * 8);
        const ops: Op[] = [];
        if (pick === 0) {
          ops.push({
            t: "layer.add",
            comp: "main",
            layer: seedWithoutId(rectLayer("x", rand() * 50, 1)),
            afterId: rand() < 0.5 ? null : layerId,
          });
        } else if (pick === 1 && ids.length > 1) {
          ops.push({ t: "layer.remove", comp: "main", layerId });
        } else if (pick === 2) {
          ops.push({
            t: "layer.move",
            comp: "main",
            layerId,
            afterId: rand() < 0.4 ? null : (ids[Math.floor(rand() * ids.length)] ?? null),
          });
        } else if (pick === 3) {
          ops.push({
            t: "track.setStatic",
            comp: "main",
            layerId,
            prop: "opacity",
            value: Math.round(rand() * 100) / 100,
          });
        } else if (pick === 4) {
          ops.push({
            t: "field.set",
            comp: "main",
            layerId,
            path: "inFrame",
            to: Math.floor(rand() * 200),
          });
        } else if (pick === 5) {
          ops.push({
            t: "effect.add",
            comp: "main",
            layerId,
            effect: {
              effectId: `e${n}_${i}`,
              kind: "drop-shadow",
              dx: 1,
              dy: 1,
              blur: 1,
              color: "#000000",
            },
          });
        } else if (pick === 6) {
          ops.push({
            t: "key.set",
            comp: "main",
            layerId: "K",
            prop: "position",
            keyId: "k2",
            field: "value",
            to: [rand() * 10, 1],
          });
        } else {
          ops.push({
            t: "field.set",
            comp: "main",
            layerId,
            path: "source.fill",
            to: rand() < 0.5 ? "#00ff00" : null,
          });
        }
        try {
          b = applyOps(b, ops).scene;
        } catch {
          // refused: keep b unchanged
        }
      }
      const out = applyOps(a, diffScene(a, b).recs).scene;
      expect(deepEqual(out, b, 0)).toBe(true);
      a = b;
    }
  });

  it("scales: 200 validated layers and 1,000 unvalidated layers, timings recorded", () => {
    const mk = (n: number, tweak: boolean): MotionScene =>
      makeScene(
        Array.from({ length: n }, (_v, i) =>
          rectLayer(`L${i}`, i, tweak && i % 2 === 0 ? i + 1 : i),
        ),
        n,
      );
    const a200 = mk(200, false);
    const b200 = mk(200, true);
    const t0 = performance.now();
    const d200 = diffScene(a200, b200);
    const validated = applyOps(a200, d200.recs);
    const ms200 = performance.now() - t0;
    expect(deepEqual(validated.scene, b200, 0)).toBe(true);
    const a1k = mk(1000, false);
    const b1k = mk(1000, true);
    const t1 = performance.now();
    const d1k = diffScene(a1k, b1k);
    const out = applyOps(a1k, d1k.recs, { validate: false });
    const ms1k = performance.now() - t1;
    expect(deepEqual(out.scene, b1k, 0)).toBe(true);
    console.info(
      `[studio-exp-timing] diff+apply 200 layers (validated) ${ms200.toFixed(1)} ms; 1000 layers (unvalidated) ${ms1k.toFixed(1)} ms; recs ${d200.recs.length}/${d1k.recs.length}`,
    );
    expect(ms1k).toBeLessThan(15000);
  });
});
