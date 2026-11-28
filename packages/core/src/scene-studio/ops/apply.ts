/* eslint-disable @typescript-eslint/no-explicit-any */
// ACR-SCENE-STUDIO-001: ST-03 applyOps.
//
// Pure and atomic: the input Scene is never modified; the whole batch is applied to a
// private clone and validated by FP52's `validateMotionSceneValue`; any failure throws
// a typed StudioError and the caller keeps the original, byte for byte.
import { MOTION_SCENE_ID_PATTERN, MotionSceneError, validateMotionSceneValue } from "../fp52.js";
import type { MotionScene, SceneKeyframe } from "../fp52.js";
import { StudioError } from "../errors.js";
import {
  allFinite,
  clone,
  deepEqual,
  deleteOwn,
  getOwn,
  hasOwn,
  isRecord,
  setOwn,
} from "../json.js";
import type { ApplyOptions, ApplyResult, Op, Rec } from "./types.js";
import { mediaEditOperations } from "./media.js";

type Dyn = any;

const SEQ_ID = /^l(\d+)$/;

function fail(
  code: ConstructorParameters<typeof StudioError>[0],
  path: string,
  message: string,
): never {
  throw new StudioError(code, path, message);
}

function checkId(id: unknown, path: string): asserts id is string {
  if (typeof id !== "string" || !MOTION_SCENE_ID_PATTERN.test(id)) {
    fail("unsafe-id", path, "id does not match the Scene id pattern");
  }
}

function composition(d: Dyn, comp: string): Dyn {
  const found = isRecord(d.compositions) ? getOwn(d.compositions, comp) : undefined;
  if (found === undefined) {
    fail("unknown-composition", comp, "no such composition");
  }
  return found;
}

function layerIndex(c: Dyn, layerId: string): number {
  return c.layers.findIndex((l: Dyn) => l.layerId === layerId);
}

function layerOf(d: Dyn, comp: string, layerId: string): Dyn {
  const c = composition(d, comp);
  const i = layerIndex(c, layerId);
  if (i < 0) {
    fail("unknown-layer", `${comp}/${layerId}`, "no such layer");
  }
  return c.layers[i];
}

function afterIdOf(list: Dyn[], index: number, idKey: string): string | null {
  return index <= 0 ? null : (list[index - 1][idKey] as string);
}

function insertAfter(
  list: Dyn[],
  item: Dyn,
  afterId: string | null,
  idKey: string,
  where: string,
): void {
  if (afterId === null) {
    list.unshift(item);
    return;
  }
  const i = list.findIndex((x) => x[idKey] === afterId);
  if (i < 0) {
    fail(
      idKey === "layerId" ? "unknown-layer" : "unknown-effect",
      where,
      `anchor ${afterId} does not exist`,
    );
  }
  list.splice(i + 1, 0, item);
}

function keysOf(layer: Dyn, prop: string, where: string): Dyn[] {
  const t: Dyn = isRecord(layer.transform) ? getOwn(layer.transform, prop) : undefined;
  if (t === undefined || t === null || t.kind !== "keyframes") {
    fail("bad-op", where, `transform.${prop} is not a keyframe track`);
  }
  return t.keys;
}

function currentField(layer: Dyn, path: string): unknown {
  if (path === "inFrame" || path === "outFrame" || path === "parent" || path === "matte") {
    return getOwn(layer, path) ?? null;
  }
  if (path.startsWith("transform.")) {
    return getOwn(layer.transform, path.slice("transform.".length)) ?? null;
  }
  if (path.startsWith("source.")) {
    return getOwn(layer.source, path.slice("source.".length)) ?? null;
  }
  return fail("bad-op", path, "unsupported field path");
}

function writeField(layer: Dyn, path: string, to: unknown): void {
  let holder: Dyn;
  let key: string;
  if (path === "inFrame" || path === "outFrame" || path === "parent" || path === "matte") {
    holder = layer;
    key = path;
  } else if (path.startsWith("transform.")) {
    holder = layer.transform;
    key = path.slice("transform.".length);
  } else if (path.startsWith("source.")) {
    holder = layer.source;
    key = path.slice("source.".length);
  } else {
    return fail("bad-op", path, "unsupported field path");
  }
  if (to === null || to === undefined) {
    deleteOwn(holder, key);
  } else {
    setOwn(holder, key, clone(to));
  }
}

function checkStrict(strict: boolean, actual: unknown, expected: unknown, where: string): void {
  if (strict && !deepEqual(actual, expected)) {
    fail("from-mismatch", where, "recorded `from` does not equal the current value");
  }
}

function sortKeys(keys: Dyn[]): void {
  keys.sort((a, b) => a.frame - b.frame);
}

/** Apply one record to the draft. `strict` additionally verifies `from`. */
export function applyRec(d: Dyn, rec: Rec, strict = false): void {
  switch (rec.r) {
    case "layer.add": {
      checkId(rec.layerId, `${rec.comp}/layer`);
      const c = composition(d, rec.comp);
      if (layerIndex(c, rec.layerId) >= 0) {
        fail("duplicate-id", `${rec.comp}/${rec.layerId}`, "layerId already exists");
      }
      insertAfter(c.layers, clone(rec.layer), rec.afterId, "layerId", `${rec.comp}/${rec.layerId}`);
      return;
    }
    case "layer.remove": {
      const c = composition(d, rec.comp);
      const i = layerIndex(c, rec.layerId);
      if (i < 0) {
        fail("unknown-layer", `${rec.comp}/${rec.layerId}`, "no such layer");
      }
      checkStrict(strict, c.layers[i], rec.layer, `${rec.comp}/${rec.layerId}`);
      c.layers.splice(i, 1);
      return;
    }
    case "layer.move": {
      const c = composition(d, rec.comp);
      const i = layerIndex(c, rec.layerId);
      if (i < 0) {
        fail("unknown-layer", `${rec.comp}/${rec.layerId}`, "no such layer");
      }
      checkStrict(
        strict,
        afterIdOf(c.layers, i, "layerId"),
        rec.fromAfter,
        `${rec.comp}/${rec.layerId}/order`,
      );
      const [item] = c.layers.splice(i, 1);
      insertAfter(c.layers, item, rec.toAfter, "layerId", `${rec.comp}/${rec.layerId}`);
      return;
    }
    case "field.set": {
      const layer = layerOf(d, rec.comp, rec.layerId);
      checkStrict(
        strict,
        currentField(layer, rec.path),
        rec.from,
        `${rec.comp}/${rec.layerId}/${rec.path}`,
      );
      writeField(layer, rec.path, rec.to);
      return;
    }
    case "key.add": {
      const layer = layerOf(d, rec.comp, rec.layerId);
      const keys = keysOf(layer, rec.prop, `${rec.comp}/${rec.layerId}`);
      if (keys.some((k) => k.keyId === rec.key.keyId)) {
        fail("duplicate-id", `${rec.comp}/${rec.layerId}/${rec.key.keyId}`, "keyId already exists");
      }
      if (keys.some((k) => k.frame === rec.key.frame)) {
        fail(
          "key-collision",
          `${rec.comp}/${rec.layerId}/${rec.prop}@${rec.key.frame}`,
          "frame already holds a key",
        );
      }
      keys.push(clone(rec.key));
      sortKeys(keys);
      return;
    }
    case "key.remove": {
      const layer = layerOf(d, rec.comp, rec.layerId);
      const keys = keysOf(layer, rec.prop, `${rec.comp}/${rec.layerId}`);
      const i = keys.findIndex((k) => k.keyId === rec.key.keyId);
      if (i < 0) {
        fail("unknown-key", `${rec.comp}/${rec.layerId}/${rec.key.keyId}`, "no such key");
      }
      checkStrict(strict, keys[i], rec.key, `${rec.comp}/${rec.layerId}/${rec.key.keyId}`);
      keys.splice(i, 1);
      return;
    }
    case "key.set": {
      const layer = layerOf(d, rec.comp, rec.layerId);
      const keys = keysOf(layer, rec.prop, `${rec.comp}/${rec.layerId}`);
      const key = keys.find((k) => k.keyId === rec.keyId);
      if (key === undefined) {
        fail("unknown-key", `${rec.comp}/${rec.layerId}/${rec.keyId}`, "no such key");
      }
      checkStrict(
        strict,
        getOwn(key, rec.field) ?? null,
        rec.from,
        `${rec.comp}/${rec.layerId}/${rec.keyId}/${rec.field}`,
      );
      if (rec.field === "frame") {
        if (keys.some((k) => k !== key && k.frame === rec.to)) {
          fail(
            "key-collision",
            `${rec.comp}/${rec.layerId}/${rec.prop}@${String(rec.to)}`,
            "frame already holds a key",
          );
        }
        key.frame = rec.to;
        sortKeys(keys);
      } else if (rec.to === null) {
        deleteOwn(key, rec.field);
      } else {
        setOwn(key, rec.field, clone(rec.to));
      }
      return;
    }
    case "effect.add": {
      const layer = layerOf(d, rec.comp, rec.layerId);
      if (layer.effects.some((e: Dyn) => e.effectId === rec.effect.effectId)) {
        fail(
          "duplicate-id",
          `${rec.comp}/${rec.layerId}/${rec.effect.effectId}`,
          "effectId already exists",
        );
      }
      insertAfter(
        layer.effects,
        clone(rec.effect),
        rec.afterId,
        "effectId",
        `${rec.comp}/${rec.layerId}`,
      );
      return;
    }
    case "effect.remove": {
      const layer = layerOf(d, rec.comp, rec.layerId);
      const i = layer.effects.findIndex((e: Dyn) => e.effectId === rec.effect.effectId);
      if (i < 0) {
        fail(
          "unknown-effect",
          `${rec.comp}/${rec.layerId}/${rec.effect.effectId}`,
          "no such effect",
        );
      }
      checkStrict(
        strict,
        layer.effects[i],
        rec.effect,
        `${rec.comp}/${rec.layerId}/${rec.effect.effectId}`,
      );
      layer.effects.splice(i, 1);
      return;
    }
    case "effect.set": {
      const layer = layerOf(d, rec.comp, rec.layerId);
      const i = layer.effects.findIndex((e: Dyn) => e.effectId === rec.effectId);
      if (i < 0) {
        fail("unknown-effect", `${rec.comp}/${rec.layerId}/${rec.effectId}`, "no such effect");
      }
      checkStrict(strict, layer.effects[i], rec.from, `${rec.comp}/${rec.layerId}/${rec.effectId}`);
      layer.effects[i] = clone(rec.to);
      return;
    }
    case "effect.move": {
      const layer = layerOf(d, rec.comp, rec.layerId);
      const i = layer.effects.findIndex((e: Dyn) => e.effectId === rec.effectId);
      if (i < 0) {
        fail("unknown-effect", `${rec.comp}/${rec.layerId}/${rec.effectId}`, "no such effect");
      }
      checkStrict(
        strict,
        afterIdOf(layer.effects, i, "effectId"),
        rec.fromAfter,
        `${rec.comp}/${rec.layerId}/${rec.effectId}/order`,
      );
      const [item] = layer.effects.splice(i, 1);
      insertAfter(layer.effects, item, rec.toAfter, "effectId", `${rec.comp}/${rec.layerId}`);
      return;
    }
    case "comp.set": {
      const c = composition(d, rec.comp);
      checkStrict(strict, c[rec.path], rec.from, `${rec.comp}/${rec.path}`);
      c[rec.path] = rec.to;
      return;
    }
    case "comp.add": {
      checkId(rec.comp, "composition");
      if (isRecord(d.compositions) && hasOwn(d.compositions, rec.comp)) {
        fail("duplicate-id", rec.comp, "composition already exists");
      }
      setOwn(d.compositions, rec.comp, clone(rec.composition));
      return;
    }
    case "comp.remove": {
      composition(d, rec.comp);
      checkStrict(strict, getOwn(d.compositions, rec.comp), rec.composition, rec.comp);
      deleteOwn(d.compositions, rec.comp);
      return;
    }
    case "scene.set": {
      checkStrict(strict, d.fps, rec.from, "fps");
      d.fps = rec.to;
      return;
    }
    case "seq.set": {
      checkStrict(strict, d.nextLayerSeq, rec.from, "nextLayerSeq");
      d.nextLayerSeq = rec.to;
      return;
    }
    default: {
      const unknownRec = (rec as { readonly r?: unknown }).r;
      fail(
        "bad-op",
        String(unknownRec ?? "rec"),
        `unknown record kind ${JSON.stringify(unknownRec)}`,
      );
    }
  }
}

function emit(d: Dyn, out: Rec[], rec: Rec, strict: boolean): void {
  applyRec(d, rec, strict);
  out.push(rec);
}

function lastLayerId(c: Dyn): string | null {
  return c.layers.length === 0 ? null : c.layers[c.layers.length - 1].layerId;
}

function cycleCheck(c: Dyn, layerId: string, parent: string | null): void {
  let cursor: string | null = parent;
  const seen = new Set<string>();
  while (cursor !== null && !seen.has(cursor)) {
    if (cursor === layerId) {
      fail("parent-cycle", layerId, "reparenting would create a parent cycle");
    }
    seen.add(cursor);
    const p = c.layers.find((l: Dyn) => l.layerId === cursor);
    cursor = p === undefined || p.parent === undefined ? null : (p.parent as string);
  }
}

interface Ctx {
  readonly d: Dyn;
  readonly out: Rec[];
  readonly strict: boolean;
  clamped: boolean;
}

function isRec(value: unknown): value is Rec {
  return isRecord(value) && typeof value.r === "string";
}

function resolve(ctx: Ctx, op: Op | Rec): void {
  const { d, out, strict } = ctx;
  if (isRec(op)) {
    emit(d, out, op, strict);
    return;
  }
  if (!allFinite(op)) {
    fail("non-finite", op.t, "operation contains NaN or Infinity");
  }
  switch (op.t) {
    case "clip.trim":
    case "clip.split":
    case "clip.speed":
    case "clip.move":
      for (const step of mediaEditOperations(layerOf(d, op.comp, op.layerId), op))
        resolve(ctx, step);
      return;
    case "batch": {
      for (const inner of op.ops) {
        resolve(ctx, inner);
      }
      return;
    }
    case "layer.add": {
      const c = composition(d, op.comp);
      let layerId = op.layer.layerId;
      if (layerId === undefined) {
        let n: number = d.nextLayerSeq;
        while (layerIndex(c, `l${n}`) >= 0) {
          n += 1;
        }
        layerId = `l${n}`;
      }
      checkId(layerId, `${op.comp}/layer`);
      const afterId = op.afterId === undefined ? lastLayerId(c) : op.afterId;
      const layer = { ...clone(op.layer), layerId };
      emit(
        d,
        out,
        { r: "layer.add", comp: op.comp, layerId, layer: layer as Dyn, afterId },
        strict,
      );
      const m = SEQ_ID.exec(layerId);
      if (m !== null && Number(m[1]) >= d.nextLayerSeq) {
        emit(d, out, { r: "seq.set", from: d.nextLayerSeq, to: Number(m[1]) + 1 }, strict);
      }
      return;
    }
    case "layer.remove": {
      const c = composition(d, op.comp);
      const i = layerIndex(c, op.layerId);
      if (i < 0) {
        fail("unknown-layer", `${op.comp}/${op.layerId}`, "no such layer");
      }
      emit(
        d,
        out,
        {
          r: "layer.remove",
          comp: op.comp,
          layerId: op.layerId,
          layer: clone(c.layers[i]),
          afterId: afterIdOf(c.layers, i, "layerId"),
        },
        strict,
      );
      return;
    }
    case "layer.move": {
      const c = composition(d, op.comp);
      const i = layerIndex(c, op.layerId);
      if (i < 0) {
        fail("unknown-layer", `${op.comp}/${op.layerId}`, "no such layer");
      }
      if (op.afterId === op.layerId) {
        fail("bad-op", op.layerId, "a layer cannot be moved after itself");
      }
      emit(
        d,
        out,
        {
          r: "layer.move",
          comp: op.comp,
          layerId: op.layerId,
          fromAfter: afterIdOf(c.layers, i, "layerId"),
          toAfter: op.afterId,
        },
        strict,
      );
      return;
    }
    case "layer.reparent": {
      const c = composition(d, op.comp);
      const layer = layerOf(d, op.comp, op.layerId);
      cycleCheck(c, op.layerId, op.parent);
      emit(
        d,
        out,
        {
          r: "field.set",
          comp: op.comp,
          layerId: op.layerId,
          path: "parent",
          from: getOwn(layer, "parent") ?? null,
          to: op.parent,
        },
        strict,
      );
      return;
    }
    case "field.set": {
      const layer = layerOf(d, op.comp, op.layerId);
      emit(
        d,
        out,
        {
          r: "field.set",
          comp: op.comp,
          layerId: op.layerId,
          path: op.path,
          from: clone(currentField(layer, op.path)),
          to: op.to ?? null,
        },
        strict,
      );
      return;
    }
    case "track.setStatic": {
      const layer = layerOf(d, op.comp, op.layerId);
      const path = `transform.${op.prop}`;
      emit(
        d,
        out,
        {
          r: "field.set",
          comp: op.comp,
          layerId: op.layerId,
          path,
          from: clone(currentField(layer, path)),
          to: { kind: "static", value: op.value },
        },
        strict,
      );
      return;
    }
    case "track.toKeyframes": {
      const layer = layerOf(d, op.comp, op.layerId);
      const path = `transform.${op.prop}`;
      const cur = currentField(layer, path) as Dyn;
      if (cur === null || cur.kind !== "static") {
        fail("bad-op", `${op.comp}/${op.layerId}/${path}`, "track is not static");
      }
      const key: SceneKeyframe = {
        keyId: op.keyId,
        frame: op.frame,
        value: cur.value,
        interp: "linear",
      };
      emit(
        d,
        out,
        {
          r: "field.set",
          comp: op.comp,
          layerId: op.layerId,
          path,
          from: clone(cur),
          to: { kind: "keyframes", keys: [key] },
        },
        strict,
      );
      return;
    }
    case "key.add": {
      emit(
        d,
        out,
        { r: "key.add", comp: op.comp, layerId: op.layerId, prop: op.prop, key: clone(op.key) },
        strict,
      );
      return;
    }
    case "key.remove": {
      const layer = layerOf(d, op.comp, op.layerId);
      const key = keysOf(layer, op.prop, `${op.comp}/${op.layerId}`).find(
        (k) => k.keyId === op.keyId,
      );
      if (key === undefined) {
        fail("unknown-key", `${op.comp}/${op.layerId}/${op.keyId}`, "no such key");
      }
      emit(
        d,
        out,
        { r: "key.remove", comp: op.comp, layerId: op.layerId, prop: op.prop, key: clone(key) },
        strict,
      );
      return;
    }
    case "key.set": {
      const layer = layerOf(d, op.comp, op.layerId);
      const key = keysOf(layer, op.prop, `${op.comp}/${op.layerId}`).find(
        (k) => k.keyId === op.keyId,
      );
      if (key === undefined) {
        fail("unknown-key", `${op.comp}/${op.layerId}/${op.keyId}`, "no such key");
      }
      emit(
        d,
        out,
        {
          r: "key.set",
          comp: op.comp,
          layerId: op.layerId,
          prop: op.prop,
          keyId: op.keyId,
          field: op.field,
          from: clone(getOwn(key, op.field) ?? null),
          to: op.to ?? null,
        },
        strict,
      );
      return;
    }
    case "key.moveFrames": {
      if (!Number.isInteger(op.delta)) {
        fail("bad-op", "key.moveFrames", "delta must be an integer number of frames");
      }
      const layer = layerOf(d, op.comp, op.layerId);
      const keys = keysOf(layer, op.prop, `${op.comp}/${op.layerId}`);
      const selected = new Set(op.keyIds);
      for (const id of selected) {
        if (!keys.some((k) => k.keyId === id)) {
          fail("unknown-key", `${op.comp}/${op.layerId}/${id}`, "no such key");
        }
      }
      // Group clamp: one shared integer delta that never crosses an unselected neighbour
      // and never goes below frame 0. Collisions are therefore impossible by construction.
      let lo = Number.NEGATIVE_INFINITY;
      let hi = Number.POSITIVE_INFINITY;
      keys.forEach((k, i) => {
        if (!selected.has(k.keyId)) {
          return;
        }
        lo = Math.max(lo, -k.frame);
        for (let j = i - 1; j >= 0; j -= 1) {
          if (!selected.has(keys[j].keyId)) {
            lo = Math.max(lo, keys[j].frame + 1 - k.frame);
            break;
          }
        }
        for (let j = i + 1; j < keys.length; j += 1) {
          if (!selected.has(keys[j].keyId)) {
            hi = Math.min(hi, keys[j].frame - 1 - k.frame);
            break;
          }
        }
      });
      const delta = Math.min(Math.max(op.delta, lo), hi);
      if (delta !== op.delta) {
        ctx.clamped = true;
      }
      if (delta === 0) {
        return;
      }
      const ordered = keys
        .filter((k) => selected.has(k.keyId))
        .map((k) => ({ keyId: k.keyId, frame: k.frame as number }));
      if (delta > 0) {
        ordered.reverse();
      }
      for (const k of ordered) {
        emit(
          d,
          out,
          {
            r: "key.set",
            comp: op.comp,
            layerId: op.layerId,
            prop: op.prop,
            keyId: k.keyId,
            field: "frame",
            from: k.frame,
            to: k.frame + delta,
          },
          strict,
        );
      }
      return;
    }
    case "matte.set": {
      const layer = layerOf(d, op.comp, op.layerId);
      emit(
        d,
        out,
        {
          r: "field.set",
          comp: op.comp,
          layerId: op.layerId,
          path: "matte",
          from: clone(getOwn(layer, "matte") ?? null),
          to: op.matte,
        },
        strict,
      );
      return;
    }
    case "effect.add": {
      const layer = layerOf(d, op.comp, op.layerId);
      const afterId =
        op.afterId === undefined
          ? layer.effects.length === 0
            ? null
            : layer.effects[layer.effects.length - 1].effectId
          : op.afterId;
      emit(
        d,
        out,
        { r: "effect.add", comp: op.comp, layerId: op.layerId, effect: clone(op.effect), afterId },
        strict,
      );
      return;
    }
    case "effect.remove": {
      const layer = layerOf(d, op.comp, op.layerId);
      const i = layer.effects.findIndex((e: Dyn) => e.effectId === op.effectId);
      if (i < 0) {
        fail("unknown-effect", `${op.comp}/${op.layerId}/${op.effectId}`, "no such effect");
      }
      emit(
        d,
        out,
        {
          r: "effect.remove",
          comp: op.comp,
          layerId: op.layerId,
          effect: clone(layer.effects[i]),
          afterId: afterIdOf(layer.effects, i, "effectId"),
        },
        strict,
      );
      return;
    }
    case "effect.set": {
      const layer = layerOf(d, op.comp, op.layerId);
      const cur = layer.effects.find((e: Dyn) => e.effectId === op.effectId);
      if (cur === undefined) {
        fail("unknown-effect", `${op.comp}/${op.layerId}/${op.effectId}`, "no such effect");
      }
      emit(
        d,
        out,
        {
          r: "effect.set",
          comp: op.comp,
          layerId: op.layerId,
          effectId: op.effectId,
          from: clone(cur),
          to: clone(op.to),
        },
        strict,
      );
      return;
    }
    case "effect.move": {
      const layer = layerOf(d, op.comp, op.layerId);
      const i = layer.effects.findIndex((e: Dyn) => e.effectId === op.effectId);
      if (i < 0) {
        fail("unknown-effect", `${op.comp}/${op.layerId}/${op.effectId}`, "no such effect");
      }
      emit(
        d,
        out,
        {
          r: "effect.move",
          comp: op.comp,
          layerId: op.layerId,
          effectId: op.effectId,
          fromAfter: afterIdOf(layer.effects, i, "effectId"),
          toAfter: op.afterId,
        },
        strict,
      );
      return;
    }
    case "comp.set": {
      const c = composition(d, op.comp);
      emit(
        d,
        out,
        { r: "comp.set", comp: op.comp, path: op.path, from: c[op.path], to: op.to },
        strict,
      );
      return;
    }
    case "comp.add": {
      emit(d, out, { r: "comp.add", comp: op.comp, composition: clone(op.composition) }, strict);
      return;
    }
    case "comp.remove": {
      const c = composition(d, op.comp);
      emit(d, out, { r: "comp.remove", comp: op.comp, composition: clone(c) }, strict);
      return;
    }
    case "scene.set": {
      emit(d, out, { r: "scene.set", path: op.path, from: d.fps, to: op.to }, strict);
      return;
    }
    default: {
      if (!isRecord(op)) {
        fail("bad-op", "$", "operation must be a plain object");
      }
      const unknownType = (op as { readonly t?: unknown }).t;
      fail(
        "bad-op",
        String(unknownType ?? "op"),
        `unknown operation kind ${JSON.stringify(unknownType)}`,
      );
    }
  }
}

/**
 * Apply operations (or already-resolved records) atomically.
 * Throws StudioError on any failure; the input Scene is untouched in every case.
 */
export function applyOps(
  scene: MotionScene,
  ops: readonly (Op | Rec)[],
  options: ApplyOptions = {},
): ApplyResult {
  const d: Dyn = clone(scene);
  const ctx: Ctx = { d, out: [], strict: options.strict === true, clamped: false };
  for (const op of ops) {
    resolve(ctx, op);
  }
  if (options.validate === false) {
    return { scene: d as MotionScene, recs: ctx.out, canonicalBytes: "", clamped: ctx.clamped };
  }
  try {
    const validated = validateMotionSceneValue(d);
    return {
      scene: validated.scene,
      recs: ctx.out,
      canonicalBytes: validated.canonicalBytes,
      clamped: ctx.clamped,
    };
  } catch (error) {
    if (error instanceof MotionSceneError) {
      throw new StudioError("invalid-scene", error.path, error.message, error.code);
    }
    throw error;
  }
}
