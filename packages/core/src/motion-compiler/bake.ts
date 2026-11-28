// M4-02 `motion-compiler` — deterministic physics baking.
//
// Both solvers advance the continuous system with a FIXED number of semi-
// implicit Euler sub-steps per rendered frame. The sub-step count is a compile-
// time constant (never accumulated wall-clock time), so two bakes of the same
// spec produce bit-identical `values`. Sampling happens exactly at integer
// frame boundaries, which is what makes random seek (`evaluateBakedTrack`)
// independent of query order.

import {
  validateVectorSceneData,
  type VectorKeyframe,
  type VectorNodeAnimation,
} from "../vector-scene/contract.js";
import {
  BOUNCE_SUBSTEPS,
  MOTION_MAX_KEYFRAMES,
  SPRING_SUBSTEPS,
  type BakedMotionTrack,
  type BounceBakeSpec,
  type BounceMotionChannel,
  type MotionBakePlan,
  type MotionTrackTarget,
  type SpringBakeSpec,
  type SpringMotionChannel,
} from "./contract.js";

/* ------------------------------------------------------------- validation */

function requireFinite(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number, received ${String(value)}`);
  }
  return value;
}

function requirePositive(value: number, label: string): number {
  requireFinite(value, label);
  if (value <= 0) throw new RangeError(`${label} must be > 0, received ${String(value)}`);
  return value;
}

function requireNonNegative(value: number, label: string): number {
  requireFinite(value, label);
  if (value < 0) throw new RangeError(`${label} must be >= 0, received ${String(value)}`);
  return value;
}

function requirePositiveInteger(value: number, label: string): number {
  requirePositive(value, label);
  if (!Number.isInteger(value)) {
    throw new RangeError(`${label} must be an integer, received ${String(value)}`);
  }
  return value;
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function round6(value: number): number {
  return roundTo(value, 6);
}

/* ------------------------------------------------------------- summaries */

interface TrackSummary {
  readonly peakValue: number;
  readonly overshoot: number;
}

function summarize(values: readonly number[], from: number, to: number): TrackSummary {
  const first = values[0] ?? from;
  let peakValue = first;
  for (const value of values) {
    if (Math.abs(value - from) > Math.abs(peakValue - from)) peakValue = value;
  }
  let overshoot = 0;
  if (to > from) {
    for (const value of values) overshoot = Math.max(overshoot, value - to);
  } else if (to < from) {
    for (const value of values) overshoot = Math.max(overshoot, to - value);
  }
  return { peakValue: round6(peakValue), overshoot: round6(overshoot) };
}

function fullKeyframes(values: readonly number[]): readonly VectorKeyframe[] {
  return values.map((value, frame) => ({ frame, value: round6(value), ease: "linear" }));
}

/* ---------------------------------------------------------------- spring */

/**
 * Bake a damped harmonic oscillator into exact per-frame samples.
 *
 * The integration is semi-implicit Euler at `fps * SPRING_SUBSTEPS` Hz. Once
 * both rest thresholds are met the value snaps to `to` for the remaining
 * frames, so the final boundary value is exact and motion does not creep.
 */
export function bakeSpringTrack(spec: SpringBakeSpec): BakedMotionTrack {
  const fps = requirePositiveInteger(spec.fps, "spring.fps");
  const durationFrames = requirePositiveInteger(spec.durationFrames, "spring.durationFrames");
  const from = spec.from ?? 0;
  requireFinite(from, "spring.from");
  const to = requireFinite(spec.to, "spring.to");
  const stiffness = requirePositive(spec.stiffness, "spring.stiffness");
  const damping = requireNonNegative(spec.damping, "spring.damping");
  const mass = requirePositive(spec.mass ?? 1, "spring.mass");
  const initialVelocity = requireFinite(spec.initialVelocity ?? 0, "spring.initialVelocity");
  const restDisplacement = requireNonNegative(
    spec.restDisplacementThreshold ?? 0.05,
    "spring.restDisplacementThreshold",
  );
  const restVelocity = requireNonNegative(
    spec.restVelocityThreshold ?? 0.5,
    "spring.restVelocityThreshold",
  );

  const dt = 1 / (fps * SPRING_SUBSTEPS);
  const values: number[] = new Array<number>(durationFrames + 1);

  let x = from;
  let velocity = initialVelocity;
  let settledAtFrame: number | null = null;
  values[0] = round6(x);
  if (Math.abs(x - to) <= restDisplacement && Math.abs(velocity) <= restVelocity) {
    settledAtFrame = 0;
    x = to;
    velocity = 0;
    values[0] = round6(x);
  }

  for (let frame = 1; frame <= durationFrames; frame += 1) {
    if (settledAtFrame === null) {
      for (let step = 0; step < SPRING_SUBSTEPS; step += 1) {
        const acceleration = (-stiffness * (x - to) - damping * velocity) / mass;
        velocity += acceleration * dt;
        x += velocity * dt;
      }
      if (Math.abs(x - to) <= restDisplacement && Math.abs(velocity) <= restVelocity) {
        settledAtFrame = frame;
        x = to;
        velocity = 0;
      }
    }
    values[frame] = round6(x);
  }

  const summary = summarize(values, from, to);
  return {
    kind: "spring",
    fps,
    durationFrames,
    from: round6(from),
    to: round6(to),
    values: Object.freeze([...values]),
    keyframes: Object.freeze(fullKeyframes(values)),
    settledAtFrame,
    peakValue: summary.peakValue,
    overshoot: summary.overshoot,
    bounceCount: 0,
    durationMs: round6((durationFrames / fps) * 1000),
  };
}

/* ---------------------------------------------------------------- bounce */

/**
 * Bake a gravity + restitution bounce into exact per-frame samples.
 *
 * The body starts at `from`, accelerates toward the floor `to`, and each floor
 * contact reflects the velocity by `restitution`. When the reflected speed
 * falls under `settleVelocityThreshold` the body comes to rest exactly on the
 * floor for the remaining frames.
 */
export function bakePhysicsBounceTrack(spec: BounceBakeSpec): BakedMotionTrack {
  const fps = requirePositiveInteger(spec.fps, "bounce.fps");
  const durationFrames = requirePositiveInteger(spec.durationFrames, "bounce.durationFrames");
  const from = requireFinite(spec.from, "bounce.from");
  const to = requireFinite(spec.to, "bounce.to");
  const gravity = requirePositive(spec.gravity, "bounce.gravity");
  const restitution = requireNonNegative(spec.restitution ?? 0.5, "bounce.restitution");
  if (restitution > 1) {
    throw new RangeError(`bounce.restitution must be <= 1, received ${String(restitution)}`);
  }
  const initialVelocity = requireFinite(spec.initialVelocity ?? 0, "bounce.initialVelocity");
  const settleVelocity = requireNonNegative(
    spec.settleVelocityThreshold ?? 0.05,
    "bounce.settleVelocityThreshold",
  );

  const direction = to === from ? 1 : Math.sign(to - from);
  const span = Math.abs(to - from);
  const dt = 1 / (fps * BOUNCE_SUBSTEPS);
  // A reflected speed at or below one gravity sub-step cannot lift the body
  // clear of the floor again; treating it as rest avoids infinite sub-step
  // chattering. The authored threshold can raise (never lower) this bound.
  const restSpeed = Math.max(settleVelocity, gravity * dt);
  const values: number[] = new Array<number>(durationFrames + 1);

  let height = 0; // distance travelled toward the floor
  let velocity = initialVelocity; // positive toward the floor
  let bounceCount = 0;
  let settledAtFrame: number | null = null;
  let resting = span === 0;

  if (resting) settledAtFrame = 0;
  values[0] = round6(resting ? to : from);

  for (let frame = 1; frame <= durationFrames; frame += 1) {
    if (!resting) {
      for (let step = 0; step < BOUNCE_SUBSTEPS; step += 1) {
        velocity += gravity * dt;
        const next = height + velocity * dt;
        if (next >= span) {
          height = span;
          if (velocity > 0) {
            bounceCount += 1;
            const reflected = restitution * velocity;
            if (reflected <= restSpeed) {
              velocity = 0;
              resting = true;
              settledAtFrame = frame;
            } else {
              velocity = -reflected;
            }
          } else {
            velocity = 0;
          }
        } else {
          height = next;
        }
        if (resting) break;
      }
    }
    values[frame] = round6(resting ? to : from + direction * height);
  }

  const summary = summarize(values, from, to);
  return {
    kind: "bounce",
    fps,
    durationFrames,
    from: round6(from),
    to: round6(to),
    values: Object.freeze([...values]),
    keyframes: Object.freeze(fullKeyframes(values)),
    settledAtFrame,
    peakValue: summary.peakValue,
    overshoot: summary.overshoot,
    bounceCount,
    durationMs: round6((durationFrames / fps) * 1000),
  };
}

/* ------------------------------------------------------------- evaluation */

/**
 * Evaluate a baked track at `frame` in O(1).
 *
 * Integer frames return the exact baked sample. Negative frames clamp to the
 * first sample, frames past the end clamp to the last, and fractional frames
 * linearly interpolate. The result never depends on prior queries.
 */
export function evaluateBakedTrack(track: BakedMotionTrack, frame: number): number {
  if (!Number.isFinite(frame)) {
    throw new RangeError(`frame must be a finite number, received ${String(frame)}`);
  }
  const last = track.values.length - 1;
  if (last < 0) return 0;
  if (frame <= 0) return track.values[0] ?? 0;
  if (frame >= last) return track.values[last] ?? 0;
  const lower = Math.floor(frame);
  const upper = Math.ceil(frame);
  if (lower === upper) return track.values[lower] ?? 0;
  const start = track.values[lower] ?? 0;
  const end = track.values[upper] ?? start;
  return round6(start + (end - start) * (frame - lower));
}

/** Spec-aligned alias for {@link evaluateBakedTrack}. */
export function evaluateMotionClip(track: BakedMotionTrack, frame: number): number {
  return evaluateBakedTrack(track, frame);
}

/* --------------------------------------------------------------- compile */

function clampValue(value: number, clamp: readonly [number, number] | undefined): number {
  if (clamp === undefined) return value;
  return Math.min(clamp[1], Math.max(clamp[0], value));
}

function requireClamp(clamp: readonly [number, number] | undefined, label: string): void {
  if (clamp === undefined) return;
  requireFinite(clamp[0], `${label}.clamp[0]`);
  requireFinite(clamp[1], `${label}.clamp[1]`);
  if (clamp[0] > clamp[1]) {
    throw new RangeError(`${label}.clamp must satisfy min <= max`);
  }
}

function springChannelSpec(channel: SpringMotionChannel, plan: MotionBakePlan): SpringBakeSpec {
  return {
    ...(channel.from === undefined ? {} : { from: channel.from }),
    to: channel.to,
    stiffness: channel.stiffness,
    damping: channel.damping,
    ...(channel.mass === undefined ? {} : { mass: channel.mass }),
    ...(channel.initialVelocity === undefined ? {} : { initialVelocity: channel.initialVelocity }),
    ...(channel.restDisplacementThreshold === undefined
      ? {}
      : { restDisplacementThreshold: channel.restDisplacementThreshold }),
    ...(channel.restVelocityThreshold === undefined
      ? {}
      : { restVelocityThreshold: channel.restVelocityThreshold }),
    fps: plan.fps,
    durationFrames: plan.durationFrames,
  };
}

function bounceChannelSpec(channel: BounceMotionChannel, plan: MotionBakePlan): BounceBakeSpec {
  return {
    from: channel.from,
    to: channel.to,
    gravity: channel.gravity,
    ...(channel.restitution === undefined ? {} : { restitution: channel.restitution }),
    ...(channel.initialVelocity === undefined ? {} : { initialVelocity: channel.initialVelocity }),
    ...(channel.settleVelocityThreshold === undefined
      ? {}
      : { settleVelocityThreshold: channel.settleVelocityThreshold }),
    fps: plan.fps,
    durationFrames: plan.durationFrames,
  };
}

/** Compress exact per-frame samples into 1..`MOTION_MAX_KEYFRAMES` keyframes. */
function toKeyframes(values: readonly number[]): readonly VectorKeyframe[] {
  if (values.length === 0) return [];
  if (values.length <= MOTION_MAX_KEYFRAMES) {
    return values.map((value, frame) => ({
      frame,
      value: roundTo(value, 4),
      ease: "linear",
    }));
  }
  const frames = new Set<number>();
  for (let index = 0; index < MOTION_MAX_KEYFRAMES; index += 1) {
    frames.add(Math.round((index * (values.length - 1)) / (MOTION_MAX_KEYFRAMES - 1)));
  }
  return [...frames]
    .sort((left, right) => left - right)
    .map((frame) => ({ frame, value: roundTo(values[frame] ?? 0, 4), ease: "linear" }));
}

function offsetChannelValues(
  track: BakedMotionTrack,
  from: number,
  offsetFrames: number,
  durationFrames: number,
  clamp: readonly [number, number] | undefined,
): readonly number[] {
  const hold = clampValue(from, clamp);
  const values: number[] = new Array<number>(durationFrames + 1).fill(hold);
  const lastSource = track.values.length - 1;
  for (let frame = 0; frame <= durationFrames; frame += 1) {
    const local = frame - offsetFrames;
    if (local < 0) {
      values[frame] = hold;
      continue;
    }
    const index = Math.min(local, lastSource);
    const sampled = track.values[index] ?? from;
    values[frame] = round6(clampValue(sampled, clamp));
  }
  return values;
}

/**
 * Compile a multi-channel physics plan into one validated `VectorNodeAnimation`.
 *
 * Every track is deterministic and finite. When the baked plan is longer than
 * `MOTION_MAX_KEYFRAMES` the exact frame table is deterministically sampled
 * (first and last frames always included) so the closed vector schema holds.
 */
export function compileMotionPlanToVectorAnimation(plan: MotionBakePlan): VectorNodeAnimation {
  const fps = requirePositiveInteger(plan.fps, "plan.fps");
  const durationFrames = requirePositiveInteger(plan.durationFrames, "plan.durationFrames");
  if (plan.channels.length === 0) {
    throw new RangeError("plan.channels must contain at least one channel");
  }
  const staggerFrames = plan.staggerFrames ?? 0;
  requireNonNegative(staggerFrames, "plan.staggerFrames");
  if (!Number.isInteger(staggerFrames)) {
    throw new RangeError(
      `plan.staggerFrames must be an integer, received ${String(staggerFrames)}`,
    );
  }

  const tracks: Partial<Record<MotionTrackTarget, readonly VectorKeyframe[]>> = {};
  const seenTargets = new Set<MotionTrackTarget>();

  for (let index = 0; index < plan.channels.length; index += 1) {
    const channel = plan.channels[index];
    if (channel === undefined) continue;
    if (seenTargets.has(channel.target)) {
      throw new RangeError(`duplicate motion channel target ${JSON.stringify(channel.target)}`);
    }
    seenTargets.add(channel.target);

    const offset = staggerFrames * index + (channel.offsetFrames ?? 0);
    requireNonNegative(offset, `plan.channels[${String(index)}].offsetFrames`);
    if (!Number.isInteger(offset)) {
      throw new RangeError(
        `plan.channels[${String(index)}].offsetFrames must be an integer, received ${String(offset)}`,
      );
    }
    requireClamp(channel.clamp, `plan.channels[${String(index)}]`);

    if (channel.kind === "spring") {
      const from = channel.from ?? 0;
      const baked = bakeSpringTrack(springChannelSpec(channel, { ...plan, fps, durationFrames }));
      tracks[channel.target] = Object.freeze(
        toKeyframes(offsetChannelValues(baked, from, offset, durationFrames, channel.clamp)),
      );
    } else {
      const baked = bakePhysicsBounceTrack(
        bounceChannelSpec(channel, { ...plan, fps, durationFrames }),
      );
      tracks[channel.target] = Object.freeze(
        toKeyframes(
          offsetChannelValues(baked, channel.from, offset, durationFrames, channel.clamp),
        ),
      );
    }
  }

  const animation: VectorNodeAnimation = {
    ...(tracks.tx === undefined ? {} : { tx: tracks.tx }),
    ...(tracks.ty === undefined ? {} : { ty: tracks.ty }),
    ...(tracks.scale === undefined ? {} : { scale: tracks.scale }),
    ...(tracks.scaleX === undefined ? {} : { scaleX: tracks.scaleX }),
    ...(tracks.scaleY === undefined ? {} : { scaleY: tracks.scaleY }),
    ...(tracks.rotateDeg === undefined ? {} : { rotateDeg: tracks.rotateDeg }),
    ...(tracks.opacity === undefined ? {} : { opacity: tracks.opacity }),
    ...(tracks.strokeDashoffset === undefined ? {} : { strokeDashoffset: tracks.strokeDashoffset }),
    ...(plan.pivotX === undefined ? {} : { pivotX: plan.pivotX }),
    ...(plan.pivotY === undefined ? {} : { pivotY: plan.pivotY }),
    ...(plan.loopFrames === undefined ? {} : { loopFrames: plan.loopFrames }),
    ...(plan.delayFrames === undefined ? {} : { delayFrames: plan.delayFrames }),
    ...(plan.direction === undefined ? {} : { direction: plan.direction }),
  };

  const validation = validateVectorSceneData({
    viewBoxWidth: 1,
    viewBoxHeight: 1,
    nodes: [{ id: "motion-bake", kind: "group", animate: animation }],
  });
  if (!validation.valid) {
    throw new Error(
      `compiled motion animation failed closed-schema validation: ${validation.issues
        .map((issue) => `${issue.path}: ${issue.message}`)
        .join("; ")}`,
    );
  }
  return animation;
}
