// ACR-SCENE-STUDIO-001: Browser-safe Scene Studio algebra & stage solver surface.
export * as mat2d from "./geometry/mat2d.js";
export { StudioError } from "./errors.js";
export type { Conflict, ConflictCode, StudioErrorCode } from "./errors.js";
export { applyOps, applyRec } from "./ops/apply.js";
export type {
  ApplyOptions,
  ApplyResult,
  KeyField,
  LayerSeed,
  Op,
  Rec,
  TransformProp,
} from "./ops/types.js";
export { attribute, diffScene, lcsIds, roundTrips } from "./diff/diff-scene.js";
export type { DiffResult, PresenceTransition } from "./diff/diff-scene.js";
export { diff3Merge } from "./merge/diff3.js";
export { threeWayMerge } from "./merge/merge.js";
export type { MergeOptions, MergeResult, MergePrefer } from "./merge/merge.js";
export { bumpEpochs, epochKey, initialEpochs, planUndo } from "./history/undo.js";
export type { Epochs, JournalEntry, UndoPlan } from "./history/undo.js";
export { SceneSession } from "./history/session.js";
export type { SessionOptions, SessionResult } from "./history/session.js";
export {
  analyzeSpringSegment,
  bezierHandlesToUnitControls,
  computeHandles,
  computeParentSpaceMatrix,
  computeWorldBox,
  hitTestHandles,
  hitTestRenderTree,
  nodeLocalBox,
  solveRotateDraft,
  solveScaleDraft,
  solveSmartSnap,
  solveTranslateDraft,
  unitControlsToBezierHandles,
} from "./stage/interaction.js";
export type {
  DraftSolveResult,
  HandleGeometry,
  HandleId,
  HitTestOptions,
  LocalBox,
  SnapGuide,
  SnapResult,
  SpringSegmentDiagnostic,
  UnitBezierControlPoints,
  WorldBox,
} from "./stage/interaction.js";
