// M3-01 Blender Cycles Renderer — the unified `CinematicCameraRig` contract.
//
// Sources of truth:
//   - docs/construction/VM-ECOSYSTEM-V2/M3-01-renderer-blender.md §1 item 1.
//   - packages/core/src/renderer-adapter/contract.ts (the `RendererAdapter` the
//     rig feeds its per-frame pose into).
//
// Two pure functions carry the whole camera craft:
//   - {@link evaluateCinematicCamera} is `pose = f(frame, durationInFrames)` and
//     deliberately holds NO state: evaluating frame 12 before or after frame 0
//     yields the same doubles, which is what makes random-seek determinism real.
//   - {@link projectCinematicCameraTo25D} maps that pose onto a CSS 2.5D
//     perspective transform so DOM/SVG layers parallax in step with the 3D
//     camera instead of drifting.
//
// Coordinates use Blender's right-handed world: +X right, +Y away from the
// default view, +Z up. A camera looks down its local -Z axis.

import { BlenderRendererError } from "./errors.js";

/** A world-space point/direction. */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Supported deterministic camera trajectories. */
export const CAMERA_TRAJECTORIES = [
  "static",
  "dolly",
  "truck",
  "pedestal",
  "crane",
  "orbit",
  "rackFocus",
] as const;

/** Compile-time union derived from {@link CAMERA_TRAJECTORIES}. */
export type CameraTrajectory = (typeof CAMERA_TRAJECTORIES)[number];

/** Supported deterministic easing curves. */
export const CAMERA_EASINGS = ["linear", "ease-in-out", "out-expo", "spring-smooth"] as const;

/** Compile-time union derived from {@link CAMERA_EASINGS}. */
export type CameraEasing = (typeof CAMERA_EASINGS)[number];

/** Depth-of-field settings as supplied by a caller (all knobs optional). */
export interface CinematicCameraDofInput {
  /** Whether Cycles should render depth of field. Defaults to `false`. */
  readonly enabled?: boolean;
  /** Physical aperture; 0.7–22. Defaults to 2.8. */
  readonly fStop?: number;
  /** Explicit focus distance in metres (world units). */
  readonly focusDistance?: number;
  /** Focus on this world-space point instead of an explicit distance. */
  readonly focusTarget?: Vec3;
}

/** Normalized depth-of-field settings. */
export interface CinematicCameraDof {
  readonly enabled: boolean;
  readonly fStop: number;
  readonly focusDistance?: number;
  readonly focusTarget?: Vec3;
}

/** Motion-blur settings as supplied by a caller. */
export interface CinematicCameraMotionBlurInput {
  readonly enabled?: boolean;
  /** Shutter fraction of a frame; 0–1. Defaults to 0.5. */
  readonly shutter?: number;
}

/** Normalized motion-blur settings. */
export interface CinematicCameraMotionBlur {
  readonly enabled: boolean;
  readonly shutter: number;
}

/** A camera rig as supplied by a caller; optional knobs fall back to defaults. */
export interface CinematicCameraRigInput {
  /** Physical focal length in millimetres, 14–200. */
  readonly focalLengthMm: number;
  /** Sensor width in millimetres, 10–70. Defaults to 36 (full frame). */
  readonly sensorWidthMm?: number;
  readonly dof?: CinematicCameraDofInput;
  readonly motionBlur?: CinematicCameraMotionBlurInput;
  readonly trajectory: CameraTrajectory;
  /** Defaults to `ease-in-out`. */
  readonly easing?: CameraEasing;
  readonly startPosition: Vec3;
  readonly target: Vec3;
  /** World units travelled by dolly/truck/pedestal/crane; defaults to 2. */
  readonly travelDistance?: number;
  /** Degrees orbited by the `orbit` trajectory; defaults to 45. */
  readonly orbitDegrees?: number;
}

/** A fully validated camera rig with every knob resolved. */
export interface CinematicCameraRig {
  readonly focalLengthMm: number;
  readonly sensorWidthMm: number;
  readonly dof: CinematicCameraDof;
  readonly motionBlur: CinematicCameraMotionBlur;
  readonly trajectory: CameraTrajectory;
  readonly easing: CameraEasing;
  readonly startPosition: Vec3;
  readonly target: Vec3;
  readonly travelDistance: number;
  readonly orbitDegrees: number;
}

/** Default sensor width (35 mm full-frame still photography). */
export const DEFAULT_SENSOR_WIDTH_MM = 36;
/** Default aperture. */
export const DEFAULT_F_STOP = 2.8;
/** Default dolly/truck distance in world units. */
export const DEFAULT_TRAVEL_DISTANCE = 2;
/** Default orbit sweep in degrees. */
export const DEFAULT_ORBIT_DEGREES = 45;

/** The deterministic per-frame camera pose handed to the Blender bridge. */
export interface EvaluatedCameraPose {
  readonly position: Vec3;
  readonly target: Vec3;
  readonly focalLengthMm: number;
  readonly sensorWidthMm: number;
  readonly fStop: number;
  readonly focusDistance: number;
  readonly rollDeg: number;
  /** True when depth of field should be enabled for this frame. */
  readonly dofEnabled: boolean;
}

const WORLD_UP: Vec3 = { x: 0, y: 0, z: 1 };
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function invalidCamera(message: string): never {
  throw new BlenderRendererError("BLENDER_INVALID_CAMERA", message);
}

function invalidInput(message: string): never {
  throw new BlenderRendererError("BLENDER_INVALID_INPUT", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireFinite(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    invalidCamera(`${label} must be a finite number, received ${String(value)}`);
  }
  return value;
}

function requireInRange(value: unknown, label: string, min: number, max: number): number {
  const numeric = requireFinite(value, label);
  if (numeric < min || numeric > max) {
    invalidCamera(`${label} must be within [${min}, ${max}], received ${numeric}`);
  }
  return numeric;
}

function readVec3(value: unknown, label: string): Vec3 {
  if (!isRecord(value)) {
    invalidCamera(`${label} must be an object with finite x/y/z`);
  }
  return {
    x: requireFinite(value.x, `${label}.x`),
    y: requireFinite(value.y, `${label}.y`),
    z: requireFinite(value.z, `${label}.z`),
  };
}

function readEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
  fallback?: T,
): T {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    invalidCamera(`${label} must be one of ${allowed.join(", ")}, received ${String(value)}`);
  }
  return value as T;
}

/**
 * Validate and normalize a camera rig.
 *
 * Applies the documented defaults (`sensorWidthMm = 36`, `easing = ease-in-out`,
 * `travelDistance = 2`, `orbitDegrees = 45`, `fStop = 2.8`, shutter `0.5`) and
 * fails closed with `BLENDER_INVALID_CAMERA` on any out-of-range or malformed
 * value.
 */
export function validateCinematicCameraRig(input: unknown): CinematicCameraRig {
  if (!isRecord(input)) {
    invalidCamera("camera rig must be an object");
  }

  const focalLengthMm = requireInRange(input.focalLengthMm, "focalLengthMm", 14, 200);
  const sensorWidthMm =
    input.sensorWidthMm === undefined
      ? DEFAULT_SENSOR_WIDTH_MM
      : requireInRange(input.sensorWidthMm, "sensorWidthMm", 10, 70);
  const trajectory = readEnum(input.trajectory, CAMERA_TRAJECTORIES, "trajectory");
  const easing = readEnum(input.easing, CAMERA_EASINGS, "easing", "ease-in-out");
  const startPosition = readVec3(input.startPosition, "startPosition");
  const target = readVec3(input.target, "target");
  const travelDistance =
    input.travelDistance === undefined
      ? DEFAULT_TRAVEL_DISTANCE
      : requireInRange(input.travelDistance, "travelDistance", 0, 1_000);
  const orbitDegrees =
    input.orbitDegrees === undefined
      ? DEFAULT_ORBIT_DEGREES
      : requireInRange(input.orbitDegrees, "orbitDegrees", -3_600, 3_600);

  const dofInput = input.dof === undefined ? {} : input.dof;
  if (!isRecord(dofInput)) {
    invalidCamera("dof must be an object");
  }
  const dofEnabled = dofInput.enabled === undefined ? false : dofInput.enabled;
  if (typeof dofEnabled !== "boolean") {
    invalidCamera("dof.enabled must be a boolean");
  }
  const fStop =
    dofInput.fStop === undefined
      ? DEFAULT_F_STOP
      : requireInRange(dofInput.fStop, "dof.fStop", 0.7, 22);
  const focusDistance =
    dofInput.focusDistance === undefined
      ? undefined
      : requireInRange(dofInput.focusDistance, "dof.focusDistance", 0.001, 1_000_000);
  const focusTarget =
    dofInput.focusTarget === undefined
      ? undefined
      : readVec3(dofInput.focusTarget, "dof.focusTarget");

  const blurInput = input.motionBlur === undefined ? {} : input.motionBlur;
  if (!isRecord(blurInput)) {
    invalidCamera("motionBlur must be an object");
  }
  const blurEnabled = blurInput.enabled === undefined ? false : blurInput.enabled;
  if (typeof blurEnabled !== "boolean") {
    invalidCamera("motionBlur.enabled must be a boolean");
  }
  const shutter =
    blurInput.shutter === undefined
      ? 0.5
      : requireInRange(blurInput.shutter, "motionBlur.shutter", 0, 1);

  return {
    focalLengthMm,
    sensorWidthMm,
    dof: {
      enabled: dofEnabled,
      fStop,
      ...(focusDistance === undefined ? {} : { focusDistance }),
      ...(focusTarget === undefined ? {} : { focusTarget }),
    },
    motionBlur: { enabled: blurEnabled, shutter },
    trajectory,
    easing,
    startPosition,
    target,
    travelDistance,
    orbitDegrees,
  };
}

function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function scale(a: Vec3, factor: number): Vec3 {
  return { x: a.x * factor, y: a.y * factor, z: a.z * factor };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function length(a: Vec3): number {
  return Math.sqrt(dot(a, a));
}

function normalize(a: Vec3, fallback: Vec3): Vec3 {
  const magnitude = length(a);
  if (magnitude <= 1e-12) return fallback;
  return scale(a, 1 / magnitude);
}

function distance(a: Vec3, b: Vec3): number {
  return length(sub(a, b));
}

function rotateAroundZ(point: Vec3, radians: number): Vec3 {
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return {
    x: point.x * cosine - point.y * sine,
    y: point.x * sine + point.y * cosine,
    z: point.z,
  };
}

function lerp(from: number, to: number, progress: number): number {
  return from + (to - from) * progress;
}

/**
 * Apply a named easing curve to a normalized progress in `[0, 1]`.
 *
 * `spring-smooth` is a critically damped spring normalized so `f(0) = 0` and
 * `f(1) = 1` exactly; the remaining curves are the standard closed forms.
 */
export function applyCameraEasing(easing: CameraEasing, progress: number): number {
  const clamped = Math.min(1, Math.max(0, progress));
  switch (easing) {
    case "linear":
      return clamped;
    case "ease-in-out":
      return clamped * clamped * (3 - 2 * clamped);
    case "out-expo":
      return clamped >= 1 ? 1 : 1 - Math.pow(2, -10 * clamped);
    case "spring-smooth": {
      if (clamped <= 0) return 0;
      if (clamped >= 1) return 1;
      const damping = 6;
      const raw = (value: number): number => 1 - Math.exp(-damping * value) * (1 + damping * value);
      const maximum = raw(1);
      return maximum <= 0 ? clamped : raw(clamped) / maximum;
    }
    default: {
      const exhaustive: never = easing;
      return exhaustive;
    }
  }
}

function resolveFocusDistance(rig: CinematicCameraRig, position: Vec3): number {
  const target = rig.dof.focusTarget;
  if (target !== undefined) {
    return Math.max(distance(position, target), 1e-3);
  }
  if (rig.dof.focusDistance !== undefined) {
    return rig.dof.focusDistance;
  }
  return Math.max(distance(position, rig.target), 1e-3);
}

/**
 * Evaluate the camera for one frame.
 *
 * Returns a pure function of `(rig, frame, durationInFrames)` — no wall clock,
 * no randomness, no accumulated state — so any frame order produces identical
 * poses and therefore identical renders.
 *
 * @throws {BlenderRendererError} `BLENDER_INVALID_CAMERA` for an invalid rig and
 *   `BLENDER_INVALID_INPUT` for an invalid frame / duration.
 */
export function evaluateCinematicCamera(
  rig: CinematicCameraRigInput | CinematicCameraRig,
  frame: number,
  durationInFrames: number,
): EvaluatedCameraPose {
  const normalized = validateCinematicCameraRig(rig);
  if (!Number.isInteger(durationInFrames) || durationInFrames < 1) {
    invalidInput(
      `durationInFrames must be a positive integer, received ${String(durationInFrames)}`,
    );
  }
  if (!Number.isInteger(frame) || frame < 0 || frame >= durationInFrames) {
    invalidInput(`frame ${String(frame)} is outside [0, ${durationInFrames})`);
  }

  const progress =
    durationInFrames <= 1
      ? 0
      : applyCameraEasing(normalized.easing, frame / (durationInFrames - 1));

  const forward = normalize(sub(normalized.target, normalized.startPosition), {
    x: 0,
    y: 0,
    z: -1,
  });
  const right = normalize(cross(forward, WORLD_UP), { x: 1, y: 0, z: 0 });

  let position: Vec3 = normalized.startPosition;
  let focusDistance: number;

  switch (normalized.trajectory) {
    case "static":
      position = normalized.startPosition;
      focusDistance = resolveFocusDistance(normalized, position);
      break;
    case "dolly":
      position = add(
        normalized.startPosition,
        scale(forward, normalized.travelDistance * progress),
      );
      focusDistance = resolveFocusDistance(normalized, position);
      break;
    case "truck":
      position = add(normalized.startPosition, scale(right, normalized.travelDistance * progress));
      focusDistance = resolveFocusDistance(normalized, position);
      break;
    case "pedestal":
      position = add(
        normalized.startPosition,
        scale(WORLD_UP, normalized.travelDistance * progress),
      );
      focusDistance = resolveFocusDistance(normalized, position);
      break;
    case "crane":
      position = add(
        add(normalized.startPosition, scale(WORLD_UP, normalized.travelDistance * progress)),
        scale(forward, normalized.travelDistance * 0.5 * progress),
      );
      focusDistance = resolveFocusDistance(normalized, position);
      break;
    case "orbit":
      position = add(
        normalized.target,
        rotateAroundZ(
          sub(normalized.startPosition, normalized.target),
          normalized.orbitDegrees * DEG_TO_RAD * progress,
        ),
      );
      focusDistance = resolveFocusDistance(normalized, position);
      break;
    case "rackFocus": {
      position = normalized.startPosition;
      const startFocus = Math.max(distance(normalized.startPosition, normalized.target), 1e-3);
      const endFocus =
        normalized.dof.focusTarget !== undefined
          ? Math.max(distance(normalized.startPosition, normalized.dof.focusTarget), 1e-3)
          : (normalized.dof.focusDistance ?? startFocus * 2);
      focusDistance = Math.max(lerp(startFocus, endFocus, progress), 1e-3);
      break;
    }
    default: {
      const exhaustive: never = normalized.trajectory;
      return exhaustive;
    }
  }

  return {
    position,
    target: normalized.target,
    focalLengthMm: normalized.focalLengthMm,
    sensorWidthMm: normalized.sensorWidthMm,
    fStop: normalized.dof.fStop,
    focusDistance,
    rollDeg: 0,
    dofEnabled: normalized.dof.enabled,
  };
}

/** A viewport the 2.5D projection is expressed against. */
export interface ProjectionViewport {
  readonly width: number;
  readonly height: number;
}

/** Camera-derived CSS 2.5D projection for one layer group. */
export interface Cinematic25DProjection {
  /** CSS `perspective(...)` value in pixels. */
  readonly perspectivePx: number;
  /** Horizontal screen offset (pixels) of the world origin. */
  readonly translateX: number;
  /** Vertical screen offset (pixels) of the world origin. */
  readonly translateY: number;
  readonly rotateXDeg: number;
  readonly rotateYDeg: number;
  readonly rotateZDeg: number;
  /** Lens-derived scale relative to a 50 mm normal lens. */
  readonly scale: number;
  /** Approximate depth-of-field blur in pixels (`0` when DoF is off). */
  readonly blurPx: number;
  readonly cssPerspective: string;
  readonly cssTransform: string;
  readonly cssFilter: string;
}

const RAD_TO_DEG_LOCAL = RAD_TO_DEG;

/** Format a CSS number deterministically (6 decimals, trailing zeros trimmed). */
function formatCssNumber(value: number): string {
  const rounded = Math.round(value * 1e6) / 1e6;
  if (Object.is(rounded, -0)) return "0";
  return String(rounded);
}

/**
 * Project a camera pose onto a CSS perspective transform for 2.5D layers.
 *
 * The returned `cssTransform` is applied to a DOM/SVG layer group so its
 * parallax, roll and lens scale stay consistent with the Cycles render. The
 * projection is derived only from the pose, so equal poses always produce an
 * equal transform.
 *
 * @throws {BlenderRendererError} `BLENDER_INVALID_INPUT` for a non-positive
 *   viewport or a non-finite pose value.
 */
export function projectCinematicCameraTo25D(
  pose: EvaluatedCameraPose,
  viewport: ProjectionViewport,
): Cinematic25DProjection {
  if (
    !Number.isFinite(viewport.width) ||
    !Number.isFinite(viewport.height) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    invalidInput(
      `viewport must have positive finite width/height, received ${String(viewport.width)}×${String(viewport.height)}`,
    );
  }
  for (const [label, value] of [
    ["focalLengthMm", pose.focalLengthMm],
    ["sensorWidthMm", pose.sensorWidthMm],
    ["fStop", pose.fStop],
    ["focusDistance", pose.focusDistance],
    ["rollDeg", pose.rollDeg],
  ] as const) {
    if (!Number.isFinite(value) || (value <= 0 && label !== "rollDeg")) {
      invalidInput(`pose.${label} must be a finite positive number, received ${String(value)}`);
    }
  }
  for (const [label, point] of [
    ["position", pose.position],
    ["target", pose.target],
  ] as const) {
    if (![point.x, point.y, point.z].every((value) => Number.isFinite(value))) {
      invalidInput(`pose.${label} must have finite x/y/z`);
    }
  }

  const forward = normalize(sub(pose.target, pose.position), { x: 0, y: 0, z: -1 });
  const right = normalize(cross(forward, WORLD_UP), { x: 1, y: 0, z: 0 });
  const cameraUp = cross(right, forward);
  const relative = { x: -pose.position.x, y: -pose.position.y, z: -pose.position.z };
  const depthAlongView = dot(relative, forward);
  const scaleFactor = (pose.focalLengthMm / pose.sensorWidthMm) * viewport.width;

  let translateX = 0;
  let translateY = 0;
  if (Math.abs(depthAlongView) > 1e-9) {
    translateX = (dot(relative, right) / depthAlongView) * scaleFactor;
    translateY = -(dot(relative, cameraUp) / depthAlongView) * scaleFactor;
  }

  const pitch = Math.asin(Math.min(1, Math.max(-1, forward.z))) * RAD_TO_DEG_LOCAL;
  const yaw = Math.atan2(forward.x, -forward.y) * RAD_TO_DEG_LOCAL;

  let blurPx = 0;
  if (pose.dofEnabled && pose.fStop > 0 && pose.focusDistance > 0) {
    const focalMm = pose.focalLengthMm;
    const focusMm = pose.focusDistance * 1000;
    const depthMm =
      Math.max(Math.hypot(pose.position.x, pose.position.y, pose.position.z), 1e-3) * 1000;
    const circleOfConfusionMm =
      ((focalMm * focalMm) / (pose.fStop * focusMm)) *
      (Math.abs(depthMm - focusMm) / Math.max(depthMm, 1));
    blurPx = Math.min(64, Math.max(0, circleOfConfusionMm * (viewport.width / pose.sensorWidthMm)));
  }

  const perspectivePx = Math.round(scaleFactor * 1e6) / 1e6;
  const roundedTranslateX = Math.round(translateX * 1e6) / 1e6;
  const roundedTranslateY = Math.round(translateY * 1e6) / 1e6;
  const roundedRotateX = Math.round(-pitch * 1e6) / 1e6;
  const roundedRotateY = Math.round(-yaw * 1e6) / 1e6;
  const roundedRotateZ = Math.round(pose.rollDeg * 1e6) / 1e6;
  const roundedScale = Math.round((pose.focalLengthMm / 50) * 1e6) / 1e6;
  const roundedBlur = Math.round(blurPx * 1e6) / 1e6;

  return {
    perspectivePx,
    translateX: roundedTranslateX,
    translateY: roundedTranslateY,
    rotateXDeg: roundedRotateX,
    rotateYDeg: roundedRotateY,
    rotateZDeg: roundedRotateZ,
    scale: roundedScale,
    blurPx: roundedBlur,
    cssPerspective: `perspective(${formatCssNumber(perspectivePx)}px)`,
    cssTransform:
      `perspective(${formatCssNumber(perspectivePx)}px) ` +
      `translate3d(${formatCssNumber(roundedTranslateX)}px, ${formatCssNumber(roundedTranslateY)}px, 0px) ` +
      `rotateX(${formatCssNumber(roundedRotateX)}deg) ` +
      `rotateY(${formatCssNumber(roundedRotateY)}deg) ` +
      `rotateZ(${formatCssNumber(roundedRotateZ)}deg) ` +
      `scale(${formatCssNumber(roundedScale)})`,
    cssFilter: roundedBlur > 0 ? `blur(${formatCssNumber(roundedBlur)}px)` : "none",
  };
}
