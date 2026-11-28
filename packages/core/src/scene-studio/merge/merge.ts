/* eslint-disable @typescript-eslint/no-explicit-any */
// ACR-SCENE-STUDIO-001: ST-05 field-level three-way merge.
//
// `threeWayMerge(base, theirs, mine)`:
//   base   = the Scene the author (AI) last wrote,
//   theirs = the current head (carries the human's edits),
//   mine   = the author's new whole document.
// Fields the author did not touch keep the head's value (so a human's drag survives a
// stale whole-document replacement); fields only the author changed take the author's
// value; a field both changed differently is a policy decision (`prefer`).
import { MotionSceneError, validateMotionSceneValue } from "../fp52.js";
import type { MotionScene } from "../fp52.js";
import type { Conflict } from "../errors.js";
import { clone, deepEqual, getOwn, isRecord, setOwn } from "../json.js";
import { diff3Merge } from "./diff3.js";

type Dyn = any;

export type MergePrefer = "mine" | "theirs" | "report";

export interface MergeOptions {
  /** Same field changed by both sides. `mine` (default): author wins and is recorded in `overridden`. */
  readonly prefer?: MergePrefer;
  /** Validate the merged Scene with FP52 and fall back to `theirs` when invalid (default true). */
  readonly validate?: boolean;
}

export interface MergeResult {
  readonly merged: MotionScene;
  readonly conflicts: Conflict[];
  /** Addresses where the author's value replaced a value the head had also changed. */
  readonly overridden: string[];
}

interface Ctx {
  readonly prefer: MergePrefer;
  readonly conflicts: Conflict[];
  readonly overridden: string[];
}

function conflict(
  ctx: Ctx,
  code: Conflict["code"],
  address: string,
  message: string,
  detail?: unknown,
): void {
  ctx.conflicts.push(
    detail === undefined ? { code, address, message } : { code, address, message, detail },
  );
}

function leafConflict(b: unknown, t: unknown, m: unknown, path: string, ctx: Ctx): unknown {
  if (ctx.prefer === "mine") {
    ctx.overridden.push(path);
    return m;
  }
  conflict(ctx, "field-changed", path, "both sides changed this field differently", {
    base: b,
    theirs: t,
    mine: m,
  });
  return t;
}

function mergeValue(b: unknown, t: unknown, m: unknown, path: string, ctx: Ctx): unknown {
  if (deepEqual(t, m)) {
    return t;
  }
  if (deepEqual(b, t)) {
    return m;
  }
  if (deepEqual(b, m)) {
    return t;
  }
  if (isRecord(t) && isRecord(m)) {
    const baseRec = isRecord(b) ? b : {};
    const out: Record<string, unknown> = {};
    const keys = new Set([...Object.keys(t), ...Object.keys(m), ...Object.keys(baseRec)]);
    for (const k of keys) {
      const v = mergeValue(getOwn(baseRec, k), getOwn(t, k), getOwn(m, k), `${path}.${k}`, ctx);
      if (v !== undefined) {
        setOwn(out, k, v);
      }
    }
    return out;
  }
  return leafConflict(b, t, m, path, ctx);
}

function idsOf(list: readonly Dyn[] | undefined, key: string): string[] {
  return (list ?? []).map((x) => x[key] as string);
}

function byId(list: readonly Dyn[] | undefined, key: string): Map<string, Dyn> {
  const map = new Map<string, Dyn>();
  for (const x of list ?? []) {
    map.set(x[key], x);
  }
  return map;
}

/**
 * Merge keyed lists with the presence rules (both deleted: gone; one deleted and the
 * other edited: a `presence` conflict and the edit is kept, never a silent loss), an
 * item merge for ids present on both sides, and diff3 for the order.
 */
function mergeKeyed(
  bl: readonly Dyn[] | undefined,
  tl: readonly Dyn[] | undefined,
  ml: readonly Dyn[] | undefined,
  idKey: string,
  mergeItem: (b: Dyn, t: Dyn, m: Dyn, path: string) => Dyn,
  path: string,
  ctx: Ctx,
  ordered: boolean,
): Dyn[] {
  const bm = byId(bl, idKey);
  const tm = byId(tl, idKey);
  const mm = byId(ml, idKey);
  const survivors = new Map<string, Dyn>();
  const all = new Set<string>([...bm.keys(), ...tm.keys(), ...mm.keys()]);
  for (const id of all) {
    const B = bm.get(id);
    const T = tm.get(id);
    const M = mm.get(id);
    const where = `${path}/${id}`;
    if (T !== undefined && M !== undefined) {
      survivors.set(id, mergeItem(B, T, M, where));
    } else if (T !== undefined) {
      // mine deleted it (or never had it).
      if (B === undefined || deepEqual(B, T)) {
        if (B === undefined) {
          survivors.set(id, T);
        }
      } else if (ctx.prefer === "mine") {
        // The author deleted something the head edited: the author's explicit decision
        // wins and is recorded, exactly like an overridden field.
        ctx.overridden.push(`${where} (deleted)`);
      } else {
        conflict(
          ctx,
          "presence",
          where,
          "the author deleted an item the head edited; the edit is kept",
        );
        survivors.set(id, T);
      }
    } else if (M !== undefined) {
      // theirs deleted it (or never had it).
      if (B === undefined) {
        survivors.set(id, M);
      } else if (!deepEqual(B, M)) {
        conflict(
          ctx,
          "presence",
          where,
          "the head deleted an item the author edited; the edit is kept",
        );
        survivors.set(id, M);
      }
    }
  }
  const tIds = idsOf(tl, idKey).filter((id) => survivors.has(id));
  const mIds = idsOf(ml, idKey).filter((id) => survivors.has(id));
  let order: string[];
  if (ordered) {
    const bIds = idsOf(bl, idKey).filter((id) => survivors.has(id));
    const res = diff3Merge(bIds, tIds, mIds);
    if (res.hardConflicts > 0) {
      conflict(
        ctx,
        "order-changed",
        path,
        "both sides reordered the same region differently; the head order is kept",
        { soft: false },
      );
    }
    if (res.softConflicts > 0) {
      conflict(
        ctx,
        "order-changed",
        path,
        "adjacent reorderings from both sides were both applied",
        { soft: true },
      );
    }
    // Post-pass: dedupe (a moved id can appear twice), drop non-survivors, add missing.
    const seen = new Set<string>();
    order = [];
    let duplicated = false;
    for (const id of res.merged) {
      if (!survivors.has(id)) {
        continue;
      }
      if (seen.has(id)) {
        duplicated = true;
        continue;
      }
      seen.add(id);
      order.push(id);
    }
    if (duplicated) {
      conflict(
        ctx,
        "order-changed",
        path,
        "an id moved by both sides appears once, at its first position",
        { soft: false },
      );
    }
    for (const source of [tIds, mIds]) {
      source.forEach((id, i) => {
        if (seen.has(id)) {
          return;
        }
        seen.add(id);
        let at = 0;
        for (let k = i - 1; k >= 0; k -= 1) {
          const anchor = order.indexOf(source[k]!);
          if (anchor >= 0) {
            at = anchor + 1;
            break;
          }
        }
        order.splice(at, 0, id);
      });
    }
  } else {
    order = [...tIds, ...mIds.filter((id) => !tIds.includes(id))];
  }
  return order.map((id) => survivors.get(id));
}

function mergeTrack(b: Dyn, t: Dyn, m: Dyn, path: string, ctx: Ctx): Dyn {
  if (deepEqual(t, m)) {
    return t;
  }
  if (deepEqual(b, t)) {
    return m;
  }
  if (deepEqual(b, m)) {
    return t;
  }
  if (t?.kind === "keyframes" && m?.kind === "keyframes") {
    const bk = b?.kind === "keyframes" ? b.keys : undefined;
    const keys = mergeKeyed(
      bk,
      t.keys,
      m.keys,
      "keyId",
      (kb, kt, km, p) => mergeValue(kb, kt, km, p, ctx),
      path,
      ctx,
      false,
    );
    keys.sort((x, y) => x.frame - y.frame);
    for (let i = 1; i < keys.length; i += 1) {
      if (keys[i].frame === keys[i - 1].frame) {
        conflict(
          ctx,
          "invariant",
          path,
          `two keys landed on frame ${String(keys[i].frame)}; the head track is kept`,
          { frame: keys[i].frame },
        );
        return t;
      }
    }
    return { kind: "keyframes", keys };
  }
  return mergeValue(b, t, m, path, ctx);
}

function mergeLayer(b: Dyn, t: Dyn, m: Dyn, path: string, ctx: Ctx): Dyn {
  const baseLayer: Dyn = isRecord(b) ? b : {};
  const out: Record<string, unknown> = {};
  const skip = new Set(["transform", "effects"]);
  const keys = new Set([...Object.keys(t), ...Object.keys(m), ...Object.keys(baseLayer)]);
  for (const k of keys) {
    if (skip.has(k)) {
      continue;
    }
    const v = mergeValue(getOwn(baseLayer, k), getOwn(t, k), getOwn(m, k), `${path}/${k}`, ctx);
    if (v !== undefined) {
      setOwn(out, k, v);
    }
  }
  const transform: Record<string, unknown> = {};
  const props = new Set([
    ...Object.keys(t.transform ?? {}),
    ...Object.keys(m.transform ?? {}),
    ...Object.keys(baseLayer.transform ?? {}),
  ]);
  for (const p of props) {
    const v = mergeTrack(
      getOwn(baseLayer.transform ?? {}, p),
      getOwn(t.transform ?? {}, p),
      getOwn(m.transform ?? {}, p),
      `${path}/transform.${p}`,
      ctx,
    );
    if (v !== undefined) {
      setOwn(transform, p, v);
    }
  }
  setOwn(out, "transform", transform);
  setOwn(
    out,
    "effects",
    mergeKeyed(
      baseLayer.effects,
      t.effects,
      m.effects,
      "effectId",
      (eb, et, em, p) => mergeValue(eb, et, em, p, ctx),
      `${path}/effects`,
      ctx,
      true,
    ),
  );
  return out;
}

function mergeComposition(b: Dyn, t: Dyn, m: Dyn, path: string, ctx: Ctx): Dyn {
  const baseComp: Dyn = isRecord(b) ? b : {};
  const out: Record<string, unknown> = {};
  for (const k of ["width", "height", "durationFrames"] as const) {
    setOwn(out, k, mergeValue(getOwn(baseComp, k), t[k], m[k], `${path}/${k}`, ctx));
  }
  setOwn(
    out,
    "layers",
    mergeKeyed(
      baseComp.layers,
      t.layers,
      m.layers,
      "layerId",
      (lb, lt, lm, p) => mergeLayer(lb, lt, lm, p, ctx),
      `${path}/layers`,
      ctx,
      true,
    ),
  );
  return out;
}

function hasCycleFrom(layers: Map<string, Dyn>, start: string): boolean {
  const seen = new Set<string>();
  let cursor: string | undefined = start;
  while (cursor !== undefined) {
    if (seen.has(cursor)) {
      return true;
    }
    seen.add(cursor);
    const parent: unknown = layers.get(cursor)?.parent;
    cursor = typeof parent === "string" ? parent : undefined;
  }
  return false;
}

function repairReferences(merged: Dyn, theirs: Dyn, ctx: Ctx): void {
  for (const comp of Object.keys(merged.compositions)) {
    const c = getOwn(merged.compositions, comp) as Dyn;
    const layers = byId(c.layers, "layerId");
    const theirComp = isRecord(theirs.compositions)
      ? (getOwn(theirs.compositions, comp) as Dyn)
      : undefined;
    const theirLayers = byId(theirComp?.layers, "layerId");
    for (const layer of c.layers as Dyn[]) {
      const where = `${comp}/${layer.layerId}`;
      if (
        typeof layer.parent === "string" &&
        (!layers.has(layer.parent) || hasCycleFrom(layers, layer.layerId))
      ) {
        const code = layers.has(layer.parent) ? "parent-cycle" : "parent-gone";
        conflict(ctx, "invariant", `${where}/parent`, `merge produced ${code}; parent reverted`, {
          code,
        });
        const original = theirLayers.get(layer.layerId)?.parent;
        if (typeof original === "string" && layers.has(original)) {
          layer.parent = original;
        } else {
          delete layer.parent;
        }
        if (typeof layer.parent === "string" && hasCycleFrom(layers, layer.layerId)) {
          delete layer.parent;
        }
      }
      if (isRecord(layer.matte) && !layers.has((layer.matte as Dyn).source)) {
        conflict(
          ctx,
          "invariant",
          `${where}/matte`,
          "merge produced a matte whose source layer is gone; matte reverted",
          { code: "matte-source-gone" },
        );
        const original = theirLayers.get(layer.layerId)?.matte;
        if (isRecord(original) && layers.has((original as Dyn).source)) {
          layer.matte = clone(original);
        } else {
          delete layer.matte;
        }
      }
    }
  }
}

export function threeWayMerge(
  base: MotionScene,
  theirs: MotionScene,
  mine: MotionScene,
  options: MergeOptions = {},
): MergeResult {
  const ctx: Ctx = { prefer: options.prefer ?? "mine", conflicts: [], overridden: [] };
  const b: Dyn = base;
  const t: Dyn = theirs;
  const m: Dyn = mine;
  const out: Record<string, unknown> = { sceneVersion: "1" };
  setOwn(out, "fps", mergeValue(b.fps, t.fps, m.fps, "fps", ctx));
  setOwn(out, "nextLayerSeq", Math.max(b.nextLayerSeq, t.nextLayerSeq, m.nextLayerSeq));
  // Compositions: presence rules, then per-composition merge.
  const comps: Record<string, unknown> = {};
  const ids = new Set([
    ...Object.keys(b.compositions),
    ...Object.keys(t.compositions),
    ...Object.keys(m.compositions),
  ]);
  for (const id of ids) {
    const B = getOwn(b.compositions, id) as Dyn;
    const T = getOwn(t.compositions, id) as Dyn;
    const M = getOwn(m.compositions, id) as Dyn;
    if (T !== undefined && M !== undefined) {
      setOwn(comps, id, mergeComposition(B, T, M, id, ctx));
    } else if (T !== undefined) {
      if (B === undefined) {
        setOwn(comps, id, clone(T));
      } else if (!deepEqual(B, T)) {
        if (ctx.prefer === "mine") {
          ctx.overridden.push(`${id} (deleted)`);
        } else {
          conflict(
            ctx,
            "presence",
            id,
            "the author deleted a composition the head edited; the edit is kept",
          );
          setOwn(comps, id, clone(T));
        }
      }
    } else if (M !== undefined) {
      if (B === undefined) {
        setOwn(comps, id, clone(M));
      } else if (!deepEqual(B, M)) {
        conflict(
          ctx,
          "presence",
          id,
          "the head deleted a composition the author edited; the edit is kept",
        );
        setOwn(comps, id, clone(M));
      }
    }
  }
  setOwn(out, "compositions", comps);
  const merged: Dyn = out;
  repairReferences(merged, t, ctx);
  if (options.validate !== false) {
    try {
      const v = validateMotionSceneValue(merged);
      return { merged: v.scene, conflicts: ctx.conflicts, overridden: ctx.overridden };
    } catch (error) {
      if (error instanceof MotionSceneError) {
        conflict(
          ctx,
          "invariant",
          "$",
          `merged Scene is invalid (${error.code} at ${error.path}); the head is kept`,
          { code: error.code },
        );
        return { merged: clone(theirs), conflicts: ctx.conflicts, overridden: [] };
      }
      throw error;
    }
  }
  return { merged: merged as MotionScene, conflicts: ctx.conflicts, overridden: ctx.overridden };
}
