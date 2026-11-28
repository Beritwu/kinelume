// FP52-motion-scene-evaluator: the public, browser-safe surface.
//
// `reachability.ts` is deliberately NOT re-exported here: it imports the
// project-store connection type and is a Node-side FP53 hand-off. The host
// document inlines only this module plus `evaluate`, the validator and the
// constants, so no store code can leak into the Remotion document.
export { MOTION_SCENE_CAPABILITY_ID, MOTION_SCENE_CAPABILITY_VERSION } from "./types.js";
export type {
  MotionScene,
  MotionSceneErrorCode,
  RenderTree,
  RenderedEffect,
  RenderedNode,
  SceneBezierHandles,
  SceneComposition,
  SceneEffect,
  SceneInterpolation,
  SceneKeyframe,
  SceneLayer,
  SceneMarker,
  SceneMatrix,
  SceneMediaSource,
  SceneReference,
  SceneSource,
  SceneSpring,
  SceneTrack,
  SceneTransform,
  SceneVector,
} from "./types.js";
export { MotionSceneError } from "./types.js";
export { MEDIA_TICKS_PER_FRAME, mediaDuration, mediaSourceTick } from "./media-time.js";
export {
  MOTION_SCENE_EFFECT_PROP,
  MOTION_SCENE_FONTS,
  MOTION_SCENE_ID_PATTERN,
  MOTION_SCENE_LIMITS,
  MOTION_SCENE_SCENE_REF_PATTERN,
} from "./constants.js";
export { canonicalizeSceneJson, sceneJsonByteLength } from "./canonical.js";
export {
  isSceneDocumentLike,
  isSceneReferenceLike,
  parseSceneBytes,
  validateMotionScene,
  validateMotionSceneValue,
  validateSceneMarker,
  validateSceneReference,
} from "./validate.js";
export type { ValidatedScene } from "./validate.js";
export {
  bezierSegment1D,
  evaluate,
  evaluateTrack,
  solveBezierU,
  springProgress,
} from "./evaluate.js";
export { MotionSceneDeliveryError } from "./errors.js";
export type { MotionSceneDeliveryErrorCode } from "./errors.js";
