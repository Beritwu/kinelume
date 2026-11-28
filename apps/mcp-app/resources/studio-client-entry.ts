// ACR-SCENE-STUDIO-001 (ST-10..ST-14): Browser-safe Scene Studio client runtime entry.
//
// Bundled by `apps/mcp-app/scripts/build-studio-runtime.mjs` into an IIFE exposed
// as `window.__MOTION_SCENE_CORE__` inside `ui://motion/workbench` (`director.ts`),
// ensuring the interactive SVG stage evaluates `MotionScene` with the exact same
// deterministic algebra (`evaluate()`, `applyOps()`, stage solvers) as Core and
// the Remotion host (`I-3` single evaluator, zero drift).
export {
  MOTION_SCENE_CAPABILITY_ID,
  MOTION_SCENE_CAPABILITY_VERSION,
  MOTION_SCENE_FONTS,
  MOTION_SCENE_LIMITS,
  bezierSegment1D,
  canonicalizeSceneJson,
  evaluate,
  evaluateTrack,
  mediaSourceTick,
  MEDIA_TICKS_PER_FRAME,
  solveBezierU,
  springProgress,
  validateMotionSceneValue,
} from "@motion/core/motion-scene";

export {
  StudioError,
  analyzeSpringSegment,
  applyOps,
  applyRec,
  bezierHandlesToUnitControls,
  computeHandles,
  computeParentSpaceMatrix,
  computeWorldBox,
  diffScene,
  hitTestHandles,
  hitTestRenderTree,
  mat2d,
  nodeLocalBox,
  solveRotateDraft,
  solveScaleDraft,
  solveSmartSnap,
  solveTranslateDraft,
  unitControlsToBezierHandles,
} from "@motion/core/scene-studio";
