/* eslint-disable @typescript-eslint/no-explicit-any */
// ACR-SCENE-STUDIO-001: ST-06 pure part: layer epochs, journal entry,
// guarded undo/redo planning.
//
// Rules (spec 4.1): the journal stores what changed (`from`/`to`), never a blindly
// writable inverse. Undo is recomputed against the CURRENT scene from each record's
// precondition: restore only when the current value still equals what the edit left;
// otherwise report a structured conflict and keep the other side's value.
import type { MotionScene } from "../fp52.js";
import type { Conflict, ConflictCode } from "../errors.js";
import { clone, deepEqual, getOwn, isRecord } from "../json.js";
import { applyRec } from "../ops/apply.js";
import type { Rec } from "../ops/types.js";
import type { PresenceTransition } from "../diff/diff-scene.js";

type Dyn = any;

// ---- layer epochs -----------------------------------------------------------------

export type Epochs = Map<string, number>;

export function epochKey(comp: string, layerId: string): string {
  return `${comp}/${layerId}`;
}

/** A first-seen Scene: every layer starts at epoch 1. */
export function initialEpochs(scene: MotionScene): Epochs {
  const epochs: Epochs = new Map();
  const s: Dyn = scene;
  for (const comp of Object.keys(s.compositions)) {
    for (const l of (getOwn(s.compositions, comp) as Dyn).layers as Dyn[]) {
      epochs.set(epochKey(comp, l.layerId), 1);
    }
  }
  return epochs;
}

/** An id that goes from absent to present starts a new generation. */
export function bumpEpochs(epochs: Epochs, transitions: readonly PresenceTransition[]): void {
  for (const t of transitions) {
    if (t.change === "appeared") {
      const key = epochKey(t.comp, t.layerId);
      epochs.set(key, (epochs.get(key) ?? 0) + 1);
    }
  }
}

// ---- journal ----------------------------------------------------------------------

export interface JournalEntry {
  readonly opId: string;
  readonly actor: "human" | "ai" | "system";
  readonly groupId: string;
  readonly revisionBefore: number;
  readonly revisionAfter: number;
  readonly recs: readonly Rec[];
  /** Epoch of every layer the records touch, as of when they were recorded. */
  readonly epochs: Readonly<Record<string, number>>;
  readonly undoes?: string;
  /** AI entries: addresses where the author's value replaced a head change. */
  readonly overridden?: readonly string[];
}

// ---- undo planning ----------------------------------------------------------------

export interface UndoPlan {
  /** Records to apply (strict) to the current scene: the safe part of the inverse. */
  readonly recs: Rec[];
  readonly conflicts: Conflict[];
  /** Records that were already in the restored state (no-ops, not errors). */
  readonly alreadyRestored: number;
}

function layerIn(draft: Dyn, comp: string, layerId: string): Dyn {
  const c = isRecord(draft.compositions) ? getOwn(draft.compositions, comp) : undefined;
  return c === undefined ? undefined : (c as Dyn).layers.find((l: Dyn) => l.layerId === layerId);
}

function prevId(list: Dyn[], id: string, key: string): string | null | undefined {
  const i = list.findIndex((x) => x[key] === id);
  return i < 0 ? undefined : i === 0 ? null : (list[i - 1][key] as string);
}

function fieldNow(layer: Dyn, path: string): unknown {
  if (["inFrame", "outFrame", "parent", "matte"].includes(path)) {
    return getOwn(layer, path) ?? null;
  }
  if (path.startsWith("transform.")) {
    return getOwn(layer.transform, path.slice(10)) ?? null;
  }
  return getOwn(layer.source, path.slice(7)) ?? null;
}

function parentCycle(draft: Dyn, comp: string, layerId: string, parent: string): boolean {
  const layers: Dyn[] = (getOwn(draft.compositions, comp) as Dyn).layers;
  let cursor: string | undefined = parent;
  const seen = new Set<string>();
  while (cursor !== undefined && !seen.has(cursor)) {
    if (cursor === layerId) {
      return true;
    }
    seen.add(cursor);
    const next: unknown = layers.find((l) => l.layerId === cursor)?.parent;
    cursor = typeof next === "string" ? next : undefined;
  }
  return false;
}

type Outcome =
  | { readonly kind: "apply"; readonly rec: Rec; readonly note?: Conflict }
  | { readonly kind: "noop" }
  | { readonly kind: "conflict"; readonly conflict: Conflict }
  | { readonly kind: "skip" };

function bad(code: ConflictCode, address: string, message: string, detail?: unknown): Outcome {
  return {
    kind: "conflict",
    conflict:
      detail === undefined ? { code, address, message } : { code, address, message, detail },
  };
}

/** The inverse of one record against the current draft, or why it cannot be applied. */
function invert(
  rec: Rec,
  draft: Dyn,
  entryEpochs: Readonly<Record<string, number>>,
  now: Epochs,
): Outcome {
  if (rec.r === "seq.set") {
    return { kind: "skip" }; // nextLayerSeq is a monotonic counter: never undone
  }
  if (rec.r === "scene.set") {
    if (deepEqual(draft.fps, rec.to)) {
      return { kind: "apply", rec: { r: "scene.set", path: "fps", from: rec.to, to: rec.from } };
    }
    return deepEqual(draft.fps, rec.from)
      ? { kind: "noop" }
      : bad("field-changed", "fps", "fps changed since this edit");
  }
  if (rec.r === "comp.add" || rec.r === "comp.remove" || rec.r === "comp.set") {
    const cur = isRecord(draft.compositions)
      ? (getOwn(draft.compositions, rec.comp) as Dyn)
      : undefined;
    if (rec.r === "comp.set") {
      if (cur === undefined) {
        return bad("target-gone", rec.comp, "composition is gone");
      }
      if (deepEqual(cur[rec.path], rec.to)) {
        return {
          kind: "apply",
          rec: { r: "comp.set", comp: rec.comp, path: rec.path, from: rec.to, to: rec.from },
        };
      }
      return deepEqual(cur[rec.path], rec.from)
        ? { kind: "noop" }
        : bad("field-changed", `${rec.comp}/${rec.path}`, "changed since this edit");
    }
    if (rec.r === "comp.add") {
      if (cur === undefined) {
        return bad("target-gone", rec.comp, "composition is gone");
      }
      return deepEqual(cur, rec.composition)
        ? { kind: "apply", rec: { r: "comp.remove", comp: rec.comp, composition: clone(cur) } }
        : bad("field-changed", rec.comp, "composition changed since it was added");
    }
    return cur === undefined
      ? { kind: "apply", rec: { r: "comp.add", comp: rec.comp, composition: rec.composition } }
      : bad("exists", rec.comp, "a composition with this id exists again");
  }
  const key = epochKey(rec.comp, rec.layerId);
  const layer = layerIn(draft, rec.comp, rec.layerId);
  const recorded = entryEpochs[key];
  const current = now.get(key);
  if (rec.r === "layer.remove") {
    if (layer !== undefined) {
      return bad(
        current !== recorded ? "target-replaced" : "exists",
        key,
        "a layer with this id exists; the removal is not undone",
      );
    }
    if (current !== undefined && recorded !== undefined && current > recorded) {
      return bad(
        "target-replaced",
        key,
        "this id was re-created and removed again; it is not resurrected",
      );
    }
    const c = getOwn(draft.compositions, rec.comp) as Dyn | undefined;
    if (c === undefined) {
      return bad("target-gone", rec.comp, "composition is gone");
    }
    const anchorOk = rec.afterId === null || c.layers.some((l: Dyn) => l.layerId === rec.afterId);
    const afterId = anchorOk
      ? rec.afterId
      : c.layers.length === 0
        ? null
        : (c.layers[c.layers.length - 1].layerId as string);
    const out: Rec = {
      r: "layer.add",
      comp: rec.comp,
      layerId: rec.layerId,
      layer: rec.layer,
      afterId,
    };
    return anchorOk
      ? { kind: "apply", rec: out }
      : {
          kind: "apply",
          rec: out,
          note: {
            code: "anchor-gone-appended",
            address: key,
            message: "the anchor layer is gone; the layer is appended at the end",
          },
        };
  }
  if (layer === undefined) {
    return bad("target-gone", key, "the layer no longer exists");
  }
  if (recorded !== undefined && current !== undefined && current !== recorded) {
    return bad("target-replaced", key, "the id now names a different (re-created) layer");
  }
  switch (rec.r) {
    case "layer.add": {
      if (!deepEqual(layer, rec.layer)) {
        return bad("field-changed", key, "the layer was edited by someone else since it was added");
      }
      const c = getOwn(draft.compositions, rec.comp) as Dyn;
      return {
        kind: "apply",
        rec: {
          r: "layer.remove",
          comp: rec.comp,
          layerId: rec.layerId,
          layer: clone(layer),
          afterId: prevId(c.layers, rec.layerId, "layerId") ?? null,
        },
      };
    }
    case "layer.move": {
      const c = getOwn(draft.compositions, rec.comp) as Dyn;
      const now2 = prevId(c.layers, rec.layerId, "layerId");
      if (now2 !== rec.toAfter) {
        return bad("order-changed", `${key}/order`, "the layer order around this layer changed");
      }
      if (rec.fromAfter !== null && !c.layers.some((l: Dyn) => l.layerId === rec.fromAfter)) {
        return bad("anchor-gone", `${key}/order`, "the layer it came from after is gone");
      }
      return {
        kind: "apply",
        rec: {
          r: "layer.move",
          comp: rec.comp,
          layerId: rec.layerId,
          fromAfter: rec.toAfter,
          toAfter: rec.fromAfter,
        },
      };
    }
    case "field.set": {
      const cur = fieldNow(layer, rec.path);
      const address = `${key}/${rec.path}`;
      if (!deepEqual(cur, rec.to)) {
        return deepEqual(cur, rec.from)
          ? { kind: "noop" }
          : bad(
              "field-changed",
              address,
              "the value changed since this edit; the other side is kept",
              { current: cur, expected: rec.to },
            );
      }
      if (rec.path === "parent" && typeof rec.from === "string") {
        const c = getOwn(draft.compositions, rec.comp) as Dyn;
        if (!c.layers.some((l: Dyn) => l.layerId === rec.from)) {
          return bad("parent-gone", address, "the previous parent is gone");
        }
        if (parentCycle(draft, rec.comp, rec.layerId, rec.from)) {
          return bad("parent-cycle", address, "restoring the parent would create a cycle");
        }
      }
      if (rec.path === "matte" && isRecord(rec.from)) {
        const c = getOwn(draft.compositions, rec.comp) as Dyn;
        if (!c.layers.some((l: Dyn) => l.layerId === (rec.from as Dyn).source)) {
          return bad("target-gone", address, "the matte source layer is gone");
        }
      }
      return {
        kind: "apply",
        rec: {
          r: "field.set",
          comp: rec.comp,
          layerId: rec.layerId,
          path: rec.path,
          from: rec.to,
          to: rec.from,
        },
      };
    }
    case "key.add":
    case "key.remove":
    case "key.set": {
      const t: Dyn = getOwn(layer.transform, rec.prop);
      if (t === undefined || t.kind !== "keyframes") {
        return bad(
          "target-gone",
          `${key}/transform.${rec.prop}`,
          "the keyframe track is gone or static now",
        );
      }
      const keys: Dyn[] = t.keys;
      if (rec.r === "key.add") {
        const k = keys.find((x) => x.keyId === rec.key.keyId);
        if (k === undefined) {
          return bad("target-gone", `${key}/${rec.key.keyId}`, "the key is gone");
        }
        return deepEqual(k, rec.key)
          ? {
              kind: "apply",
              rec: {
                r: "key.remove",
                comp: rec.comp,
                layerId: rec.layerId,
                prop: rec.prop,
                key: clone(k),
              },
            }
          : bad(
              "field-changed",
              `${key}/${rec.key.keyId}`,
              "the key was edited since it was added",
            );
      }
      if (rec.r === "key.remove") {
        if (keys.some((x) => x.keyId === rec.key.keyId)) {
          return bad("exists", `${key}/${rec.key.keyId}`, "a key with this id exists again");
        }
        if (keys.some((x) => x.frame === rec.key.frame)) {
          return bad(
            "frame-occupied",
            `${key}/${rec.prop}@${rec.key.frame}`,
            "another key now holds that frame",
          );
        }
        return {
          kind: "apply",
          rec: { r: "key.add", comp: rec.comp, layerId: rec.layerId, prop: rec.prop, key: rec.key },
        };
      }
      const k = keys.find((x) => x.keyId === rec.keyId);
      if (k === undefined) {
        return bad("target-gone", `${key}/${rec.keyId}`, "the key is gone");
      }
      const cur = getOwn(k, rec.field) ?? null;
      const address = `${key}/${rec.keyId}/${rec.field}`;
      if (!deepEqual(cur, rec.to)) {
        return deepEqual(cur, rec.from)
          ? { kind: "noop" }
          : bad(
              "field-changed",
              address,
              "the key value changed since this edit; the other side is kept",
            );
      }
      if (rec.field === "frame" && keys.some((x) => x !== k && x.frame === rec.from)) {
        return bad("frame-occupied", address, "another key now holds the frame this one came from");
      }
      return {
        kind: "apply",
        rec: {
          r: "key.set",
          comp: rec.comp,
          layerId: rec.layerId,
          prop: rec.prop,
          keyId: rec.keyId,
          field: rec.field,
          from: rec.to,
          to: rec.from,
        },
      };
    }
    case "effect.add":
    case "effect.remove":
    case "effect.set":
    case "effect.move": {
      const effects: Dyn[] = layer.effects;
      const id =
        rec.r === "effect.add" || rec.r === "effect.remove" ? rec.effect.effectId : rec.effectId;
      const e = effects.find((x) => x.effectId === id);
      const address = `${key}/${id}`;
      if (rec.r === "effect.remove") {
        if (e !== undefined) {
          return bad("exists", address, "an effect with this id exists again");
        }
        const ok = rec.afterId === null || effects.some((x) => x.effectId === rec.afterId);
        return {
          kind: "apply",
          rec: {
            r: "effect.add",
            comp: rec.comp,
            layerId: rec.layerId,
            effect: rec.effect,
            afterId: ok
              ? rec.afterId
              : effects.length === 0
                ? null
                : (effects[effects.length - 1].effectId as string),
          },
        };
      }
      if (e === undefined) {
        return bad("target-gone", address, "the effect is gone");
      }
      if (rec.r === "effect.add") {
        return deepEqual(e, rec.effect)
          ? {
              kind: "apply",
              rec: {
                r: "effect.remove",
                comp: rec.comp,
                layerId: rec.layerId,
                effect: clone(e),
                afterId: prevId(effects, id, "effectId") ?? null,
              },
            }
          : bad("field-changed", address, "the effect was edited since it was added");
      }
      if (rec.r === "effect.set") {
        if (!deepEqual(e, rec.to)) {
          return deepEqual(e, rec.from)
            ? { kind: "noop" }
            : bad("field-changed", address, "the effect changed since this edit");
        }
        return {
          kind: "apply",
          rec: {
            r: "effect.set",
            comp: rec.comp,
            layerId: rec.layerId,
            effectId: id,
            from: rec.to,
            to: rec.from,
          },
        };
      }
      if (prevId(effects, id, "effectId") !== rec.toAfter) {
        return bad("order-changed", `${address}/order`, "effect order changed");
      }
      return {
        kind: "apply",
        rec: {
          r: "effect.move",
          comp: rec.comp,
          layerId: rec.layerId,
          effectId: id,
          fromAfter: rec.toAfter,
          toAfter: rec.fromAfter,
        },
      };
    }
  }
}

function touchedLayer(rec: Rec): string | undefined {
  return "layerId" in rec ? epochKey(rec.comp, rec.layerId) : undefined;
}

/**
 * Plan the undo of one journal entry (or, applied to an undo entry, its redo) against
 * the current scene. Records are inverted newest-first on a private draft so each
 * sees the effect of the ones already inverted; a record that cannot be restored
 * safely is skipped and reported, never forced. If the inverse of a layer.add
 * conflicts, every record of the entry on that layer is skipped with it (no half).
 */
export function planUndo(entry: JournalEntry, scene: MotionScene, now: Epochs): UndoPlan {
  const skipLayers = new Set<string>();
  for (let guard = 0; guard < 8; guard += 1) {
    const draft: Dyn = clone(scene);
    const recs: Rec[] = [];
    const conflicts: Conflict[] = [];
    let already = 0;
    let grew = false;
    for (const rec of [...entry.recs].reverse()) {
      const layerKey = touchedLayer(rec);
      if (layerKey !== undefined && skipLayers.has(layerKey)) {
        conflicts.push({
          code: "field-changed",
          address: layerKey,
          message: "skipped: depends on a record of this entry that could not be undone",
        });
        continue;
      }
      const out = invert(rec, draft, entry.epochs, now);
      if (out.kind === "skip") {
        continue;
      }
      if (out.kind === "noop") {
        already += 1;
        continue;
      }
      if (out.kind === "conflict") {
        conflicts.push(out.conflict);
        if (rec.r === "layer.add" && layerKey !== undefined && !skipLayers.has(layerKey)) {
          skipLayers.add(layerKey);
          grew = true;
        }
        continue;
      }
      try {
        applyRec(draft, out.rec, true);
      } catch (error) {
        conflicts.push({
          code: "invariant",
          address: layerKey ?? "$",
          message: `the inverse could not be applied: ${(error as Error).message}`,
        });
        continue;
      }
      recs.push(out.rec);
      if (out.note !== undefined) {
        conflicts.push(out.note);
      }
    }
    if (!grew) {
      return { recs, conflicts, alreadyRestored: already };
    }
  }
  return {
    recs: [],
    conflicts: [{ code: "invariant", address: "$", message: "undo planning did not converge" }],
    alreadyRestored: 0,
  };
}
