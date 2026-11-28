// ACR-SCENE-STUDIO-001: Pure stage interaction, hit-testing, inverse-parent drag/resize/rotate
// draft solver, smart-snap guide solver, and Bezier/Spring curve analysis (ST-10..ST-13).
import {
  evaluate,
  evaluateTrack,
  springProgress,
  type MotionScene,
  type RenderTree,
  type RenderedNode,
  type SceneBezierHandles,
  type SceneLayer,
  type SceneMatrix,
  type SceneSpring,
} from "../fp52.js";
import {
  apply,
  applyVec,
  det,
  identity,
  inverse,
  multiply,
  rotate,
  scale,
  translate,
} from "../geometry/mat2d.js";
import type { Mat2d, Vec2 } from "../geometry/mat2d.js";
import { getOwn } from "../json.js";
import type { Op } from "../ops/types.js";

export type HandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "rot";

export interface LocalBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface WorldBox {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly corners: readonly [Vec2, Vec2, Vec2, Vec2];
}

export interface HandleGeometry {
  readonly id: HandleId;
  readonly world: Vec2;
}

export interface SnapGuide {
  readonly axis: "x" | "y";
  readonly position: number;
  readonly kind: "stage-edge" | "stage-center" | "layer-edge" | "layer-center";
}

export interface SnapResult {
  readonly deltaWorld: Vec2;
  readonly guides: readonly SnapGuide[];
}

/** Approximate local bounding box for a rendered node (text geometry is an editorial approximation per EDT-11). */
export function nodeLocalBox(renderedNode: RenderedNode): LocalBox {
  if (renderedNode.kind === "shape") {
    const w = typeof renderedNode.source.w === "number" ? renderedNode.source.w : 0;
    const h = typeof renderedNode.source.h === "number" ? renderedNode.source.h : 0;
    return { x: 0, y: 0, w, h };
  }
  const text = typeof renderedNode.source.text === "string" ? renderedNode.source.text : "";
  const fontSize =
    typeof renderedNode.source.fontSize === "number" ? renderedNode.source.fontSize : 24;
  const align = renderedNode.source.align === "center" ? "center" : "left";
  const approxWidth = Math.max(fontSize * 0.6, text.length * fontSize * 0.58);
  const approxHeight = fontSize * 1.2;
  const x = align === "center" ? -approxWidth / 2 : 0;
  // SVG text in host-source uses dominantBaseline="hanging", so [0, approxHeight] matches top-left origin.
  return { x, y: 0, w: approxWidth, h: approxHeight };
}

/** Compute the 4 transformed corners and world AABB of a local box under `matrix`. */
export function computeWorldBox(local: LocalBox, matrix: SceneMatrix): WorldBox {
  const c0 = apply(matrix, [local.x, local.y]);
  const c1 = apply(matrix, [local.x + local.w, local.y]);
  const c2 = apply(matrix, [local.x + local.w, local.y + local.h]);
  const c3 = apply(matrix, [local.x, local.y + local.h]);
  const xs = [c0[0], c1[0], c2[0], c3[0]];
  const ys = [c0[1], c1[1], c2[1], c3[1]];
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    minX,
    minY,
    maxX,
    maxY,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
    corners: [c0, c1, c2, c3],
  };
}

/** Compute the 8 resize handles + 1 rotation handle in world coordinates. */
export function computeHandles(
  local: LocalBox,
  matrix: SceneMatrix,
  zoom = 1,
): readonly HandleGeometry[] {
  const safeZoom = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
  const midX = local.x + local.w / 2;
  const midY = local.y + local.h / 2;
  const topMid = apply(matrix, [midX, local.y]);
  const bottomMid = apply(matrix, [midX, local.y + local.h]);
  const upDx = topMid[0] - bottomMid[0];
  const upDy = topMid[1] - bottomMid[1];
  const upLen = Math.hypot(upDx, upDy);
  const rotOffset = 24 / safeZoom;
  const rotWorld: Vec2 =
    upLen > 1e-6
      ? [topMid[0] + (upDx / upLen) * rotOffset, topMid[1] + (upDy / upLen) * rotOffset]
      : [topMid[0], topMid[1] - rotOffset];

  return [
    { id: "nw", world: apply(matrix, [local.x, local.y]) },
    { id: "n", world: topMid },
    { id: "ne", world: apply(matrix, [local.x + local.w, local.y]) },
    { id: "e", world: apply(matrix, [local.x + local.w, midY]) },
    { id: "se", world: apply(matrix, [local.x + local.w, local.y + local.h]) },
    { id: "s", world: bottomMid },
    { id: "sw", world: apply(matrix, [local.x, local.y + local.h]) },
    { id: "w", world: apply(matrix, [local.x, midY]) },
    { id: "rot", world: rotWorld },
  ];
}

/** Hit-test handles first (screen tolerance `tolPx / zoom`), returning the matched handle ID or null. */
export function hitTestHandles(
  handles: readonly HandleGeometry[],
  worldPoint: Vec2,
  zoom = 1,
  tolScreenPx = 8,
): HandleId | null {
  const safeZoom = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
  const maxDist = tolScreenPx / safeZoom;
  for (const handle of handles) {
    if (Math.hypot(worldPoint[0] - handle.world[0], worldPoint[1] - handle.world[1]) <= maxDist) {
      return handle.id;
    }
  }
  return null;
}

export interface HitTestOptions {
  readonly zoom?: number;
  readonly tolScreenPx?: number;
  readonly hiddenLayerIds?: ReadonlySet<string>;
  readonly lockedLayerIds?: ReadonlySet<string>;
}

/**
 * Top-down z-order hit-test over a `RenderTree` (ST-11).
 * Uses cheap world AABB rejection followed by inverse-matrix local-box testing with
 * screen-consistent tolerance (`tolScreenPx / zoom / axisScale`). Skips opacity-0,
 * hidden, and locked layers.
 */
export function hitTestRenderTree(
  tree: RenderTree,
  worldPoint: Vec2,
  options: HitTestOptions = {},
): string | null {
  const zoom = options.zoom !== undefined && options.zoom > 0 ? options.zoom : 1;
  const tolScreen = options.tolScreenPx ?? 4;
  const worldPad = tolScreen / zoom;

  for (let i = tree.layers.length - 1; i >= 0; i -= 1) {
    const node = tree.layers[i]!;
    if (node.opacity <= 0) {
      continue;
    }
    if (options.hiddenLayerIds?.has(node.layerId) || options.lockedLayerIds?.has(node.layerId)) {
      continue;
    }
    const local = nodeLocalBox(node);
    const aabb = computeWorldBox(local, node.matrix);
    if (
      worldPoint[0] < aabb.minX - worldPad ||
      worldPoint[0] > aabb.maxX + worldPad ||
      worldPoint[1] < aabb.minY - worldPad ||
      worldPoint[1] > aabb.maxY + worldPad
    ) {
      continue;
    }
    const inv = inverse(node.matrix);
    if (inv === null) {
      continue;
    }
    const localPt = apply(inv, worldPoint);
    const sx = Math.max(1e-6, Math.hypot(node.matrix[0], node.matrix[1]));
    const sy = Math.max(1e-6, Math.hypot(node.matrix[2], node.matrix[3]));
    const padX = worldPad / sx;
    const padY = worldPad / sy;
    if (
      localPt[0] >= local.x - padX &&
      localPt[0] <= local.x + local.w + padX &&
      localPt[1] >= local.y - padY &&
      localPt[1] <= local.y + local.h + padY
    ) {
      return node.layerId;
    }
  }
  return null;
}

/** Smart-snap solver (ST-11): snaps a candidate world AABB against stage bounds/center and non-selected layers. */
export function solveSmartSnap(
  tree: RenderTree,
  movingBox: WorldBox,
  rawDeltaWorld: Vec2,
  excludedLayerIds: ReadonlySet<string>,
  zoom = 1,
  tolScreenPx = 8,
): SnapResult {
  const safeZoom = zoom > 0 && Number.isFinite(zoom) ? zoom : 1;
  const tol = tolScreenPx / safeZoom;

  const xTargets: { pos: number; kind: SnapGuide["kind"] }[] = [
    { pos: 0, kind: "stage-edge" },
    { pos: tree.width / 2, kind: "stage-center" },
    { pos: tree.width, kind: "stage-edge" },
  ];
  const yTargets: { pos: number; kind: SnapGuide["kind"] }[] = [
    { pos: 0, kind: "stage-edge" },
    { pos: tree.height / 2, kind: "stage-center" },
    { pos: tree.height, kind: "stage-edge" },
  ];

  for (const node of tree.layers) {
    if (excludedLayerIds.has(node.layerId) || node.opacity <= 0) {
      continue;
    }
    const box = computeWorldBox(nodeLocalBox(node), node.matrix);
    xTargets.push(
      { pos: box.minX, kind: "layer-edge" },
      { pos: box.centerX, kind: "layer-center" },
      { pos: box.maxX, kind: "layer-edge" },
    );
    yTargets.push(
      { pos: box.minY, kind: "layer-edge" },
      { pos: box.centerY, kind: "layer-center" },
      { pos: box.maxY, kind: "layer-edge" },
    );
  }

  const candMinX = movingBox.minX + rawDeltaWorld[0];
  const candCenterX = movingBox.centerX + rawDeltaWorld[0];
  const candMaxX = movingBox.maxX + rawDeltaWorld[0];
  const candMinY = movingBox.minY + rawDeltaWorld[1];
  const candCenterY = movingBox.centerY + rawDeltaWorld[1];
  const candMaxY = movingBox.maxY + rawDeltaWorld[1];

  let bestDx = 0;
  let bestDistX = tol + 1;
  let bestGuideX: SnapGuide | null = null;
  for (const probe of [candMinX, candCenterX, candMaxX]) {
    for (const target of xTargets) {
      const diff = target.pos - probe;
      const dist = Math.abs(diff);
      if (dist <= tol && dist < bestDistX) {
        bestDistX = dist;
        bestDx = diff;
        bestGuideX = { axis: "x", position: target.pos, kind: target.kind };
      }
    }
  }

  let bestDy = 0;
  let bestDistY = tol + 1;
  let bestGuideY: SnapGuide | null = null;
  for (const probe of [candMinY, candCenterY, candMaxY]) {
    for (const target of yTargets) {
      const diff = target.pos - probe;
      const dist = Math.abs(diff);
      if (dist <= tol && dist < bestDistY) {
        bestDistY = dist;
        bestDy = diff;
        bestGuideY = { axis: "y", position: target.pos, kind: target.kind };
      }
    }
  }

  const guides: SnapGuide[] = [];
  if (bestGuideX !== null) {
    guides.push(bestGuideX);
  }
  if (bestGuideY !== null) {
    guides.push(bestGuideY);
  }
  return {
    deltaWorld: [rawDeltaWorld[0] + bestDx, rawDeltaWorld[1] + bestDy],
    guides,
  };
}

function evalVec2OrDefault(
  track: SceneLayer["transform"]["position"],
  frame: number,
  fps: number,
  fallback: Vec2,
): Vec2 {
  if (track === undefined) {
    return fallback;
  }
  const v = evaluateTrack(track, frame, fps);
  if (typeof v === "number") {
    return [v, v];
  }
  return [v[0] ?? fallback[0], v[1] ?? v[0] ?? fallback[1]];
}

function evalScalarOrDefault(
  track: SceneLayer["transform"]["rotation"],
  frame: number,
  fps: number,
  fallback: number,
): number {
  if (track === undefined) {
    return fallback;
  }
  const v = evaluateTrack(track, frame, fps);
  return typeof v === "number" ? v : (v[0] ?? fallback);
}

/**
 * Compute the parent frame matrix `P = world(parent) * T(parentAnchor)` that maps
 * a layer's `position` into world coordinates per FP52's parent-child semantic.
 */
export function computeParentSpaceMatrix(
  scene: MotionScene,
  compId: string,
  layerId: string,
  frame: number,
): Mat2d | null {
  const comp = getOwn(scene.compositions as Record<string, unknown>, compId) as
    MotionScene["compositions"]["main"] | undefined;
  if (comp === undefined) {
    return null;
  }
  const byId = new Map(comp.layers.map((l) => [l.layerId, l]));
  const target = byId.get(layerId);
  if (target === undefined) {
    return null;
  }
  if (target.parent === undefined) {
    return identity;
  }

  const buildWorld = (layer: SceneLayer, depth: number): Mat2d | null => {
    if (depth > 32) {
      return null;
    }
    const pos = evalVec2OrDefault(layer.transform.position, frame, scene.fps, [0, 0]);
    const rotDeg = evalScalarOrDefault(layer.transform.rotation, frame, scene.fps, 0);
    const scl = evalVec2OrDefault(layer.transform.scale, frame, scene.fps, [1, 1]);
    const anchor = evalVec2OrDefault(layer.transform.anchor, frame, scene.fps, [0, 0]);
    const local = multiply(
      multiply(
        multiply(translate(pos[0], pos[1]), rotate((rotDeg * Math.PI) / 180)),
        scale(scl[0], scl[1]),
      ),
      translate(-anchor[0], -anchor[1]),
    );
    if (layer.parent === undefined) {
      return local;
    }
    const p = byId.get(layer.parent);
    if (p === undefined) {
      return null;
    }
    const pWorld = buildWorld(p, depth + 1);
    if (pWorld === null) {
      return null;
    }
    const pAnchor = evalVec2OrDefault(p.transform.anchor, frame, scene.fps, [0, 0]);
    return multiply(multiply(pWorld, translate(pAnchor[0], pAnchor[1])), local);
  };

  const parent = byId.get(target.parent);
  if (parent === undefined) {
    return null;
  }
  const parentWorld = buildWorld(parent, 0);
  if (parentWorld === null) {
    return null;
  }
  const parentAnchor = evalVec2OrDefault(parent.transform.anchor, frame, scene.fps, [0, 0]);
  return multiply(parentWorld, translate(parentAnchor[0], parentAnchor[1]));
}

function buildTransformWriteOp(
  compId: string,
  layer: SceneLayer,
  prop: "position" | "scale" | "rotation",
  frame: number,
  nextValue: number | readonly [number, number],
): Op {
  const track = layer.transform[prop];
  if (track !== undefined && track.kind === "keyframes") {
    const existing = track.keys.find((k) => k.frame === frame);
    if (existing !== undefined) {
      return {
        t: "key.set",
        comp: compId,
        layerId: layer.layerId,
        prop,
        keyId: existing.keyId,
        field: "value",
        to: nextValue,
      };
    }
    let idx = track.keys.length + 1;
    const used = new Set(track.keys.map((k) => k.keyId));
    while (used.has(`k${idx}`)) {
      idx += 1;
    }
    return {
      t: "key.add",
      comp: compId,
      layerId: layer.layerId,
      prop,
      key: {
        keyId: `k${idx}`,
        frame,
        value: nextValue,
        interp: "linear",
      },
    };
  }
  return {
    t: "track.setStatic",
    comp: compId,
    layerId: layer.layerId,
    prop,
    value: nextValue,
  };
}

export type DraftSolveResult =
  | { readonly ok: true; readonly ops: readonly Op[]; readonly guides: readonly SnapGuide[] }
  | { readonly ok: false; readonly reason: "singular-parent" | "unknown-layer" };

/**
 * Pure translation draft solver (ST-10): always derives from the gesture-start `baseScene`
 * snapshot and `worldDelta` (never incrementally), mapping through `P⁻¹` into parent-local
 * space and snapping when requested.
 */
export function solveTranslateDraft(
  baseScene: MotionScene,
  compId: string,
  layerId: string,
  frame: number,
  rawWorldDelta: Vec2,
  options: { readonly snap?: boolean; readonly zoom?: number } = {},
): DraftSolveResult {
  const comp = getOwn(baseScene.compositions as Record<string, unknown>, compId) as
    MotionScene["compositions"]["main"] | undefined;
  const layer = comp?.layers.find((l) => l.layerId === layerId);
  if (comp === undefined || layer === undefined) {
    return { ok: false, reason: "unknown-layer" };
  }
  const parentMat = computeParentSpaceMatrix(baseScene, compId, layerId, frame);
  if (parentMat === null) {
    return { ok: false, reason: "singular-parent" };
  }
  const parentInv = inverse(parentMat);
  if (parentInv === null) {
    return { ok: false, reason: "singular-parent" };
  }

  let effectiveWorldDelta = rawWorldDelta;
  let guides: readonly SnapGuide[] = [];
  if (options.snap === true) {
    const tree = evaluate(baseScene, compId, frame);
    const node = tree.layers.find((n) => n.layerId === layerId);
    if (node !== undefined) {
      const box = computeWorldBox(nodeLocalBox(node), node.matrix);
      const snapped = solveSmartSnap(
        tree,
        box,
        rawWorldDelta,
        new Set([layerId]),
        options.zoom ?? 1,
      );
      effectiveWorldDelta = snapped.deltaWorld;
      guides = snapped.guides;
    }
  }

  const localDelta = applyVec(parentInv, effectiveWorldDelta);
  if (Math.abs(localDelta[0]) <= 1e-9 && Math.abs(localDelta[1]) <= 1e-9) {
    return { ok: true, ops: [], guides };
  }
  const startPos = evalVec2OrDefault(layer.transform.position, frame, baseScene.fps, [0, 0]);
  const nextPos: readonly [number, number] = [
    Math.round((startPos[0] + localDelta[0]) * 1000) / 1000,
    Math.round((startPos[1] + localDelta[1]) * 1000) / 1000,
  ];
  return {
    ok: true,
    ops: [buildTransformWriteOp(compId, layer, "position", frame, nextPos)],
    guides,
  };
}

/** Pure rotation draft solver (ST-10): computes `atan2` delta around pivot, flipped by `sign(det P)`, with optional Shift 15° snap. */
export function solveRotateDraft(
  baseScene: MotionScene,
  compId: string,
  layerId: string,
  frame: number,
  startPointerWorld: Vec2,
  currentPointerWorld: Vec2,
  options: { readonly snap15Deg?: boolean } = {},
): DraftSolveResult {
  const comp = getOwn(baseScene.compositions as Record<string, unknown>, compId) as
    MotionScene["compositions"]["main"] | undefined;
  const layer = comp?.layers.find((l) => l.layerId === layerId);
  if (comp === undefined || layer === undefined) {
    return { ok: false, reason: "unknown-layer" };
  }
  const parentMat = computeParentSpaceMatrix(baseScene, compId, layerId, frame);
  if (parentMat === null || inverse(parentMat) === null) {
    return { ok: false, reason: "singular-parent" };
  }
  const tree = evaluate(baseScene, compId, frame);
  const node = tree.layers.find((n) => n.layerId === layerId);
  const anchor = evalVec2OrDefault(layer.transform.anchor, frame, baseScene.fps, [0, 0]);
  const pivotWorld: Vec2 =
    node !== undefined
      ? apply(node.matrix, anchor)
      : apply(parentMat, evalVec2OrDefault(layer.transform.position, frame, baseScene.fps, [0, 0]));

  const a0 = Math.atan2(startPointerWorld[1] - pivotWorld[1], startPointerWorld[0] - pivotWorld[0]);
  const a1 = Math.atan2(
    currentPointerWorld[1] - pivotWorld[1],
    currentPointerWorld[0] - pivotWorld[0],
  );
  let deltaRad = a1 - a0;
  while (deltaRad > Math.PI) deltaRad -= 2 * Math.PI;
  while (deltaRad < -Math.PI) deltaRad += 2 * Math.PI;
  const sign = det(parentMat) < 0 ? -1 : 1;
  const startRot = evalScalarOrDefault(layer.transform.rotation, frame, baseScene.fps, 0);
  let nextDeg = startRot + ((deltaRad * 180) / Math.PI) * sign;
  if (options.snap15Deg === true) {
    nextDeg = Math.round(nextDeg / 15) * 15;
  }
  nextDeg = Math.round(nextDeg * 1000) / 1000;
  if (Math.abs(nextDeg - startRot) <= 1e-9) {
    return { ok: true, ops: [], guides: [] };
  }
  return {
    ok: true,
    ops: [buildTransformWriteOp(compId, layer, "rotation", frame, nextDeg)],
    guides: [],
  };
}

/** Pure scale/resize handle draft solver (ST-10): scales around the layer's anchor in local space. */
export function solveScaleDraft(
  baseScene: MotionScene,
  compId: string,
  layerId: string,
  frame: number,
  handle: Exclude<HandleId, "rot">,
  startPointerWorld: Vec2,
  currentPointerWorld: Vec2,
): DraftSolveResult {
  const comp = getOwn(baseScene.compositions as Record<string, unknown>, compId) as
    MotionScene["compositions"]["main"] | undefined;
  const layer = comp?.layers.find((l) => l.layerId === layerId);
  if (comp === undefined || layer === undefined) {
    return { ok: false, reason: "unknown-layer" };
  }
  const tree = evaluate(baseScene, compId, frame);
  const node = tree.layers.find((n) => n.layerId === layerId);
  if (node === undefined) {
    return { ok: false, reason: "unknown-layer" };
  }
  const nodeInv = inverse(node.matrix);
  if (nodeInv === null) {
    return { ok: false, reason: "singular-parent" };
  }
  const localBox = nodeLocalBox(node);
  const p0 = apply(nodeInv, startPointerWorld);
  const p1 = apply(nodeInv, currentPointerWorld);
  const dx = p1[0] - p0[0];
  const dy = p1[1] - p0[1];

  const startScale = evalVec2OrDefault(layer.transform.scale, frame, baseScene.fps, [1, 1]);
  const baseW = Math.max(1, localBox.w);
  const baseH = Math.max(1, localBox.h);

  let factorX = 1;
  let factorY = 1;
  if (handle.includes("e")) factorX = Math.max(0.05, (baseW + dx) / baseW);
  if (handle.includes("w")) factorX = Math.max(0.05, (baseW - dx) / baseW);
  if (handle.includes("s")) factorY = Math.max(0.05, (baseH + dy) / baseH);
  if (handle.includes("n")) factorY = Math.max(0.05, (baseH - dy) / baseH);

  const nextScale: readonly [number, number] = [
    Math.round(startScale[0] * factorX * 1000) / 1000,
    Math.round(startScale[1] * factorY * 1000) / 1000,
  ];
  if (
    Math.abs(nextScale[0] - startScale[0]) <= 1e-9 &&
    Math.abs(nextScale[1] - startScale[1]) <= 1e-9
  ) {
    return { ok: true, ops: [], guides: [] };
  }
  return {
    ok: true,
    ops: [buildTransformWriteOp(compId, layer, "scale", frame, nextScale)],
    guides: [],
  };
}

// ---- ST-13 Easing Handles & Spring Discontinuity Analysis -------------------------

export interface UnitBezierControlPoints {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly flatSpan: boolean;
}

/**
 * Convert FP52 `SceneBezierHandles` (`outSpeed/outInfluence/inSpeed/inInfluence`) into
 * normalized unit-square control points `(x1, y1, x2, y2)` matching `bezierSegment1D`.
 * Never divides by zero when `startValue === endValue` (`flatSpan: true`).
 */
export function bezierHandlesToUnitControls(
  handles: SceneBezierHandles | undefined,
  inHandles: SceneBezierHandles | undefined,
  durationSec: number,
  startValue: number,
  endValue: number,
): UnitBezierControlPoints {
  const safeDur = Math.max(1e-6, durationSec);
  const span = endValue - startValue;
  const flatSpan = Math.abs(span) <= 1e-9;
  const defaultSlope = span / safeDur;

  const outInf = Math.min(100, Math.max(0.01, handles?.outInfluence ?? 33.3333)) / 100;
  const inInf = Math.min(100, Math.max(0.01, inHandles?.inInfluence ?? 33.3333)) / 100;
  const outSpdRaw = handles?.outSpeed;
  const inSpdRaw = inHandles?.inSpeed;
  const outSpd = typeof outSpdRaw === "number" ? outSpdRaw : (outSpdRaw?.[0] ?? defaultSlope);
  const inSpd = typeof inSpdRaw === "number" ? inSpdRaw : (inSpdRaw?.[0] ?? defaultSlope);

  if (flatSpan) {
    // Absolute velocity mode on flat spans: never divide by zero.
    return {
      x1: outInf,
      y1: outSpd * outInf * safeDur,
      x2: 1 - inInf,
      y2: -inSpd * inInf * safeDur,
      flatSpan: true,
    };
  }
  return {
    x1: outInf,
    y1: (outSpd * outInf * safeDur) / span,
    x2: 1 - inInf,
    y2: 1 - (inSpd * inInf * safeDur) / span,
    flatSpan: false,
  };
}

/** Inverse of `bezierHandlesToUnitControls`: convert unit-square `(x1, y1, x2, y2)` back to FP52 speed/influence. */
export function unitControlsToBezierHandles(
  ctrl: { readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number },
  durationSec: number,
  startValue: number,
  endValue: number,
): { readonly out: SceneBezierHandles; readonly incoming: SceneBezierHandles } {
  const safeDur = Math.max(1e-6, durationSec);
  const span = endValue - startValue;
  const flatSpan = Math.abs(span) <= 1e-9;
  const x1 = Math.min(1, Math.max(0.0001, ctrl.x1));
  const inFrac = Math.min(1, Math.max(0.0001, 1 - ctrl.x2));

  const outSpeed = flatSpan ? ctrl.y1 / (x1 * safeDur) : (ctrl.y1 * span) / (x1 * safeDur);
  const inSpeed = flatSpan
    ? -ctrl.y2 / (inFrac * safeDur)
    : ((1 - ctrl.y2) * span) / (inFrac * safeDur);

  return {
    out: {
      outInfluence: Math.round(x1 * 100 * 1e6) / 1e6,
      outSpeed: Number.isFinite(outSpeed) ? outSpeed : 0,
    },
    incoming: {
      inInfluence: Math.round(inFrac * 100 * 1e6) / 1e6,
      inSpeed: Number.isFinite(inSpeed) ? inSpeed : 0,
    },
  };
}

export interface SpringSegmentDiagnostic {
  readonly dampingRatio: number;
  readonly endProgress: number;
  readonly residual: number;
  readonly settledFramesApprox: number;
  readonly hasDiscontinuityWarning: boolean;
}

/**
 * Analyze a spring keyframe segment (`ST-13`) using FP52's authoritative `springProgress`.
 * Flags `hasDiscontinuityWarning = true` when `|springProgress(durationSec) - 1| > 0.01`.
 */
export function analyzeSpringSegment(
  spring: SceneSpring,
  durationFrames: number,
  fps: number,
  warningThreshold = 0.01,
): SpringSegmentDiagnostic {
  const safeFps = Math.max(1, fps);
  const durationSec = Math.max(0, durationFrames) / safeFps;
  const omega0 = Math.sqrt(spring.stiffness / spring.mass);
  const zeta = spring.damping / (2 * Math.sqrt(spring.stiffness * spring.mass));
  const endProgress = springProgress(durationSec, spring);
  const residual = Math.abs(endProgress - 1);

  const settleSec =
    zeta >= 1
      ? 6 / Math.max(1e-3, omega0)
      : Math.log(1 / Math.max(1e-4, warningThreshold)) / Math.max(1e-3, zeta * omega0);

  return {
    dampingRatio: Math.round(zeta * 1000) / 1000,
    endProgress,
    residual,
    settledFramesApprox: Math.ceil(settleSec * safeFps),
    hasDiscontinuityWarning: residual > warningThreshold,
  };
}
