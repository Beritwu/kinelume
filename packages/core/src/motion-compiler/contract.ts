// M4-02 `motion-compiler` — contract for deterministic physics baking.
//
// Physics authoring describes *continuous* motion (springs, gravity, bounces)
// while the renderer addresses *discrete integer frames*. Baking resolves that
// gap once, deterministically, into a frame-indexed table plus exact keyframes:
//
//   - `SpringBakeSpec` / `BounceBakeSpec` describe the continuous system.
//   - `BakedMotionTrack` is the immutable baked result (`values[frame]` is a
//     random-access sample; `keyframes` is the same data as `VectorKeyframe[]`).
//   - `MotionBakePlan` composes channels into one `VectorNodeAnimation`.
//
// Determinism is structural: baking is a pure function of its spec, and
// `evaluate` never depends on the previously queried frame.

import type {
  VectorAnimationDirection,
  VectorKeyframe,
  VectorNodeAnimation,
} from "../vector-scene/contract.js";

/** Animation tracks a baked motion channel may drive. */
export type MotionTrackTarget =
  "tx" | "ty" | "scale" | "scaleX" | "scaleY" | "rotateDeg" | "opacity" | "strokeDashoffset";

/** Integration sub-steps per rendered frame for the spring solver. */
export const SPRING_SUBSTEPS = 8;

/** Integration sub-steps per rendered frame for the bounce solver. */
export const BOUNCE_SUBSTEPS = 8;

/** Hard ceiling on emitted `VectorKeyframe` entries per track. */
export const MOTION_MAX_KEYFRAMES = 32;

/** Spring physics specification (`m·x'' + c·x' + k·(x − to) = 0`). */
export interface SpringBakeSpec {
  /** Starting value; defaults to `0`. */
  readonly from?: number;
  /** Rest value. */
  readonly to: number;
  /** Spring constant `k` (must be > 0). */
  readonly stiffness: number;
  /** Damping coefficient `c` (must be >= 0). */
  readonly damping: number;
  /** Inertial mass `m`; defaults to `1` (must be > 0). */
  readonly mass?: number;
  /** Initial velocity in value-units per second; defaults to `0`. */
  readonly initialVelocity?: number;
  /** Positive integer frame rate. */
  readonly fps: number;
  /** Number of addressable frames; samples cover `0..durationFrames`. */
  readonly durationFrames: number;
  /** Displacement under which the spring counts as settled; defaults to 0.05. */
  readonly restDisplacementThreshold?: number;
  /** Velocity under which the spring counts as settled; defaults to 0.5. */
  readonly restVelocityThreshold?: number;
}

/** Gravity + restitution bounce specification. */
export interface BounceBakeSpec {
  /** Starting value. */
  readonly from: number;
  /** Floor value the body falls toward. */
  readonly to: number;
  /** Positive integer frame rate. */
  readonly fps: number;
  /** Number of addressable frames; samples cover `0..durationFrames`. */
  readonly durationFrames: number;
  /** Downward acceleration in value-units per second squared (must be > 0). */
  readonly gravity: number;
  /** Coefficient of restitution in `[0, 1]`; defaults to `0.5`. */
  readonly restitution?: number;
  /** Initial velocity (positive toward the floor); defaults to `0`. */
  readonly initialVelocity?: number;
  /** Bounce speed under which the body rests on the floor; defaults to 0.05. */
  readonly settleVelocityThreshold?: number;
}

/** The immutable, frame-indexed result of baking one physics channel. */
export interface BakedMotionTrack {
  readonly kind: "spring" | "bounce";
  readonly fps: number;
  readonly durationFrames: number;
  readonly from: number;
  readonly to: number;
  /** Exact sample per frame; index `frame` is `0..durationFrames` inclusive. */
  readonly values: readonly number[];
  /** The same samples as deterministic keyframes (`ease: "linear"`). */
  readonly keyframes: readonly VectorKeyframe[];
  /** First fully-settled frame, or `null` when the motion never settles. */
  readonly settledAtFrame: number | null;
  /** Sample with the greatest absolute displacement from `from`. */
  readonly peakValue: number;
  /** Greatest excursion beyond `to` in the direction of travel. */
  readonly overshoot: number;
  /** Number of floor contacts (bounce tracks only; `0` for springs). */
  readonly bounceCount: number;
  /** Baked duration in milliseconds. */
  readonly durationMs: number;
}

/** Alias kept for the node-spec vocabulary (`BakedMotionClip`). */
export type BakedMotionClip = BakedMotionTrack;

/** A spring channel inside a {@link MotionBakePlan}. */
export interface SpringMotionChannel {
  readonly kind: "spring";
  readonly target: MotionTrackTarget;
  /** Starting value; defaults to `0`. */
  readonly from?: number;
  readonly to: number;
  readonly stiffness: number;
  readonly damping: number;
  readonly mass?: number;
  readonly initialVelocity?: number;
  readonly restDisplacementThreshold?: number;
  readonly restVelocityThreshold?: number;
  /** Additional per-channel delay in frames (added to the plan stagger). */
  readonly offsetFrames?: number;
  /** Optional `[min, max]` clamp applied to every sampled value. */
  readonly clamp?: readonly [number, number];
}

/** A gravity/bounce channel inside a {@link MotionBakePlan}. */
export interface BounceMotionChannel {
  readonly kind: "bounce";
  readonly target: MotionTrackTarget;
  readonly from: number;
  readonly to: number;
  readonly gravity: number;
  readonly restitution?: number;
  readonly initialVelocity?: number;
  readonly settleVelocityThreshold?: number;
  /** Additional per-channel delay in frames (added to the plan stagger). */
  readonly offsetFrames?: number;
  /** Optional `[min, max]` clamp applied to every sampled value. */
  readonly clamp?: readonly [number, number];
}

/** One channel of a {@link MotionBakePlan}. */
export type MotionBakeChannel = SpringMotionChannel | BounceMotionChannel;

/** A deterministic composition plan compiled into one `VectorNodeAnimation`. */
export interface MotionBakePlan {
  /** Positive integer frame rate (shared by every channel). */
  readonly fps: number;
  /** Number of addressable frames (shared by every channel). */
  readonly durationFrames: number;
  readonly channels: readonly MotionBakeChannel[];
  /**
   * Per-channel stagger in frames: channel `i` starts at
   * `i * staggerFrames + channel.offsetFrames`. Defaults to `0`.
   */
  readonly staggerFrames?: number;
  readonly loopFrames?: number;
  readonly delayFrames?: number;
  readonly direction?: VectorAnimationDirection;
  readonly pivotX?: number;
  readonly pivotY?: number;
}

/** Re-exported so consumers can type the compiled result without a second import. */
export type CompiledMotionAnimation = VectorNodeAnimation;
