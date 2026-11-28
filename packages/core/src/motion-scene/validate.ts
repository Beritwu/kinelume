// FP52-motion-scene-evaluator §6 item 2: the pure Scene validator.
//
// No I/O, no clock, no module-level mutable state. Every object has a CLOSED key
// set, every frame is an integer, every id is unique and well formed, parents and
// matte sources resolve and parent chains are acyclic. The canonical byte size is
// checked BEFORE the bytes are parsed, and again on the canonical form.
import { canonicalizeSceneJson, sceneJsonByteLength } from "./canonical.js";
import { mediaDuration } from "./media-time.js";
import {
  MOTION_SCENE_COLOR_PATTERN,
  MOTION_SCENE_FONTS,
  MOTION_SCENE_ID_PATTERN,
  MOTION_SCENE_LIMITS,
  MOTION_SCENE_SCENE_REF_PATTERN,
} from "./constants.js";
import {
  MotionSceneError,
  type MotionScene,
  type SceneMarker,
  type SceneReference,
  type SceneTrack,
} from "./types.js";

export interface ValidatedScene {
  readonly scene: MotionScene;
  /** The canonical JSON text whose UTF-8 bytes are the Scene's CAS object. */
  readonly canonicalBytes: string;
}

type Limits = typeof MOTION_SCENE_LIMITS;

function fail(
  code: ConstructorParameters<typeof MotionSceneError>[0],
  path: string,
  message: string,
): never {
  throw new MotionSceneError(code, path, message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && !Object.is(value, -0);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && !Object.is(value, -0);
}

/** Closed key set: an unexpected key is a typed refusal, at every nesting level. */
function objectAt(
  value: unknown,
  path: string,
  allowed: readonly string[],
): Record<string, unknown> {
  if (!isObject(value)) {
    fail("bad-scene", path, "must be an object");
  }
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) {
      fail("unknown-field", `${path}.${key}`, "unknown key");
    }
  }
  return value;
}

function assertArray(value: unknown, path: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    fail("bad-scene", path, "must be an array");
  }
  return value;
}

/** A source string may not be a URL, a `file:` path or an asset-style ref. */
function assertSafeString(value: unknown, path: string): string {
  if (typeof value !== "string") {
    fail("unsafe-value", path, "must be a string");
  }
  if (/^file:/i.test(value)) {
    fail("asset-ref-invalid", path, "a file: path is not permitted in a Scene");
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    fail("asset-ref-invalid", path, "a URL is not permitted in a Scene");
  }
  if (MOTION_SCENE_SCENE_REF_PATTERN.test(value)) {
    fail("asset-ref-invalid", path, "an asset-style sha256 ref is not permitted in a Scene");
  }
  return value;
}

function assertColor(value: unknown, path: string): string {
  if (typeof value !== "string" || !MOTION_SCENE_COLOR_PATTERN.test(value)) {
    fail("unsafe-value", path, "colour must be #rgb, #rrggbb or #rrggbbaa");
  }
  return value;
}

function assertId(value: unknown, path: string): string {
  if (typeof value !== "string" || !MOTION_SCENE_ID_PATTERN.test(value)) {
    fail("unsafe-value", path, "id must match ^[A-Za-z0-9_-]{1,64}$");
  }
  return value;
}

interface TrackContext {
  readonly dimensions: number;
  readonly keys: { total: number };
  readonly limits: Limits;
}

function assertVector(value: unknown, path: string, dimensions: number): void {
  if (dimensions === 1) {
    if (!isFiniteNumber(value)) {
      fail("unsafe-value", path, "must be a finite number");
    }
    return;
  }
  if (
    !Array.isArray(value) ||
    value.length !== dimensions ||
    !value.every((entry) => isFiniteNumber(entry))
  ) {
    fail("unsafe-value", path, `must be an array of ${dimensions} finite numbers`);
  }
}

function validateTrack(value: unknown, path: string, context: TrackContext): SceneTrack {
  const { limits } = context;
  const track = objectAt(value, path, ["kind", "value", "keys"]);
  if (track.kind === "static") {
    if (track.keys !== undefined) {
      fail("unknown-field", `${path}.keys`, "a static track carries no keys");
    }
    assertVector(track.value, `${path}.value`, context.dimensions);
    return track as unknown as SceneTrack;
  }
  if (track.kind !== "keyframes") {
    fail("bad-scene", `${path}.kind`, 'must be "static" or "keyframes"');
  }
  if (track.value !== undefined) {
    fail("unknown-field", `${path}.value`, "a keyframe track carries no value");
  }
  const keys = assertArray(track.keys, `${path}.keys`);
  if (keys.length === 0) {
    fail("bad-scene", `${path}.keys`, "must not be empty");
  }
  if (keys.length > limits.maxKeysPerTrack) {
    fail("scene-too-large", `${path}.keys`, `${keys.length} keys exceed ${limits.maxKeysPerTrack}`);
  }
  context.keys.total += keys.length;
  if (context.keys.total > limits.maxTotalKeys) {
    fail("scene-too-large", path, `total keys exceed ${limits.maxTotalKeys}`);
  }
  let previousFrame = Number.NEGATIVE_INFINITY;
  const keyIds = new Set<string>();
  keys.forEach((entry, index) => {
    const keyPath = `${path}.keys[${index}]`;
    const key = objectAt(entry, keyPath, ["keyId", "frame", "value", "interp", "bezier", "spring"]);
    const keyId = assertId(key.keyId, `${keyPath}.keyId`);
    if (keyIds.has(keyId)) {
      fail("duplicate-id", `${keyPath}.keyId`, `duplicate keyId ${JSON.stringify(keyId)}`);
    }
    keyIds.add(keyId);
    if (!isInteger(key.frame)) {
      fail("keyframe-order", `${keyPath}.frame`, "frame must be an integer");
    }
    if (key.frame <= previousFrame) {
      fail("keyframe-order", `${keyPath}.frame`, "keyframes must be strictly ascending");
    }
    previousFrame = key.frame;
    assertVector(key.value, `${keyPath}.value`, context.dimensions);
    if (
      key.interp !== "hold" &&
      key.interp !== "linear" &&
      key.interp !== "bezier" &&
      key.interp !== "spring"
    ) {
      fail("bad-scene", `${keyPath}.interp`, "unknown interpolation");
    }
    if (key.interp === "spring") {
      const spring = objectAt(key.spring, `${keyPath}.spring`, ["stiffness", "damping", "mass"]);
      for (const field of ["stiffness", "damping", "mass"] as const) {
        if (!isFiniteNumber(spring[field]) || spring[field] <= 0) {
          fail("unsafe-value", `${keyPath}.spring.${field}`, "must be a positive finite number");
        }
      }
    } else if (key.spring !== undefined) {
      fail("unknown-field", `${keyPath}.spring`, "only a spring key carries spring parameters");
    }
    if (key.bezier !== undefined) {
      const bezier = objectAt(key.bezier, `${keyPath}.bezier`, [
        "outSpeed",
        "outInfluence",
        "inSpeed",
        "inInfluence",
      ]);
      for (const dimension of ["outSpeed", "inSpeed"] as const) {
        if (bezier[dimension] !== undefined) {
          if (context.dimensions === 1) {
            if (!isFiniteNumber(bezier[dimension])) {
              fail("unsafe-value", `${keyPath}.bezier.${dimension}`, "must be a finite number");
            }
          } else if (
            !Array.isArray(bezier[dimension]) ||
            bezier[dimension].length !== context.dimensions ||
            !bezier[dimension].every((entry) => isFiniteNumber(entry))
          ) {
            fail(
              "unsafe-value",
              `${keyPath}.bezier.${dimension}`,
              `must be an array of ${context.dimensions} finite numbers`,
            );
          }
        }
      }
      for (const influence of ["outInfluence", "inInfluence"] as const) {
        if (bezier[influence] !== undefined) {
          if (
            !isFiniteNumber(bezier[influence]) ||
            bezier[influence] < 0.1 ||
            bezier[influence] > 100
          ) {
            fail("unsafe-value", `${keyPath}.bezier.${influence}`, "must be in [0.1, 100]");
          }
        }
      }
    }
  });
  return track as unknown as SceneTrack;
}

function validateEffect(
  entry: unknown,
  path: string,
  context: TrackContext,
  seenEffectIds: Set<string>,
): void {
  const kind = isObject(entry) ? entry.kind : undefined;
  if (kind === "blur") {
    const effect = objectAt(entry, path, ["effectId", "kind", "radius"]);
    const effectId = assertId(effect.effectId, `${path}.effectId`);
    if (seenEffectIds.has(effectId)) {
      fail("duplicate-id", `${path}.effectId`, `duplicate effectId ${JSON.stringify(effectId)}`);
    }
    seenEffectIds.add(effectId);
    validateTrack(effect.radius, `${path}.radius`, context);
    return;
  }
  if (kind === "glow") {
    const effect = objectAt(entry, path, ["effectId", "kind", "radius", "intensity", "color"]);
    const effectId = assertId(effect.effectId, `${path}.effectId`);
    if (seenEffectIds.has(effectId)) {
      fail("duplicate-id", `${path}.effectId`, `duplicate effectId ${JSON.stringify(effectId)}`);
    }
    seenEffectIds.add(effectId);
    validateTrack(effect.radius, `${path}.radius`, context);
    validateTrack(effect.intensity, `${path}.intensity`, context);
    if (effect.color !== undefined) {
      assertColor(effect.color, `${path}.color`);
    }
    return;
  }
  if (kind === "drop-shadow") {
    const effect = objectAt(entry, path, [
      "effectId",
      "kind",
      "dx",
      "dy",
      "blur",
      "color",
      "opacity",
    ]);
    const effectId = assertId(effect.effectId, `${path}.effectId`);
    if (seenEffectIds.has(effectId)) {
      fail("duplicate-id", `${path}.effectId`, `duplicate effectId ${JSON.stringify(effectId)}`);
    }
    seenEffectIds.add(effectId);
    for (const field of ["dx", "dy"] as const) {
      if (
        !isFiniteNumber(effect[field]) ||
        Math.abs(effect[field]) > MOTION_SCENE_LIMITS.maxShadowOffset
      ) {
        fail(
          "unsafe-value",
          `${path}.${field}`,
          `must be finite and within +/-${MOTION_SCENE_LIMITS.maxShadowOffset}`,
        );
      }
    }
    if (
      !isFiniteNumber(effect.blur) ||
      effect.blur < 0 ||
      effect.blur > MOTION_SCENE_LIMITS.maxBlurRadius
    ) {
      fail("unsafe-value", `${path}.blur`, `must be in [0, ${MOTION_SCENE_LIMITS.maxBlurRadius}]`);
    }
    assertColor(effect.color, `${path}.color`);
    if (effect.opacity !== undefined) {
      if (!isFiniteNumber(effect.opacity) || effect.opacity < 0 || effect.opacity > 1) {
        fail("unsafe-value", `${path}.opacity`, "must be in [0, 1]");
      }
    }
    return;
  }
  fail("bad-scene", `${path}.kind`, "unknown effect kind");
}

function assertTrackRanges(track: SceneTrack, path: string, min: number, max: number): void {
  const values = track.kind === "static" ? [track.value] : track.keys.map((key) => key.value);
  for (const value of values) {
    const entries = Array.isArray(value) ? value : [value];
    for (const entry of entries) {
      if (entry < min || entry > max) {
        fail("unsafe-value", path, `value ${entry} is outside [${min}, ${max}]`);
      }
    }
  }
}

function validateLayerSource(
  value: unknown,
  path: string,
  kind: "shape" | "text" | "media",
): Record<string, unknown> {
  if (kind === "media") {
    const s = objectAt(value, path, [
      "sourceRef",
      "mediaKind",
      "sourceIn",
      "sourceOut",
      "rateMilli",
      "track",
      "w",
      "h",
      "gain",
    ]);
    if (typeof s.sourceRef !== "string" || !MOTION_SCENE_SCENE_REF_PATTERN.test(s.sourceRef)) {
      fail("asset-ref-invalid", path, "media requires a CAS source reference");
    }
    if (s.mediaKind !== "video" && s.mediaKind !== "image" && s.mediaKind !== "audio")
      fail("bad-scene", path, "invalid media kind");
    for (const key of ["sourceIn", "sourceOut", "rateMilli", "track", "w", "h"] as const) {
      if (!Number.isSafeInteger(s[key]) || Number(s[key]) < 0)
        fail("bad-scene", path, "invalid media timing or dimensions");
    }
    if (
      Number(s.sourceOut) <= Number(s.sourceIn) ||
      Number(s.rateMilli) < 1 ||
      Number(s.rateMilli) > 16000 ||
      Number(s.w) < 1 ||
      Number(s.h) < 1 ||
      Number(s.w) > MOTION_SCENE_LIMITS.maxDimension ||
      Number(s.h) > MOTION_SCENE_LIMITS.maxDimension
    ) {
      fail("bad-scene", path, "invalid media window, playback rate or dimensions");
    }
    if (s.gain !== undefined && (!isFiniteNumber(s.gain) || s.gain < 0 || s.gain > 4))
      fail("bad-scene", path, "invalid media gain");
    return s;
  }
  if (kind === "text") {
    const source = objectAt(value, path, [
      "text",
      "fontSize",
      "fontWeight",
      "fontFamily",
      "fill",
      "align",
    ]);
    const text = assertSafeString(source.text, `${path}.text`);
    if (text.length > MOTION_SCENE_LIMITS.maxTextLength) {
      fail("scene-too-large", `${path}.text`, "text is too long");
    }
    if (
      !isFiniteNumber(source.fontSize) ||
      source.fontSize <= 0 ||
      source.fontSize > MOTION_SCENE_LIMITS.maxFontSize
    ) {
      fail("unsafe-value", `${path}.fontSize`, "fontSize is out of range");
    }
    if (source.fontWeight !== undefined) {
      if (
        !isInteger(source.fontWeight) ||
        source.fontWeight < 100 ||
        source.fontWeight > 900 ||
        source.fontWeight % 100 !== 0
      ) {
        fail("unsafe-value", `${path}.fontWeight`, "must be a hundred in [100, 900]");
      }
    }
    if (source.fontFamily !== undefined) {
      const font = assertSafeString(source.fontFamily, `${path}.fontFamily`);
      if (!MOTION_SCENE_FONTS.has(font)) {
        fail(
          "unsafe-value",
          `${path}.fontFamily`,
          `font ${JSON.stringify(font)} is not in the host whitelist`,
        );
      }
    }
    assertColor(source.fill, `${path}.fill`);
    if (source.align !== undefined && source.align !== "left" && source.align !== "center") {
      fail("unsafe-value", `${path}.align`, 'must be "left" or "center"');
    }
    return source;
  }

  const shape = isObject(value) ? value.shape : undefined;
  if (shape === "rect") {
    const source = objectAt(value, path, [
      "shape",
      "w",
      "h",
      "fill",
      "stroke",
      "strokeWidth",
      "radius",
    ]);
    for (const field of ["w", "h"] as const) {
      if (!isFiniteNumber(source[field]) || source[field] <= 0) {
        fail("unsafe-value", `${path}.${field}`, "must be a positive finite number");
      }
    }
    for (const field of ["fill", "stroke"] as const) {
      if (source[field] !== undefined) {
        assertColor(source[field], `${path}.${field}`);
      }
    }
    if (
      source.strokeWidth !== undefined &&
      (!isFiniteNumber(source.strokeWidth) || source.strokeWidth < 0)
    ) {
      fail("unsafe-value", `${path}.strokeWidth`, "must be non-negative");
    }
    if (source.radius !== undefined && (!isFiniteNumber(source.radius) || source.radius < 0)) {
      fail("unsafe-value", `${path}.radius`, "must be non-negative");
    }
    return source;
  }
  if (shape === "ellipse") {
    const source = objectAt(value, path, ["shape", "w", "h", "fill", "stroke", "strokeWidth"]);
    for (const field of ["w", "h"] as const) {
      if (!isFiniteNumber(source[field]) || source[field] <= 0) {
        fail("unsafe-value", `${path}.${field}`, "must be a positive finite number");
      }
    }
    for (const field of ["fill", "stroke"] as const) {
      if (source[field] !== undefined) {
        assertColor(source[field], `${path}.${field}`);
      }
    }
    if (
      source.strokeWidth !== undefined &&
      (!isFiniteNumber(source.strokeWidth) || source.strokeWidth < 0)
    ) {
      fail("unsafe-value", `${path}.strokeWidth`, "must be non-negative");
    }
    return source;
  }
  fail("bad-scene", `${path}.shape`, 'must be "rect" or "ellipse"');
}

function validateComposition(value: unknown, path: string, counter: { total: number }): void {
  const composition = objectAt(value, path, ["width", "height", "durationFrames", "layers"]);
  for (const dimension of ["width", "height"] as const) {
    if (
      !isInteger(composition[dimension]) ||
      composition[dimension] < 1 ||
      composition[dimension] > MOTION_SCENE_LIMITS.maxDimension
    ) {
      fail(
        "unsafe-value",
        `${path}.${dimension}`,
        `must be an integer in [1, ${MOTION_SCENE_LIMITS.maxDimension}]`,
      );
    }
  }
  if (
    !isInteger(composition.durationFrames) ||
    composition.durationFrames < 1 ||
    composition.durationFrames > MOTION_SCENE_LIMITS.maxFrames
  ) {
    fail(
      "bad-time-window",
      `${path}.durationFrames`,
      `must be an integer in [1, ${MOTION_SCENE_LIMITS.maxFrames}]`,
    );
  }
  const layers = assertArray(composition.layers, `${path}.layers`);
  if (layers.length > MOTION_SCENE_LIMITS.maxLayers) {
    fail(
      "scene-too-large",
      `${path}.layers`,
      `${layers.length} layers exceed ${MOTION_SCENE_LIMITS.maxLayers}`,
    );
  }
  const byId = new Map<string, Record<string, unknown>>();
  layers.forEach((entry, index) => {
    const layerPath = `${path}.layers[${index}]`;
    const layer = objectAt(entry, layerPath, [
      "layerId",
      "kind",
      "parent",
      "inFrame",
      "outFrame",
      "transform",
      "matte",
      "effects",
      "source",
    ]);
    const layerId = assertId(layer.layerId, `${layerPath}.layerId`);
    if (byId.has(layerId)) {
      fail("duplicate-id", `${layerPath}.layerId`, `duplicate layerId ${JSON.stringify(layerId)}`);
    }
    byId.set(layerId, layer);
  });

  const trackContext: TrackContext = {
    dimensions: 1,
    keys: counter,
    limits: MOTION_SCENE_LIMITS,
  };
  layers.forEach((entry, index) => {
    const layerPath = `${path}.layers[${index}]`;
    const layer = entry as Record<string, unknown>;
    const layerId = layer.layerId as string;
    if (layer.kind !== "shape" && layer.kind !== "text" && layer.kind !== "media") {
      fail("bad-scene", `${layerPath}.kind`, "unknown layer kind");
    }
    if (!isInteger(layer.inFrame) || !isInteger(layer.outFrame)) {
      fail("bad-time-window", layerPath, "inFrame/outFrame must be integers");
    }
    if (layer.inFrame < 0 || layer.inFrame >= layer.outFrame) {
      fail("bad-time-window", layerPath, `invalid window [${layer.inFrame}, ${layer.outFrame})`);
    }
    if (layer.outFrame > (composition.durationFrames as number)) {
      fail(
        "bad-time-window",
        layerPath,
        `outFrame ${layer.outFrame} exceeds durationFrames ${String(composition.durationFrames)}`,
      );
    }
    if (layer.parent !== undefined) {
      if (typeof layer.parent !== "string" || !byId.has(layer.parent)) {
        fail("unknown-layer", `${layerPath}.parent`, `unknown parent ${String(layer.parent)}`);
      }
      if (layer.parent === layerId) {
        fail("parent-cycle", `${layerPath}.parent`, "a layer cannot be its own parent");
      }
    }
    if (layer.matte !== undefined) {
      const matte = objectAt(layer.matte, `${layerPath}.matte`, ["mode", "source"]);
      if (typeof matte.source !== "string" || !byId.has(matte.source)) {
        fail("unknown-layer", `${layerPath}.matte.source`, "unknown matte source");
      }
      if (matte.source === layerId) {
        fail("unknown-layer", `${layerPath}.matte.source`, "a layer cannot matte itself");
      }
      if (matte.mode !== "alpha" && matte.mode !== "alphaInverted") {
        fail("bad-scene", `${layerPath}.matte.mode`, 'must be "alpha" or "alphaInverted"');
      }
    }
    const transform = objectAt(layer.transform, `${layerPath}.transform`, [
      "position",
      "scale",
      "rotation",
      "anchor",
      "opacity",
    ]);
    const dimensions: Record<string, number> = {
      position: 2,
      scale: 2,
      rotation: 1,
      anchor: 2,
      opacity: 1,
    };
    for (const [field, dim] of Object.entries(dimensions)) {
      if (transform[field] === undefined) {
        continue;
      }
      const track = validateTrack(transform[field], `${layerPath}.transform.${field}`, {
        dimensions: dim,
        keys: counter,
        limits: MOTION_SCENE_LIMITS,
      });
      if (field === "opacity") {
        assertTrackRanges(track, `${layerPath}.transform.opacity`, 0, 1);
      }
      if (field === "rotation") {
        // any finite rotation is legal
      }
    }
    const effects = assertArray(layer.effects, `${layerPath}.effects`);
    if (effects.length > MOTION_SCENE_LIMITS.maxEffectsPerLayer) {
      fail(
        "scene-too-large",
        `${layerPath}.effects`,
        `${effects.length} effects exceed ${MOTION_SCENE_LIMITS.maxEffectsPerLayer}`,
      );
    }
    const seenEffectIds = new Set<string>();
    effects.forEach((effect, effectIndex) => {
      validateEffect(effect, `${layerPath}.effects[${effectIndex}]`, trackContext, seenEffectIds);
    });
    const source = validateLayerSource(layer.source, `${layerPath}.source`, layer.kind);
    if (layer.kind === "media") {
      const length = mediaDuration({
        sourceIn: Number(source.sourceIn),
        sourceOut: Number(source.sourceOut),
        rateMilli: Number(source.rateMilli),
      });
      if (length !== layer.outFrame - layer.inFrame)
        fail("bad-time-window", layerPath, "clip source and placement durations disagree");
      for (const peer of layers.slice(0, index) as readonly Record<string, unknown>[]) {
        if (peer.kind !== "media") continue;
        const other = peer.source as Record<string, unknown>;
        if (
          other.track === source.track &&
          (other.mediaKind === "audio") === (source.mediaKind === "audio") &&
          Number(peer.inFrame) < layer.outFrame &&
          Number(peer.outFrame) > layer.inFrame
        ) {
          fail("bad-time-window", layerPath, "clips overlap on the same track");
        }
      }
    }
    // Effect ranges (checked after the structural pass).
    effects.forEach((effect, effectIndex) => {
      const effectPath = `${layerPath}.effects[${effectIndex}]`;
      const record = effect as Record<string, unknown>;
      if (record.kind === "blur") {
        assertTrackRanges(
          record.radius as SceneTrack,
          `${effectPath}.radius`,
          0,
          MOTION_SCENE_LIMITS.maxBlurRadius,
        );
      } else if (record.kind === "glow") {
        assertTrackRanges(
          record.radius as SceneTrack,
          `${effectPath}.radius`,
          0,
          MOTION_SCENE_LIMITS.maxBlurRadius,
        );
        assertTrackRanges(record.intensity as SceneTrack, `${effectPath}.intensity`, 0, 1);
      }
    });
    void source;
  });

  for (const [layerId, layer] of byId) {
    const seen = new Set<string>([layerId]);
    let current = layer.parent as string | undefined;
    while (current !== undefined) {
      if (seen.has(current)) {
        fail("parent-cycle", `${path}.layers.${layerId}.parent`, `parent cycle through ${current}`);
      }
      seen.add(current);
      current = byId.get(current)?.parent as string | undefined;
    }
  }
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail("bad-scene", "$", "Scene bytes are not valid UTF-8");
  }
}

/**
 * Parse and validate Scene bytes. The size ceiling is applied to the RAW bytes
 * BEFORE decoding or parsing, so an oversized payload is never parsed.
 */
export function parseSceneBytes(bytes: Uint8Array | string): unknown {
  const length = typeof bytes === "string" ? sceneJsonByteLength(bytes) : bytes.byteLength;
  if (length > MOTION_SCENE_LIMITS.maxSceneBytes) {
    fail(
      "scene-too-large",
      "$",
      `${length} bytes exceed the ${MOTION_SCENE_LIMITS.maxSceneBytes} byte Scene cap`,
    );
  }
  const text = typeof bytes === "string" ? bytes : decodeUtf8(bytes);
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    return fail(
      "bad-scene",
      "$",
      `invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Validate an already-parsed Scene value (used by the facade and the host). */
export function validateMotionSceneValue(input: unknown): ValidatedScene {
  const canonical = canonicalizeSceneJson(input);
  const size = sceneJsonByteLength(canonical);
  if (size > MOTION_SCENE_LIMITS.maxSceneBytes) {
    fail(
      "scene-too-large",
      "$",
      `${size} canonical bytes exceed the ${MOTION_SCENE_LIMITS.maxSceneBytes} byte Scene cap`,
    );
  }
  const scene = objectAt(input, "$", ["sceneVersion", "fps", "compositions", "nextLayerSeq"]);
  if (scene.sceneVersion !== "1") {
    fail("bad-scene", "$.sceneVersion", 'must be "1"');
  }
  if (!isInteger(scene.fps) || scene.fps < 1 || scene.fps > 240) {
    fail("unsafe-value", "$.fps", "must be an integer in [1, 240]");
  }
  if (!isInteger(scene.nextLayerSeq) || scene.nextLayerSeq < 0) {
    fail("unsafe-value", "$.nextLayerSeq", "must be a non-negative integer");
  }
  if (!isObject(scene.compositions) || !isObject(scene.compositions.main)) {
    fail("bad-scene", "$.compositions", 'must be an object containing "main"');
  }
  const counter = { total: 0 };
  for (const [compositionId, composition] of Object.entries(scene.compositions)) {
    assertId(compositionId, `$.compositions.${compositionId}`);
    validateComposition(composition, `$.compositions.${compositionId}`, counter);
  }
  return { scene: input as unknown as MotionScene, canonicalBytes: canonical };
}

/** The frozen interface: validate Scene bytes and return the canonical form. */
export function validateMotionScene(bytes: Uint8Array | string): ValidatedScene {
  return validateMotionSceneValue(parseSceneBytes(bytes));
}

/** Validate the persisted marker shape (four closed keys). */
export function validateSceneMarker(value: unknown): SceneMarker {
  const marker = objectAt(value, "$", ["kind", "sceneRef", "sceneBytes", "sceneVersion"]);
  if (marker.kind !== "scene-ref") {
    fail("bad-scene", "$.kind", 'must be "scene-ref"');
  }
  if (
    typeof marker.sceneRef !== "string" ||
    !MOTION_SCENE_SCENE_REF_PATTERN.test(marker.sceneRef)
  ) {
    fail("bad-scene", "$.sceneRef", "must match ^sha256:[0-9a-f]{64}$");
  }
  if (!isInteger(marker.sceneBytes) || marker.sceneBytes <= 0) {
    fail("bad-scene", "$.sceneBytes", "must be a positive integer");
  }
  if (marker.sceneVersion !== "1") {
    fail("bad-scene", "$.sceneVersion", 'must be "1"');
  }
  return marker as unknown as SceneMarker;
}

/** Validate the two-key reference form accepted on write. */
export function validateSceneReference(value: unknown): SceneReference {
  const reference = objectAt(value, "$", ["kind", "sceneRef"]);
  if (reference.kind !== "scene-ref") {
    fail("bad-scene", "$.kind", 'must be "scene-ref"');
  }
  if (
    typeof reference.sceneRef !== "string" ||
    !MOTION_SCENE_SCENE_REF_PATTERN.test(reference.sceneRef)
  ) {
    fail("bad-scene", "$.sceneRef", "must match ^sha256:[0-9a-f]{64}$");
  }
  return reference as unknown as SceneReference;
}

/** True when a params value looks like any Scene reference form. */
export function isSceneReferenceLike(value: unknown): boolean {
  return isObject(value) && value.kind === "scene-ref";
}

/** True when a params value is the document form. */
export function isSceneDocumentLike(value: unknown): boolean {
  return isObject(value) && typeof value.sceneVersion === "string";
}
