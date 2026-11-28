// FP52-motion-scene-evaluator §6 item 8: the frame-pure Scene evaluator.
//
// Hard rules: no module-level mutable state, no clock, no random stream, no
// network, no cross-frame cache. Every output is a pure function of
// `(scene, compId, frame, seed)`. Bezier uses a closed-form root with a residual
// check and a bisection fallback; spring is the closed-form damped step response
// (NOT Remotion `spring()`, which keeps module caches).
import { MEDIA_TICKS_PER_FRAME, mediaSourceTick } from "./media-time.js";
import {
  MotionSceneError,
  type MotionScene,
  type RenderedEffect,
  type RenderedNode,
  type RenderTree,
  type SceneKeyframe,
  type SceneLayer,
  type SceneMatrix,
  type SceneSpring,
  type SceneTrack,
  type SceneVector,
} from "./types.js";

const DEFAULT_INFLUENCE = 100 / 6;
const MAX_PARENT_DEPTH = 64;

function cubic(u: number, p0: number, p1: number, p2: number, p3: number): number {
  const inverse = 1 - u;
  return (
    inverse * inverse * inverse * p0 +
    3 * inverse * inverse * u * p1 +
    3 * inverse * u * u * p2 +
    u * u * u * p3
  );
}

function bezierX(u: number, cx1: number, cx2: number): number {
  return cubic(u, 0, cx1, cx2, 1);
}

function solveBezierBisect(x: number, cx1: number, cx2: number): number {
  let low = 0;
  let high = 1;
  for (let index = 0; index < 64; index += 1) {
    const middle = (low + high) / 2;
    if (bezierX(middle, cx1, cx2) < x) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
}

/**
 * Solve x(u) = x for the temporal Bezier with x control points (0, cx1, cx2, 1).
 * Cardano / trigonometric closed form with a repeated-root branch, residual
 * checked, falling back to bisection on a flat segment.
 */
export function solveBezierU(x: number, cx1: number, cx2: number): number {
  if (x <= 0) {
    return 0;
  }
  if (x >= 1) {
    return 1;
  }
  const a = 1 - 3 * cx2 + 3 * cx1;
  const b = 3 * cx2 - 6 * cx1;
  const c = 3 * cx1;
  let candidate: number | undefined;
  if (Math.abs(a) < 1e-12) {
    if (Math.abs(b) < 1e-12) {
      candidate = x / c;
    } else {
      const discriminant = c * c + 4 * b * x;
      if (discriminant >= 0) {
        const root = Math.sqrt(discriminant);
        const first = (-c + root) / (2 * b);
        const second = (-c - root) / (2 * b);
        candidate = first >= -1e-12 && first <= 1 + 1e-12 ? first : second;
      }
    }
  } else {
    const offset = -b / (3 * a);
    const p = (3 * a * c - b * b) / (3 * a * a);
    const q = (2 * b * b * b - 9 * a * b * c - 27 * a * a * x) / (27 * a * a * a);
    let t: number;
    if (Math.abs(p) < 1e-12) {
      t = Math.cbrt(-q);
    } else {
      const discriminant = (q / 2) * (q / 2) + (p / 3) * (p / 3) * (p / 3);
      if (discriminant > 0) {
        const root = Math.sqrt(discriminant);
        t = Math.cbrt(-q / 2 + root) + Math.cbrt(-q / 2 - root);
      } else {
        const m = 2 * Math.sqrt(-p / 3);
        const argument = Math.max(-1, Math.min(1, ((3 * q) / (2 * p)) * Math.sqrt(-3 / p)));
        const theta = Math.acos(argument) / 3;
        t = Number.NaN;
        for (let k = 0; k < 3; k += 1) {
          const rootCandidate = m * Math.cos(theta - (2 * Math.PI * k) / 3) + offset;
          if (rootCandidate >= -1e-9 && rootCandidate <= 1 + 1e-9) {
            t = rootCandidate - offset;
            break;
          }
        }
      }
    }
    candidate = t + offset;
  }
  if (
    candidate === undefined ||
    !Number.isFinite(candidate) ||
    candidate < -1e-9 ||
    candidate > 1 + 1e-9 ||
    Math.abs(bezierX(candidate, cx1, cx2) - x) > 1e-10
  ) {
    return solveBezierBisect(x, cx1, cx2);
  }
  let u = Math.min(1, Math.max(0, candidate));
  for (let index = 0; index < 3; index += 1) {
    const inverse = 1 - u;
    const derivative =
      3 * inverse * inverse * cx1 + 6 * inverse * u * (cx2 - cx1) + 3 * u * u * (1 - cx2);
    if (derivative < 1e-2) {
      break;
    }
    const next: number = u - (bezierX(u, cx1, cx2) - x) / derivative;
    if (next < 0 || next > 1) {
      break;
    }
    u = next;
  }
  return u;
}

export function bezierSegment1D(
  time: number,
  startTime: number,
  endTime: number,
  startValue: number,
  endValue: number,
  outSpeed: number,
  outInfluence: number,
  inSpeed: number,
  inInfluence: number,
): number {
  const duration = endTime - startTime;
  if (duration <= 0) {
    return startValue;
  }
  const out = outInfluence / 100;
  const incoming = inInfluence / 100;
  const u = solveBezierU((time - startTime) / duration, out, 1 - incoming);
  const y1 = startValue + outSpeed * out * duration;
  const y2 = endValue - inSpeed * incoming * duration;
  return cubic(u, startValue, y1, y2, endValue);
}

export function springProgress(seconds: number, spring: SceneSpring): number {
  if (seconds <= 0) {
    return 0;
  }
  const omega = Math.sqrt(spring.stiffness / spring.mass);
  const dampingRatio = spring.damping / (2 * Math.sqrt(spring.stiffness * spring.mass));
  if (dampingRatio < 1) {
    const damped = omega * Math.sqrt(1 - dampingRatio * dampingRatio);
    return (
      1 -
      Math.exp(-dampingRatio * omega * seconds) *
        (Math.cos(damped * seconds) +
          ((dampingRatio * omega) / damped) * Math.sin(damped * seconds))
    );
  }
  if (dampingRatio === 1) {
    return 1 - Math.exp(-omega * seconds) * (1 + omega * seconds);
  }
  const root = Math.sqrt(dampingRatio * dampingRatio - 1);
  const first = -omega * (dampingRatio - root);
  const second = -omega * (dampingRatio + root);
  return (
    1 - (second * Math.exp(first * seconds) - first * Math.exp(second * seconds)) / (second - first)
  );
}

function asArray(value: SceneVector): readonly number[] {
  return typeof value === "number" ? [value] : value;
}

function pick(value: SceneVector | undefined, dimension: number, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  if (typeof value === "number") {
    return value;
  }
  return value[dimension] ?? value[value.length - 1] ?? fallback;
}

function interpolateSegment(
  first: SceneKeyframe,
  second: SceneKeyframe,
  frame: number,
  fps: number,
): SceneVector {
  const start = asArray(first.value);
  const end = asArray(second.value);
  const startTime = first.frame / fps;
  const endTime = second.frame / fps;
  const time = frame / fps;
  const out: number[] = new Array<number>(start.length).fill(0);
  switch (first.interp) {
    case "hold":
      for (let dimension = 0; dimension < start.length; dimension += 1) {
        out[dimension] = start[dimension] ?? 0;
      }
      break;
    case "linear": {
      const progress = (frame - first.frame) / (second.frame - first.frame);
      for (let dimension = 0; dimension < start.length; dimension += 1) {
        const from = start[dimension] ?? 0;
        out[dimension] = from + ((end[dimension] ?? from) - from) * progress;
      }
      break;
    }
    case "bezier": {
      const outHandles = first.bezier ?? {};
      const inHandles = second.bezier ?? {};
      for (let dimension = 0; dimension < start.length; dimension += 1) {
        const from = start[dimension] ?? 0;
        const to = end[dimension] ?? from;
        const slope = (to - from) / (endTime - startTime);
        const outInfluence = outHandles.outInfluence ?? DEFAULT_INFLUENCE;
        const inInfluence = inHandles.inInfluence ?? DEFAULT_INFLUENCE;
        out[dimension] = bezierSegment1D(
          time,
          startTime,
          endTime,
          from,
          to,
          pick(outHandles.outSpeed, dimension, slope),
          outInfluence,
          pick(inHandles.inSpeed, dimension, slope),
          inInfluence,
        );
      }
      break;
    }
    case "spring": {
      const progress = springProgress(time - startTime, first.spring as SceneSpring);
      for (let dimension = 0; dimension < start.length; dimension += 1) {
        const from = start[dimension] ?? 0;
        out[dimension] = from + ((end[dimension] ?? from) - from) * progress;
      }
      break;
    }
  }
  return typeof first.value === "number" ? (out[0] ?? 0) : out;
}

export function evaluateTrack(track: SceneTrack, frame: number, fps: number): SceneVector {
  if (track.kind === "static") {
    return track.value;
  }
  const keys = track.keys;
  const last = keys.length - 1;
  const firstKey = keys[0];
  const lastKey = keys[last];
  if (firstKey === undefined || lastKey === undefined) {
    return 0;
  }
  if (frame <= firstKey.frame) {
    return firstKey.value;
  }
  if (frame >= lastKey.frame) {
    return lastKey.value;
  }
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    const middleKey = keys[middle];
    if (middleKey !== undefined && middleKey.frame <= frame) {
      low = middle;
    } else {
      high = middle;
    }
  }
  const left = keys[low];
  const right = keys[low + 1];
  if (left === undefined || right === undefined) {
    return firstKey.value;
  }
  return interpolateSegment(left, right, frame, fps);
}

function scalar(value: SceneVector): number {
  return typeof value === "number" ? value : (value[0] ?? 0);
}

function vector2(value: SceneVector): readonly [number, number] {
  if (typeof value === "number") {
    return [value, value];
  }
  return [value[0] ?? 0, value[1] ?? value[0] ?? 0];
}

function multiply(left: SceneMatrix, right: SceneMatrix): SceneMatrix {
  return [
    left[0] * right[0] + left[2] * right[1],
    left[1] * right[0] + left[3] * right[1],
    left[0] * right[2] + left[2] * right[3],
    left[1] * right[2] + left[3] * right[3],
    left[0] * right[4] + left[2] * right[5] + left[4],
    left[1] * right[4] + left[3] * right[5] + left[5],
  ];
}

function translate(x: number, y: number): SceneMatrix {
  return [1, 0, 0, 1, x, y];
}

function rotate(degrees: number): SceneMatrix {
  const radians = (degrees * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return [cosine, sine, -sine, cosine, 0, 0];
}

function scale(x: number, y: number): SceneMatrix {
  return [x, 0, 0, y, 0, 0];
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function resolveEffects(layer: SceneLayer, frame: number, fps: number): RenderedEffect[] {
  return layer.effects.map((effect): RenderedEffect => {
    if (effect.kind === "blur") {
      return {
        kind: "blur",
        radius: clamp(scalar(evaluateTrack(effect.radius, frame, fps)), 0, 200),
      };
    }
    if (effect.kind === "glow") {
      return {
        kind: "glow",
        radius: clamp(scalar(evaluateTrack(effect.radius, frame, fps)), 0, 200),
        intensity: clamp(scalar(evaluateTrack(effect.intensity, frame, fps)), 0, 1),
        ...(effect.color !== undefined ? { color: effect.color } : {}),
      };
    }
    return {
      kind: "drop-shadow",
      dx: effect.dx,
      dy: effect.dy,
      blur: effect.blur,
      color: effect.color,
      opacity: effect.opacity ?? 1,
    };
  });
}

function localTransform(layer: SceneLayer, frame: number, fps: number): SceneMatrix {
  const position: readonly [number, number] =
    layer.transform.position === undefined
      ? [0, 0]
      : vector2(evaluateTrack(layer.transform.position, frame, fps));
  const rotation =
    layer.transform.rotation === undefined
      ? 0
      : scalar(evaluateTrack(layer.transform.rotation, frame, fps));
  const scaleValue: readonly [number, number] =
    layer.transform.scale === undefined
      ? [1, 1]
      : vector2(evaluateTrack(layer.transform.scale, frame, fps));
  return multiply(
    multiply(translate(position[0], position[1]), rotate(rotation)),
    scale(scaleValue[0], scaleValue[1]),
  );
}

function anchorOf(layer: SceneLayer, frame: number, fps: number): readonly [number, number] {
  return layer.transform.anchor === undefined
    ? [0, 0]
    : vector2(evaluateTrack(layer.transform.anchor, frame, fps));
}

/**
 * FP52's own parent-child semantic (not claimed equal to After Effects):
 * `world(layer) = world(parent) * T(parentAnchor) * local(layer) * T(-anchor)`.
 * The child origin is the parent's anchor; the layer's own anchor is applied
 * innermost to its content.
 */
function worldMatrix(
  layer: SceneLayer,
  byId: ReadonlyMap<string, SceneLayer>,
  frame: number,
  fps: number,
  depth = 0,
): SceneMatrix {
  if (depth > MAX_PARENT_DEPTH) {
    throw new MotionSceneError("parent-cycle", `layers.${layer.layerId}`, "parent chain too deep");
  }
  const anchor = anchorOf(layer, frame, fps);
  const local = multiply(localTransform(layer, frame, fps), translate(-anchor[0], -anchor[1]));
  if (layer.parent === undefined) {
    return local;
  }
  const parent = byId.get(layer.parent);
  if (parent === undefined) {
    throw new MotionSceneError(
      "unknown-layer",
      `layers.${layer.layerId}.parent`,
      `unknown parent ${layer.parent}`,
    );
  }
  const parentAnchor = anchorOf(parent, frame, fps);
  return multiply(
    multiply(
      worldMatrix(parent, byId, frame, fps, depth + 1),
      translate(parentAnchor[0], parentAnchor[1]),
    ),
    local,
  );
}

function renderedNode(
  layer: SceneLayer,
  byId: ReadonlyMap<string, SceneLayer>,
  frame: number,
  fps: number,
  includeEffects: boolean,
): RenderedNode {
  const opacity =
    layer.transform.opacity === undefined
      ? 1
      : clamp(scalar(evaluateTrack(layer.transform.opacity, frame, fps)), 0, 1);
  const node: RenderedNode = {
    layerId: layer.layerId,
    kind: layer.kind,
    matrix: worldMatrix(layer, byId, frame, fps),
    opacity,
    effects: includeEffects ? resolveEffects(layer, frame, fps) : [],
    source:
      layer.kind === "media" && "sourceRef" in layer.source
        ? {
            ...layer.source,
            sourceFrame:
              mediaSourceTick(layer.source, frame - layer.inFrame) / MEDIA_TICKS_PER_FRAME,
          }
        : { ...(layer.source as unknown as Record<string, unknown>) },
  };
  if (layer.matte === undefined) {
    return node;
  }
  const source = byId.get(layer.matte.source);
  if (source === undefined) {
    throw new MotionSceneError(
      "unknown-layer",
      `layers.${layer.layerId}.matte.source`,
      `unknown matte source ${layer.matte.source}`,
    );
  }
  return {
    ...node,
    matte: {
      mode: layer.matte.mode,
      node: renderedNode(source, byId, frame, fps, false),
    },
  };
}

/** Frame-pure evaluation: `evaluate(scene, "main", frame, { seed })`. */
export function evaluate(
  scene: MotionScene,
  compositionId: string,
  frame: number,
  options: { readonly seed?: number } = {},
): RenderTree {
  void options.seed;
  const composition = Object.prototype.hasOwnProperty.call(scene.compositions, compositionId)
    ? scene.compositions[compositionId]
    : undefined;
  if (composition === undefined) {
    throw new MotionSceneError("bad-scene", `compositions.${compositionId}`, "unknown composition");
  }
  if (!Number.isInteger(frame) || frame < 0 || frame >= composition.durationFrames) {
    throw new MotionSceneError(
      "bad-time-window",
      "frame",
      `frame ${frame} is outside [0, ${composition.durationFrames})`,
    );
  }
  const byId = new Map(composition.layers.map((layer) => [layer.layerId, layer]));
  const matteSources = new Set<string>();
  for (const layer of composition.layers) {
    if (layer.matte !== undefined) {
      matteSources.add(layer.matte.source);
    }
  }
  const visible = (layer: SceneLayer): boolean => frame >= layer.inFrame && frame < layer.outFrame;
  const layers: RenderedNode[] = [];
  for (const layer of composition.layers) {
    if (matteSources.has(layer.layerId) || !visible(layer)) {
      continue;
    }
    if (layer.matte !== undefined) {
      const source = byId.get(layer.matte.source);
      if (source === undefined || !visible(source)) {
        continue;
      }
    }
    layers.push(renderedNode(layer, byId, frame, scene.fps, true));
  }
  layers.sort((a, b) => Number(a.source.track ?? 0) - Number(b.source.track ?? 0));
  return {
    width: composition.width,
    height: composition.height,
    frame,
    layers,
  };
}
