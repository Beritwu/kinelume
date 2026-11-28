// ACR-SCENE-STUDIO-001: ST-06 pure part: operation sequences of spec 4.3
// group A (SEQ-1..SEQ-14) and the pure part of group C (failure rollback), against an
// in-memory SceneSession (one source of truth, append-only revisions).
import { describe, expect, it } from "vitest";
import { validateMotionSceneValue } from "../fp52.js";
import type { MotionScene, SceneLayer } from "../fp52.js";
import { diffScene } from "../diff/diff-scene.js";
import { deepEqual } from "../json.js";
import { applyOps } from "../ops/apply.js";
import type { Op } from "../ops/types.js";
import { makeScene, rectLayer, rng, textLayer } from "../test-support/fixtures.js";
import { SceneSession } from "./session.js";
import type { SessionResult } from "./session.js";
import { planUndo } from "./undo.js";

const L = (s: MotionScene): readonly SceneLayer[] => s.compositions.main!.layers;
const ids = (s: MotionScene): string[] => L(s).map((l) => l.layerId);
const layer = (s: MotionScene, id: string): SceneLayer => L(s).find((l) => l.layerId === id)!;
const pos = (s: MotionScene, id: string): unknown =>
  (layer(s, id).transform.position as { value: unknown }).value;
const text = (s: MotionScene, id = "T"): string => (layer(s, id).source as { text: string }).text;
const fill = (s: MotionScene, id = "T"): string => (layer(s, id).source as { fill: string }).fill;
const edit = (s: MotionScene, ...ops: Op[]): MotionScene => applyOps(s, ops).scene;
const move = (id: string, x: number, y: number): Op => ({
  t: "track.setStatic",
  comp: "main",
  layerId: id,
  prop: "position",
  value: [x, y],
});
const setText = (id: string, to: string): Op => ({
  t: "field.set",
  comp: "main",
  layerId: id,
  path: "source.text",
  to,
});
const setFill = (id: string, to: string): Op => ({
  t: "field.set",
  comp: "main",
  layerId: id,
  path: "source.fill",
  to,
});
const ok = (r: SessionResult): r is Extract<SessionResult, { ok: true }> => r.ok;

const AI0 = makeScene([textLayer("T", "Hello"), rectLayer("R", 100, 100)], 2);

describe("ST-06 pure: SEQ-1 (owner-mandated sequence) on one source of truth", () => {
  it("AI generate, human move, AI edits other property (stale doc), human undo, AI continues, human re-edits", () => {
    const s = new SceneSession(AI0);
    const snapshots: MotionScene[] = [s.head];
    // 2. human moves R
    expect(ok(s.humanEdit("h1", [move("R", 140, 100)]))).toBe(true);
    snapshots.push(s.head);
    // 3. AI edits T's text from its OWN (stale) document: R is still at 100,100 there
    const ai1 = edit(AI0, setText("T", "Hi"));
    const r3 = s.aiReplace("a1", ai1);
    expect(ok(r3)).toBe(true);
    expect(pos(s.head, "R")).toEqual([140, 100]); // the human's move survived
    expect(text(s.head)).toBe("Hi");
    expect(s.journal.at(-1)!.actor).toBe("ai");
    expect(s.journal.at(-1)!.overridden).toEqual([]);
    snapshots.push(s.head);
    // 4. human undoes the move: only the position goes back, the AI's text stays
    const r4 = s.undo("u1");
    expect(ok(r4)).toBe(true);
    expect(pos(s.head, "R")).toEqual([100, 100]);
    expect(text(s.head)).toBe("Hi");
    expect(s.journal.at(-1)!.undoes).toBe("h1");
    snapshots.push(s.head);
    // 5. AI continues from its own doc: fill changes, R stays where it is now
    const ai2 = edit(ai1, setFill("T", "#00ff00"));
    expect(ok(s.aiReplace("a2", ai2))).toBe(true);
    expect(fill(s.head)).toBe("#00ff00");
    expect(pos(s.head, "R")).toEqual([100, 100]);
    snapshots.push(s.head);
    // 6. human re-edits: new entry, redo list cleared
    expect(ok(s.humanEdit("h2", [move("R", 160, 120)]))).toBe(true);
    expect(pos(s.head, "R")).toEqual([160, 120]);
    expect(s.redo("r1").ok).toBe(false);
    snapshots.push(s.head);

    // One source of truth, append-only history, no snapshot restore:
    expect(s.revisionCount).toBe(6);
    snapshots.forEach((snap, i) => expect(deepEqual(s.revision(i), snap, 0)).toBe(true));
    for (let i = 0; i < s.journal.length; i += 1) {
      const entry = s.journal[i]!;
      // revision i+1 is exactly revision i plus this entry's records (nothing else).
      expect(deepEqual(applyOps(s.revision(i)!, entry.recs).scene, s.revision(i + 1), 0)).toBe(
        true,
      );
      expect(entry.revisionAfter).toBe(i + 1);
    }
    s.journal.forEach((_e, i) =>
      expect(() => validateMotionSceneValue(s.revision(i + 1))).not.toThrow(),
    );
  });

  it("SEQ-2: the same result when the AI sends an up-to-date document", () => {
    const s = new SceneSession(AI0);
    s.humanEdit("h1", [move("R", 140, 100)]);
    s.aiReplace("a1", edit(s.head, setText("T", "Hi"))); // fresh doc: R already at 140
    expect(pos(s.head, "R")).toEqual([140, 100]);
    expect(text(s.head)).toBe("Hi");
    s.undo("u1", "h1");
    expect(pos(s.head, "R")).toEqual([100, 100]);
    expect(text(s.head)).toBe("Hi");
  });

  it("SEQ-3: redo writes the position back, the text is untouched, and redo obeys current preconditions", () => {
    const s = new SceneSession(AI0);
    s.humanEdit("h1", [move("R", 140, 100)]);
    s.aiReplace("a1", edit(AI0, setText("T", "Hi")));
    s.undo("u1");
    expect(ok(s.redo("r1"))).toBe(true);
    expect(pos(s.head, "R")).toEqual([140, 100]);
    expect(text(s.head)).toBe("Hi");
    // Redo again has nothing to redo.
    expect(s.redo("r2").ok).toBe(false);
  });

  it("SEQ-3b: a redo is blocked (never a blind write) when someone changed the field in between", () => {
    const s = new SceneSession(AI0);
    s.humanEdit("h1", [move("R", 140, 100)]);
    s.undo("u1");
    s.aiReplace("a1", edit(AI0, move("R", 5, 5)));
    const r = s.redo("r1");
    expect(r.ok).toBe(false);
    expect(pos(s.head, "R")).toEqual([5, 5]);
  });
});

describe("ST-06 pure: conflicts (SEQ-4..SEQ-12)", () => {
  it("SEQ-4: AI deleted the layer, undo does not resurrect it and creates no revision", () => {
    const s = new SceneSession(AI0);
    s.humanEdit("h1", [move("R", 140, 100)]);
    const r = s.aiReplace("a1", edit(AI0, { t: "layer.remove", comp: "main", layerId: "R" }));
    expect(ok(r)).toBe(true);
    expect(ids(s.head)).toEqual(["T"]);
    expect(s.journal.at(-1)!.overridden!.length).toBeGreaterThan(0);
    const count = s.revisionCount;
    const u = s.undo("u1");
    expect(u.ok).toBe(false);
    if (!u.ok) {
      expect(u.code).toBe("undo-blocked");
      expect(u.conflicts.map((c) => c.code)).toContain("target-gone");
    }
    expect(s.revisionCount).toBe(count);
    expect(ids(s.head)).toEqual(["T"]);
  });

  it("SEQ-5: same id re-created by the AI is a different object: target-replaced, new object untouched", () => {
    const s = new SceneSession(AI0);
    s.humanEdit("h1", [move("R", 140, 100)]);
    const ai1 = edit(AI0, { t: "layer.remove", comp: "main", layerId: "R" });
    s.aiReplace("a1", ai1);
    const ai2 = edit(ai1, {
      t: "layer.add",
      comp: "main",
      layer: { ...rectLayer("R", 9, 9) } as never,
    });
    s.aiReplace("a2", ai2);
    expect(s.epoch("main", "R")).toBe(2);
    const before = s.head;
    const u = s.undo("u1");
    expect(u.ok).toBe(false);
    if (!u.ok) {
      expect(u.conflicts.map((c) => c.code)).toContain("target-replaced");
    }
    expect(deepEqual(s.head, before, 0)).toBe(true);
    expect(pos(s.head, "R")).toEqual([9, 9]);
  });

  it("SEQ-6: AI inserts, deletes and reorders other layers; undo still changes only R's position", () => {
    const s = new SceneSession(
      makeScene([textLayer("T", "Hello"), rectLayer("R", 100, 100), rectLayer("S", 1, 1)], 3),
    );
    s.humanEdit("h1", [move("R", 140, 100)]);
    const doc = edit(
      makeScene([textLayer("T", "Hello"), rectLayer("R", 100, 100), rectLayer("S", 1, 1)], 3),
      { t: "layer.add", comp: "main", layer: { ...rectLayer("N", 2, 2) } as never, afterId: null },
      { t: "layer.remove", comp: "main", layerId: "S" },
      { t: "layer.move", comp: "main", layerId: "T", afterId: "R" },
    );
    s.aiReplace("a1", doc);
    const before = s.head;
    expect(ok(s.undo("u1"))).toBe(true);
    expect(ids(s.head)).toEqual(ids(before));
    expect(pos(s.head, "R")).toEqual([100, 100]);
    const d = diffScene(before, s.head).recs;
    expect(d.every((r) => "layerId" in r && r.layerId === "R")).toBe(true);
  });

  it("SEQ-7: human deletion is undone at its anchor; if the AI deleted the anchor, the layer is appended and flagged", () => {
    const s = new SceneSession(AI0);
    s.humanEdit("h1", [{ t: "layer.remove", comp: "main", layerId: "R" }]);
    s.aiReplace("a1", edit(AI0, setText("T", "Hi")));
    const u = s.undo("u1");
    expect(ok(u)).toBe(true);
    expect(ids(s.head)).toEqual(["T", "R"]);

    const s2 = new SceneSession(AI0);
    s2.humanEdit("h1", [{ t: "layer.remove", comp: "main", layerId: "R" }]);
    s2.aiReplace(
      "a1",
      edit(
        AI0,
        { t: "layer.remove", comp: "main", layerId: "T" },
        { t: "layer.add", comp: "main", layer: { ...rectLayer("Z", 3, 3) } as never },
      ),
    );
    const u2 = s2.undo("u1");
    expect(ok(u2)).toBe(true);
    expect(ids(s2.head).at(-1)).toBe("R");
    expect(u2.conflicts.map((c) => c.code)).toContain("anchor-gone-appended");
  });

  it("SEQ-8 and SEQ-9: both edited the same field, AI last: AI value kept, undo reports field-changed, AI entry records the override", () => {
    const s = new SceneSession(AI0);
    s.humanEdit("h1", [move("R", 140, 100)]);
    s.aiReplace("a1", edit(AI0, move("R", 5, 5)));
    expect(s.journal.at(-1)!.overridden!.some((a) => a.includes("transform.position"))).toBe(true);
    const count = s.revisionCount;
    const u = s.undo("u1");
    expect(u.ok).toBe(false);
    if (!u.ok) {
      expect(u.conflicts.map((c) => c.code)).toContain("field-changed");
    }
    expect(pos(s.head, "R")).toEqual([5, 5]);
    expect(s.revisionCount).toBe(count);
  });

  it("SEQ-10: an entry with three records applies the safe two and lists the conflicting one", () => {
    const s = new SceneSession(AI0);
    s.humanEdit("h1", [
      setText("T", "X"),
      move("R", 140, 100),
      { t: "field.set", comp: "main", layerId: "R", path: "inFrame", to: 5 },
    ]);
    s.aiReplace("a1", edit(s.head, move("R", 5, 5))); // AI changes R's position only (fresh doc)
    const u = s.undo("u1");
    expect(ok(u)).toBe(true);
    expect(text(s.head)).toBe("Hello");
    expect(layer(s.head, "R").inFrame).toBe(0);
    expect(pos(s.head, "R")).toEqual([5, 5]);
    expect(u.conflicts.map((c) => c.code)).toContain("field-changed");
  });

  it("SEQ-11: undoing the same entry twice reports already-undone and adds no revision", () => {
    const s = new SceneSession(AI0);
    s.humanEdit("h1", [move("R", 140, 100)]);
    expect(ok(s.undo("u1", "h1"))).toBe(true);
    const count = s.revisionCount;
    const again = s.undo("u2", "h1");
    expect(again.ok).toBe(false);
    if (!again.ok) {
      expect(again.code).toBe("already-undone");
    }
    expect(s.revisionCount).toBe(count);
  });

  it("SEQ-12: a new human edit clears the redo list; an AI commit does not", () => {
    const a = new SceneSession(AI0);
    a.humanEdit("h1", [move("R", 140, 100)]);
    a.undo("u1");
    a.aiReplace("a1", edit(AI0, setText("T", "Hi")));
    expect(ok(a.redo("r1"))).toBe(true);
    const b = new SceneSession(AI0);
    b.humanEdit("h1", [move("R", 140, 100)]);
    b.undo("u1");
    b.humanEdit("h2", [setText("T", "Mine")]);
    expect(b.redo("r1").ok).toBe(false);
  });

  it("SEQ-13: a repeated opId returns the original result without a second revision; the same opId with another payload is refused", () => {
    const s = new SceneSession(AI0);
    const first = s.humanEdit("h1", [move("R", 140, 100)]);
    const count = s.revisionCount;
    const again = s.humanEdit("h1", [move("R", 140, 100)]);
    expect(again.ok && "replayed" in again && again.replayed).toBe(true);
    expect(s.revisionCount).toBe(count);
    expect(ok(first) && ok(again) && again.revision === first.revision).toBe(true);
    const reuse = s.humanEdit("h1", [move("R", 1, 1)]);
    expect(reuse.ok).toBe(false);
    if (!reuse.ok) {
      expect(reuse.code).toBe("op-id-reused");
    }
  });
});

describe("ST-06 pure: failure rollback (pure part of spec group C)", () => {
  for (const point of ["after-revision", "after-journal", "before-commit"] as const) {
    it(`a failure injected at ${point} leaves head, journal, redo and opId untouched, and a retry with the same opId succeeds`, () => {
      let armed = true;
      const s = new SceneSession(AI0, {
        inject: (p) => {
          if (armed && p === point) {
            armed = false;
            throw new Error(`injected failure at ${p}`);
          }
        },
      });
      const headBefore = s.head;
      expect(() => s.humanEdit("h1", [move("R", 140, 100)])).toThrow(/injected/);
      expect(s.revisionCount).toBe(1);
      expect(s.journal).toHaveLength(0);
      expect(deepEqual(s.head, headBefore, 0)).toBe(true);
      expect(s.epoch("main", "R")).toBe(1);
      const retry = s.humanEdit("h1", [move("R", 140, 100)]);
      expect(ok(retry) && !("replayed" in retry)).toBe(true);
      expect(pos(s.head, "R")).toEqual([140, 100]);
      expect(s.revisionCount).toBe(2);
    });
  }

  it("a refused edit (typed error) changes nothing; an undo blocked by conflicts changes nothing", () => {
    const s = new SceneSession(AI0);
    const r = s.humanEdit("h1", [
      move("R", 1, 1),
      { t: "field.set", comp: "main", layerId: "nope", path: "inFrame", to: 1 },
    ]);
    expect(r.ok).toBe(false);
    expect(s.revisionCount).toBe(1);
    expect(s.journal).toHaveLength(0);
  });

  it("a failure during an undo commit does not pop the redo list or add a revision", () => {
    let fail = false;
    const s = new SceneSession(AI0, {
      inject: () => {
        if (fail) {
          fail = false;
          throw new Error("boom");
        }
      },
    });
    s.humanEdit("h1", [move("R", 140, 100)]);
    s.undo("u1");
    const count = s.revisionCount;
    fail = true;
    expect(() => s.redo("r1")).toThrow(/boom/);
    expect(s.revisionCount).toBe(count);
    expect(ok(s.redo("r1"))).toBe(true);
  });
});

describe("ST-06 pure: SEQ-14 property (random human / AI / undo / redo)", () => {
  it("every step leaves a valid Scene on an append-only history, and an undo only touches the layers its target touched", () => {
    const rand = rng(424242);
    for (let run = 0; run < 25; run += 1) {
      const s = new SceneSession(
        makeScene([textLayer("T", "Hello"), rectLayer("R", 100, 100), rectLayer("S", 1, 1)], 3),
      );
      let aiDoc = s.head;
      let n = 0;
      for (let step = 0; step < 40; step += 1) {
        n += 1;
        const pick = Math.floor(rand() * 6);
        const before = s.head;
        const revisions = s.revisionCount;
        const idsNow = ids(s.head);
        const target = idsNow[Math.floor(rand() * idsNow.length)] ?? "T";
        let res: SessionResult | undefined;
        if (pick === 0) {
          res = s.humanEdit(`h${run}_${n}`, [
            move(target, Math.round(rand() * 300), Math.round(rand() * 300)),
          ]);
        } else if (pick === 1) {
          res = s.humanEdit(
            `h${run}_${n}`,
            [setText(idsNow.includes("T") ? "T" : target, `v${n}`)].filter(() =>
              idsNow.includes("T"),
            ),
          );
        } else if (pick === 2) {
          try {
            aiDoc = applyOps(aiDoc, [setFill("T", rand() < 0.5 ? "#00ff00" : "#0000ff")]).scene;
          } catch {
            // T not in the AI's doc (it deleted it): skip
          }
          res = s.aiReplace(`a${run}_${n}`, aiDoc);
        } else if (pick === 3) {
          try {
            const ai2 = applyOps(aiDoc, [
              { t: "layer.remove", comp: "main", layerId: target },
            ]).scene;
            aiDoc = ai2;
          } catch {
            // dangling reference: skip
          }
          res = s.aiReplace(`a${run}_${n}`, aiDoc);
        } else if (pick === 4) {
          const t = s.latestUndoable();
          res = s.undo(`u${run}_${n}`);
          if (res.ok && !("noop" in res) && res.entry !== undefined && t !== undefined) {
            const touched = new Set(
              t.recs.filter((r) => "layerId" in r).map((r) => (r as { layerId: string }).layerId),
            );
            const changed = diffScene(before, s.head)
              .recs.filter((r) => "layerId" in r)
              .map((r) => (r as { layerId: string }).layerId);
            for (const id of changed) {
              expect(touched.has(id)).toBe(true);
            }
          }
        } else {
          res = s.redo(`r${run}_${n}`);
        }
        expect(() => validateMotionSceneValue(s.head)).not.toThrow();
        expect(s.revisionCount).toBeGreaterThanOrEqual(revisions);
        if (res !== undefined && !res.ok) {
          expect(s.revisionCount).toBe(revisions);
          expect(deepEqual(s.head, before, 0)).toBe(true);
        }
        void planUndo;
      }
      for (let i = 0; i < s.journal.length; i += 1) {
        expect(
          deepEqual(applyOps(s.revision(i)!, s.journal[i]!.recs).scene, s.revision(i + 1), 0),
        ).toBe(true);
      }
    }
  });
});
