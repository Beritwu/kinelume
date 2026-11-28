/* eslint-disable @typescript-eslint/no-explicit-any */
// ACR-SCENE-STUDIO-001: ST-04 diffScene.
//
// `diffScene(base, next)` turns "an AI wrote a whole new document" into field-level
// records keyed by stable id. The records are exactly the ST-03 records, so human
// edits, AI replacements and undo all share one journal shape. Layer and key order
// use an LCS over ids: a reorder emits `layer.move`, never delete-and-add (which would
// destroy layer identity, which rfc6902/microdiff-style index diffs do).
import type { MotionScene } from "../fp52.js";
import { applyOps } from "../ops/apply.js";
import type { Rec, TransformProp } from "../ops/types.js";
import { clone, deepEqual, getOwn, hasOwn, isRecord } from "../json.js";

type Dyn = any;

export interface PresenceTransition {
  readonly comp: string;
  readonly layerId: string;
  readonly change: "appeared" | "disappeared";
}

export interface DiffResult {
  readonly recs: Rec[];
  /** Ids that vanished or (re)appeared: input to the layerEpoch bookkeeping (ST-06). */
  readonly presenceTransitions: PresenceTransition[];
}

export interface Attributed {
  readonly actor: "human" | "ai" | "system";
  readonly groupId: string;
  readonly recs: readonly Rec[];
}

/** Actor attribution hook: stamps a record list with who made it. */
export function attribute(
  recs: readonly Rec[],
  meta: { actor: Attributed["actor"]; groupId: string },
): Attributed {
  return { actor: meta.actor, groupId: meta.groupId, recs };
}

/** Ids that belong to some longest common subsequence of `a` and `b`. */
export function lcsIds(a: readonly string[], b: readonly string[]): Set<string> {
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i]![j] =
        a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const keep = new Set<string>();
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      keep.add(a[i]!);
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return keep;
}

const PROPS: readonly TransformProp[] = ["position", "scale", "rotation", "anchor", "opacity"];
const KEY_FIELDS = ["frame", "value", "interp", "bezier", "spring"] as const;

function idMap(list: Dyn[], key: string): Map<string, Dyn> {
  const map = new Map<string, Dyn>();
  for (const item of list) {
    map.set(item[key], item);
  }
  return map;
}

function trackKeyRecs(
  comp: string,
  layerId: string,
  prop: TransformProp,
  bt: Dyn,
  nt: Dyn,
): Rec[] | null {
  const bk: Dyn[] = bt.keys;
  const nk: Dyn[] = nt.keys;
  const bm = idMap(bk, "keyId");
  const nm = idMap(nk, "keyId");
  const recs: Rec[] = [];
  for (const k of bk) {
    if (!nm.has(k.keyId)) {
      recs.push({ r: "key.remove", comp, layerId, prop, key: clone(k) });
    }
  }
  for (const k of nk) {
    const old = bm.get(k.keyId);
    if (old === undefined) {
      continue;
    }
    for (const field of KEY_FIELDS) {
      const from = getOwn(old, field) ?? null;
      const to = getOwn(k, field) ?? null;
      if (!deepEqual(from, to, 0)) {
        recs.push({
          r: "key.set",
          comp,
          layerId,
          prop,
          keyId: k.keyId,
          field,
          from: clone(from),
          to: clone(to),
        });
      }
    }
  }
  for (const k of nk) {
    if (!bm.has(k.keyId)) {
      recs.push({ r: "key.add", comp, layerId, prop, key: clone(k) });
    }
  }
  // A frame swap collides transiently when applied one key at a time: detect it by
  // simulating frame occupancy and fall back to a whole-track record in that case.
  const frames = new Map<string, number>();
  for (const k of bk) {
    frames.set(k.keyId, k.frame);
  }
  for (const rec of recs) {
    if (rec.r === "key.remove") {
      frames.delete(rec.key.keyId);
    } else if (rec.r === "key.set" && rec.field === "frame") {
      const target = rec.to as number;
      for (const [id, f] of frames) {
        if (id !== rec.keyId && f === target) {
          return null;
        }
      }
      frames.set(rec.keyId, target);
    } else if (rec.r === "key.add") {
      for (const f of frames.values()) {
        if (f === rec.key.frame) {
          return null;
        }
      }
      frames.set(rec.key.keyId, rec.key.frame);
    }
  }
  return recs;
}

function layerFieldRecs(comp: string, bl: Dyn, nl: Dyn): Rec[] {
  const layerId: string = bl.layerId;
  const recs: Rec[] = [];
  for (const path of ["inFrame", "outFrame", "parent", "matte"] as const) {
    const from = getOwn(bl, path) ?? null;
    const to = getOwn(nl, path) ?? null;
    if (!deepEqual(from, to, 0)) {
      recs.push({ r: "field.set", comp, layerId, path, from: clone(from), to: clone(to) });
    }
  }
  const sourceKeys = new Set([...Object.keys(bl.source), ...Object.keys(nl.source)]);
  for (const k of sourceKeys) {
    const from = getOwn(bl.source, k) ?? null;
    const to = getOwn(nl.source, k) ?? null;
    if (!deepEqual(from, to, 0)) {
      recs.push({
        r: "field.set",
        comp,
        layerId,
        path: `source.${k}`,
        from: clone(from),
        to: clone(to),
      });
    }
  }
  for (const prop of PROPS) {
    const bt: Dyn = getOwn(bl.transform, prop) ?? null;
    const nt: Dyn = getOwn(nl.transform, prop) ?? null;
    if (deepEqual(bt, nt, 0)) {
      continue;
    }
    if (bt !== null && nt !== null && bt.kind === "keyframes" && nt.kind === "keyframes") {
      const keyRecs = trackKeyRecs(comp, layerId, prop, bt, nt);
      if (keyRecs !== null) {
        recs.push(...keyRecs);
        continue;
      }
    }
    recs.push({
      r: "field.set",
      comp,
      layerId,
      path: `transform.${prop}`,
      from: clone(bt),
      to: clone(nt),
    });
  }
  // Effects, keyed by effectId.
  const be: Dyn[] = bl.effects;
  const ne: Dyn[] = nl.effects;
  const nem = idMap(ne, "effectId");
  const bem = idMap(be, "effectId");
  const working = be.map((e) => e.effectId as string);
  for (const e of be) {
    if (!nem.has(e.effectId)) {
      const i = working.indexOf(e.effectId);
      recs.push({
        r: "effect.remove",
        comp,
        layerId,
        effect: clone(e),
        afterId: i <= 0 ? null : working[i - 1]!,
      });
      working.splice(i, 1);
    }
  }
  for (const e of be) {
    const nxt = nem.get(e.effectId);
    if (nxt !== undefined && !deepEqual(e, nxt, 0)) {
      recs.push({
        r: "effect.set",
        comp,
        layerId,
        effectId: e.effectId,
        from: clone(e),
        to: clone(nxt),
      });
    }
  }
  const stable = lcsIds(
    working,
    ne.map((e) => e.effectId as string).filter((id) => bem.has(id)),
  );
  ne.forEach((e, i) => {
    const prev = i === 0 ? null : (ne[i - 1].effectId as string);
    if (!bem.has(e.effectId)) {
      recs.push({ r: "effect.add", comp, layerId, effect: clone(e), afterId: prev });
      const at = prev === null ? 0 : working.indexOf(prev) + 1;
      working.splice(at, 0, e.effectId);
    } else if (!stable.has(e.effectId)) {
      const cur = working.indexOf(e.effectId);
      const fromAfter = cur <= 0 ? null : working[cur - 1]!;
      recs.push({
        r: "effect.move",
        comp,
        layerId,
        effectId: e.effectId,
        fromAfter,
        toAfter: prev,
      });
      working.splice(cur, 1);
      const at = prev === null ? 0 : working.indexOf(prev) + 1;
      working.splice(at, 0, e.effectId);
    }
  });
  return recs;
}

function allLayerIds(c: Dyn): string[] {
  return c.layers.map((l: Dyn) => l.layerId as string);
}

/** Diff two Scenes into id-keyed records. `diffScene(x, x)` is empty. */
export function diffScene(base: MotionScene, next: MotionScene): DiffResult {
  const b: Dyn = base;
  const n: Dyn = next;
  const recs: Rec[] = [];
  const transitions: PresenceTransition[] = [];
  if (b.fps !== n.fps) {
    recs.push({ r: "scene.set", path: "fps", from: b.fps, to: n.fps });
  }
  const bComps = Object.keys(b.compositions);
  const nComps = Object.keys(n.compositions);
  for (const comp of bComps) {
    if (!hasOwn(n.compositions, comp)) {
      const c = getOwn(b.compositions, comp) as Dyn;
      recs.push({ r: "comp.remove", comp, composition: clone(c) });
      for (const id of allLayerIds(c)) {
        transitions.push({ comp, layerId: id, change: "disappeared" });
      }
    }
  }
  for (const comp of nComps) {
    if (!hasOwn(b.compositions, comp)) {
      const c = getOwn(n.compositions, comp) as Dyn;
      recs.push({ r: "comp.add", comp, composition: clone(c) });
      for (const id of allLayerIds(c)) {
        transitions.push({ comp, layerId: id, change: "appeared" });
      }
    }
  }
  for (const comp of nComps) {
    if (!hasOwn(b.compositions, comp)) {
      continue;
    }
    const bc = getOwn(b.compositions, comp) as Dyn;
    const nc = getOwn(n.compositions, comp) as Dyn;
    for (const path of ["width", "height", "durationFrames"] as const) {
      if (bc[path] !== nc[path]) {
        recs.push({ r: "comp.set", comp, path, from: bc[path], to: nc[path] });
      }
    }
    const bl: Dyn[] = bc.layers;
    const nl: Dyn[] = nc.layers;
    const bm = idMap(bl, "layerId");
    const nm = idMap(nl, "layerId");
    const working = bl.map((l) => l.layerId as string);
    for (const l of bl) {
      if (!nm.has(l.layerId)) {
        const i = working.indexOf(l.layerId);
        recs.push({
          r: "layer.remove",
          comp,
          layerId: l.layerId,
          layer: clone(l),
          afterId: i <= 0 ? null : working[i - 1]!,
        });
        working.splice(i, 1);
        transitions.push({ comp, layerId: l.layerId, change: "disappeared" });
      }
    }
    const stable = lcsIds(
      working,
      nl.map((l) => l.layerId as string).filter((id) => bm.has(id)),
    );
    nl.forEach((l, i) => {
      const prev = i === 0 ? null : (nl[i - 1].layerId as string);
      if (!bm.has(l.layerId)) {
        recs.push({ r: "layer.add", comp, layerId: l.layerId, layer: clone(l), afterId: prev });
        const at = prev === null ? 0 : working.indexOf(prev) + 1;
        working.splice(at, 0, l.layerId);
        transitions.push({ comp, layerId: l.layerId, change: "appeared" });
      } else if (!stable.has(l.layerId)) {
        const cur = working.indexOf(l.layerId);
        const fromAfter = cur <= 0 ? null : working[cur - 1]!;
        recs.push({ r: "layer.move", comp, layerId: l.layerId, fromAfter, toAfter: prev });
        working.splice(cur, 1);
        const at = prev === null ? 0 : working.indexOf(prev) + 1;
        working.splice(at, 0, l.layerId);
      }
    });
    for (const l of bl) {
      const nxt = nm.get(l.layerId);
      if (nxt !== undefined) {
        recs.push(...layerFieldRecs(comp, l, nxt));
      }
    }
  }
  if (b.nextLayerSeq !== n.nextLayerSeq) {
    recs.push({ r: "seq.set", from: b.nextLayerSeq, to: n.nextLayerSeq });
  }
  return { recs, presenceTransitions: transitions };
}

/** Convenience for tests and callers: the round trip `applyOps(base, diff) == next`. */
export function roundTrips(base: MotionScene, next: MotionScene): boolean {
  const { recs } = diffScene(base, next);
  const out = applyOps(base, recs, { validate: false });
  return deepEqual(out.scene, next, 0) && isRecord(out.scene);
}
