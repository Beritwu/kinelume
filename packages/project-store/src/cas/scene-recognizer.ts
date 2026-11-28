// FP53-cas-reachability-gc (ACR-SCENE-STUDIO-001 §2.3): Zero-dependency positive
// recognizer for canonical MotionScene v1 bytes.
//
// In FP53 version 1, ONLY unreachable CAS objects that positively validate as a
// canonical MotionScene v1 document (closed keys, all L0 invariants, and exact
// canonical UTF-8 byte equality) are eligible for garbage collection. Every
// other CAS object kind (gateway receipts, review bundles, toolhost records,
// provider payloads, assets, renderer/audio/caption documents, evidence, or
// non-canonical JSON) returns `false` and is retained unconditionally.

const LIMITS = Object.freeze({
  maxSceneBytes: 256 * 1024,
  maxLayers: 200,
  maxKeysPerTrack: 500,
  maxTotalKeys: 20_000,
  maxEffectsPerLayer: 8,
  maxFrames: 36_000,
  maxDimension: 4096,
  maxTextLength: 2_000,
  maxFontSize: 2_000,
  maxBlurRadius: 200,
  maxShadowOffset: 1_000,
});

const SCENE_REF_RE = /^sha256:[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const FONTS: ReadonlySet<string> = new Set(["Arial", "Segoe UI", "Consolas", "Georgia", "Verdana"]);

function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalizeJson(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalizeJson(record[key])}`)
    .join(",")}}`;
}

function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isFin(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  const set = new Set(allowed);
  return Object.keys(obj).every((k) => set.has(k));
}

function isSafeSourceString(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (/^file:/i.test(value)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return false;
  if (SCENE_REF_RE.test(value)) return false;
  return true;
}

function isVector(value: unknown, dim: number): boolean {
  if (dim === 1) return isFin(value);
  return Array.isArray(value) && value.length === dim && value.every(isFin);
}

function checkTrackRanges(track: Record<string, unknown>, min: number, max: number): boolean {
  const values =
    track.kind === "static"
      ? [track.value]
      : (track.keys as Record<string, unknown>[]).map((k) => k.value);
  for (const val of values) {
    const nums = Array.isArray(val) ? val : [val];
    for (const n of nums) {
      if (typeof n !== "number" || n < min || n > max) return false;
    }
  }
  return true;
}

function checkTrack(value: unknown, dim: number, counter: { total: number }): boolean {
  if (!isObj(value) || !hasOnlyKeys(value, ["kind", "value", "keys"])) return false;
  if (value.kind === "static") {
    return value.keys === undefined && isVector(value.value, dim);
  }
  if (value.kind !== "keyframes" || value.value !== undefined || !Array.isArray(value.keys)) {
    return false;
  }
  if (value.keys.length === 0 || value.keys.length > LIMITS.maxKeysPerTrack) return false;
  counter.total += value.keys.length;
  if (counter.total > LIMITS.maxTotalKeys) return false;

  let prevFrame = Number.NEGATIVE_INFINITY;
  const keyIds = new Set<string>();
  for (const entry of value.keys) {
    if (
      !isObj(entry) ||
      !hasOnlyKeys(entry, ["keyId", "frame", "value", "interp", "bezier", "spring"])
    ) {
      return false;
    }
    if (typeof entry.keyId !== "string" || !ID_RE.test(entry.keyId) || keyIds.has(entry.keyId)) {
      return false;
    }
    keyIds.add(entry.keyId);
    if (!isInt(entry.frame) || entry.frame <= prevFrame) return false;
    prevFrame = entry.frame;
    if (!isVector(entry.value, dim)) return false;
    if (
      entry.interp !== "hold" &&
      entry.interp !== "linear" &&
      entry.interp !== "bezier" &&
      entry.interp !== "spring"
    ) {
      return false;
    }
    if (entry.interp === "spring") {
      if (!isObj(entry.spring) || !hasOnlyKeys(entry.spring, ["stiffness", "damping", "mass"])) {
        return false;
      }
      for (const f of ["stiffness", "damping", "mass"] as const) {
        if (!isFin(entry.spring[f]) || entry.spring[f] <= 0) return false;
      }
    } else if (entry.spring !== undefined) {
      return false;
    }
    if (entry.bezier !== undefined) {
      if (
        !isObj(entry.bezier) ||
        !hasOnlyKeys(entry.bezier, ["outSpeed", "outInfluence", "inSpeed", "inInfluence"])
      ) {
        return false;
      }
      for (const spd of ["outSpeed", "inSpeed"] as const) {
        if (entry.bezier[spd] !== undefined && !isVector(entry.bezier[spd], dim)) return false;
      }
      for (const inf of ["outInfluence", "inInfluence"] as const) {
        if (
          entry.bezier[inf] !== undefined &&
          (!isFin(entry.bezier[inf]) || entry.bezier[inf] < 0.1 || entry.bezier[inf] > 100)
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

function checkEffect(entry: unknown, counter: { total: number }, seenIds: Set<string>): boolean {
  if (!isObj(entry)) return false;
  if (entry.kind === "blur") {
    if (!hasOnlyKeys(entry, ["effectId", "kind", "radius"])) return false;
    if (
      typeof entry.effectId !== "string" ||
      !ID_RE.test(entry.effectId) ||
      seenIds.has(entry.effectId)
    ) {
      return false;
    }
    seenIds.add(entry.effectId);
    return (
      checkTrack(entry.radius, 1, counter) &&
      checkTrackRanges(entry.radius as Record<string, unknown>, 0, LIMITS.maxBlurRadius)
    );
  }
  if (entry.kind === "glow") {
    if (!hasOnlyKeys(entry, ["effectId", "kind", "radius", "intensity", "color"])) return false;
    if (
      typeof entry.effectId !== "string" ||
      !ID_RE.test(entry.effectId) ||
      seenIds.has(entry.effectId)
    ) {
      return false;
    }
    seenIds.add(entry.effectId);
    if (
      entry.color !== undefined &&
      (typeof entry.color !== "string" || !COLOR_RE.test(entry.color))
    ) {
      return false;
    }
    return (
      checkTrack(entry.radius, 1, counter) &&
      checkTrack(entry.intensity, 1, counter) &&
      checkTrackRanges(entry.radius as Record<string, unknown>, 0, LIMITS.maxBlurRadius) &&
      checkTrackRanges(entry.intensity as Record<string, unknown>, 0, 1)
    );
  }
  if (entry.kind === "drop-shadow") {
    if (!hasOnlyKeys(entry, ["effectId", "kind", "dx", "dy", "blur", "color", "opacity"])) {
      return false;
    }
    if (
      typeof entry.effectId !== "string" ||
      !ID_RE.test(entry.effectId) ||
      seenIds.has(entry.effectId)
    ) {
      return false;
    }
    seenIds.add(entry.effectId);
    if (!isFin(entry.dx) || Math.abs(entry.dx) > LIMITS.maxShadowOffset) return false;
    if (!isFin(entry.dy) || Math.abs(entry.dy) > LIMITS.maxShadowOffset) return false;
    if (!isFin(entry.blur) || entry.blur < 0 || entry.blur > LIMITS.maxBlurRadius) return false;
    if (typeof entry.color !== "string" || !COLOR_RE.test(entry.color)) return false;
    if (
      entry.opacity !== undefined &&
      (!isFin(entry.opacity) || entry.opacity < 0 || entry.opacity > 1)
    ) {
      return false;
    }
    return true;
  }
  return false;
}

function checkSource(value: unknown, kind: "shape" | "text"): boolean {
  if (!isObj(value)) return false;
  if (kind === "text") {
    if (!hasOnlyKeys(value, ["text", "fontSize", "fontWeight", "fontFamily", "fill", "align"])) {
      return false;
    }
    if (!isSafeSourceString(value.text) || value.text.length > LIMITS.maxTextLength) return false;
    if (!isFin(value.fontSize) || value.fontSize <= 0 || value.fontSize > LIMITS.maxFontSize) {
      return false;
    }
    if (
      value.fontWeight !== undefined &&
      (!isInt(value.fontWeight) ||
        value.fontWeight < 100 ||
        value.fontWeight > 900 ||
        value.fontWeight % 100 !== 0)
    ) {
      return false;
    }
    if (
      value.fontFamily !== undefined &&
      (!isSafeSourceString(value.fontFamily) || !FONTS.has(value.fontFamily))
    ) {
      return false;
    }
    if (typeof value.fill !== "string" || !COLOR_RE.test(value.fill)) return false;
    if (value.align !== undefined && value.align !== "left" && value.align !== "center")
      return false;
    return true;
  }
  if (value.shape === "rect") {
    if (!hasOnlyKeys(value, ["shape", "w", "h", "fill", "stroke", "strokeWidth", "radius"]))
      return false;
    if (!isFin(value.w) || value.w <= 0 || !isFin(value.h) || value.h <= 0) return false;
    if (value.fill !== undefined && (typeof value.fill !== "string" || !COLOR_RE.test(value.fill)))
      return false;
    if (
      value.stroke !== undefined &&
      (typeof value.stroke !== "string" || !COLOR_RE.test(value.stroke))
    )
      return false;
    if (value.strokeWidth !== undefined && (!isFin(value.strokeWidth) || value.strokeWidth < 0))
      return false;
    if (value.radius !== undefined && (!isFin(value.radius) || value.radius < 0)) return false;
    return true;
  }
  if (value.shape === "ellipse") {
    if (!hasOnlyKeys(value, ["shape", "w", "h", "fill", "stroke", "strokeWidth"])) return false;
    if (!isFin(value.w) || value.w <= 0 || !isFin(value.h) || value.h <= 0) return false;
    if (value.fill !== undefined && (typeof value.fill !== "string" || !COLOR_RE.test(value.fill)))
      return false;
    if (
      value.stroke !== undefined &&
      (typeof value.stroke !== "string" || !COLOR_RE.test(value.stroke))
    )
      return false;
    if (value.strokeWidth !== undefined && (!isFin(value.strokeWidth) || value.strokeWidth < 0))
      return false;
    return true;
  }
  return false;
}

function checkComposition(value: unknown, counter: { total: number }): boolean {
  if (!isObj(value) || !hasOnlyKeys(value, ["width", "height", "durationFrames", "layers"])) {
    return false;
  }
  if (!isInt(value.width) || value.width < 1 || value.width > LIMITS.maxDimension) return false;
  if (!isInt(value.height) || value.height < 1 || value.height > LIMITS.maxDimension) return false;
  if (
    !isInt(value.durationFrames) ||
    value.durationFrames < 1 ||
    value.durationFrames > LIMITS.maxFrames
  ) {
    return false;
  }
  if (!Array.isArray(value.layers) || value.layers.length > LIMITS.maxLayers) return false;

  const byId = new Map<string, Record<string, unknown>>();
  for (const entry of value.layers) {
    if (
      !isObj(entry) ||
      !hasOnlyKeys(entry, [
        "layerId",
        "kind",
        "parent",
        "inFrame",
        "outFrame",
        "transform",
        "matte",
        "effects",
        "source",
      ])
    ) {
      return false;
    }
    if (
      typeof entry.layerId !== "string" ||
      !ID_RE.test(entry.layerId) ||
      byId.has(entry.layerId)
    ) {
      return false;
    }
    byId.set(entry.layerId, entry);
  }

  for (const entry of value.layers as Record<string, unknown>[]) {
    const layerId = entry.layerId as string;
    if (entry.kind !== "shape" && entry.kind !== "text") return false;
    if (!isInt(entry.inFrame) || !isInt(entry.outFrame)) return false;
    if (
      entry.inFrame < 0 ||
      entry.inFrame >= entry.outFrame ||
      entry.outFrame > value.durationFrames
    ) {
      return false;
    }
    if (entry.parent !== undefined) {
      if (typeof entry.parent !== "string" || !byId.has(entry.parent) || entry.parent === layerId) {
        return false;
      }
    }
    if (entry.matte !== undefined) {
      if (!isObj(entry.matte) || !hasOnlyKeys(entry.matte, ["mode", "source"])) return false;
      if (
        typeof entry.matte.source !== "string" ||
        !byId.has(entry.matte.source) ||
        entry.matte.source === layerId
      ) {
        return false;
      }
      if (entry.matte.mode !== "alpha" && entry.matte.mode !== "alphaInverted") return false;
    }
    if (
      !isObj(entry.transform) ||
      !hasOnlyKeys(entry.transform, ["position", "scale", "rotation", "anchor", "opacity"])
    ) {
      return false;
    }
    const dims: Record<string, number> = {
      position: 2,
      scale: 2,
      rotation: 1,
      anchor: 2,
      opacity: 1,
    };
    for (const [field, dim] of Object.entries(dims)) {
      const trk = entry.transform[field];
      if (trk === undefined) continue;
      if (!checkTrack(trk, dim, counter)) return false;
      if (field === "opacity" && !checkTrackRanges(trk as Record<string, unknown>, 0, 1)) {
        return false;
      }
    }
    if (!Array.isArray(entry.effects) || entry.effects.length > LIMITS.maxEffectsPerLayer) {
      return false;
    }
    const seenEffectIds = new Set<string>();
    for (const eff of entry.effects) {
      if (!checkEffect(eff, counter, seenEffectIds)) return false;
    }
    if (!checkSource(entry.source, entry.kind)) return false;
  }

  for (const [layerId, layer] of byId) {
    const seen = new Set<string>([layerId]);
    let cur = layer.parent as string | undefined;
    while (cur !== undefined) {
      if (seen.has(cur)) return false;
      seen.add(cur);
      cur = byId.get(cur)?.parent as string | undefined;
    }
  }
  return true;
}

/**
 * Returns `true` if and only if `bytes` decode as strict UTF-8 JSON, pass every
 * FP52 `MotionScene` v1 structural/value invariant, AND equal the exact canonical
 * UTF-8 bytes (`canonicalizeSceneJson(parsed)`).
 */
export function isCanonicalMotionSceneBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength === 0 || bytes.byteLength > LIMITS.maxSceneBytes) {
    return false;
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return false;
  }
  if (
    !isObj(parsed) ||
    !hasOnlyKeys(parsed, ["sceneVersion", "fps", "compositions", "nextLayerSeq"])
  ) {
    return false;
  }
  if (parsed.sceneVersion !== "1") return false;
  if (!isInt(parsed.fps) || parsed.fps < 1 || parsed.fps > 240) return false;
  if (!isInt(parsed.nextLayerSeq) || parsed.nextLayerSeq < 0) return false;
  if (
    !isObj(parsed.compositions) ||
    !Object.prototype.hasOwnProperty.call(parsed.compositions, "main") ||
    !isObj(parsed.compositions.main)
  ) {
    return false;
  }
  const counter = { total: 0 };
  for (const [compId, comp] of Object.entries(parsed.compositions)) {
    if (!ID_RE.test(compId) || !checkComposition(comp, counter)) {
      return false;
    }
  }
  const canonical = canonicalizeJson(parsed);
  if (canonical !== text) {
    return false;
  }
  const canonicalBytes = new TextEncoder().encode(canonical);
  if (canonicalBytes.byteLength !== bytes.byteLength) {
    return false;
  }
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (canonicalBytes[i] !== bytes[i]) {
      return false;
    }
  }
  return true;
}
