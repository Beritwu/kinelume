// @motion/core/motion-compiler — M4-02 deterministic physics baking.
//
// Turns authored continuous motion (springs, gravity bounces) into immutable,
// frame-indexed `BakedMotionTrack`s and validated `VectorNodeAnimation`s. Every
// export is a pure function: baking twice yields identical samples, and
// evaluation is independent of seek order.

export { BOUNCE_SUBSTEPS, MOTION_MAX_KEYFRAMES, SPRING_SUBSTEPS } from "./contract.js";
export type {
  BakedMotionClip,
  BakedMotionTrack,
  BounceBakeSpec,
  BounceMotionChannel,
  CompiledMotionAnimation,
  MotionBakeChannel,
  MotionBakePlan,
  MotionTrackTarget,
  SpringBakeSpec,
  SpringMotionChannel,
} from "./contract.js";
export {
  bakePhysicsBounceTrack,
  bakeSpringTrack,
  compileMotionPlanToVectorAnimation,
  evaluateBakedTrack,
  evaluateMotionClip,
} from "./bake.js";
