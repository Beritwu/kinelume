// FP52-motion-scene-evaluator: L0 policy limits. The 256 KiB Scene ceiling is
// the umbrella ACR §6 B.5 proposal, confirmed by spike S0; the remaining limits
// are the node's own policy (section 14 records them). The caps may be lowered
// only with the owner's decision.

export const MOTION_SCENE_LIMITS = Object.freeze({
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

export const MOTION_SCENE_SCENE_REF_PATTERN = /^sha256:[0-9a-f]{64}$/;
export const MOTION_SCENE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** Safe colour grammar: #rgb, #rrggbb or #rrggbbaa. */
export const MOTION_SCENE_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
export const MOTION_SCENE_FONTS: ReadonlySet<string> = new Set([
  "Arial",
  "Segoe UI",
  "Consolas",
  "Georgia",
  "Verdana",
]);

/** The reserved `inputProps` key under which Core injects the resolved Scene. */
export const MOTION_SCENE_EFFECT_PROP = "motionScene";
