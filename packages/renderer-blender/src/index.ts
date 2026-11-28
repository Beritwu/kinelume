// M3-01 Blender Cycles Renderer — public `@motion/renderer-blender` entry.
//
//   - `camera-rig`      — unified `CinematicCameraRig`, pure deterministic
//                         evaluation and the CSS 2.5D projection helper,
//   - `blender-engine`  — sandboxed headless Blender subprocess + PNG checks,
//   - `blender-adapter` — the unified Core `RendererAdapter`,
//   - `contracts`       — stage presets, scene document and render results.

export {
  BLENDER_DEFAULT_MAX_FRAMES,
  BLENDER_DEFAULT_SAMPLES,
  BLENDER_DEFAULT_TIMEOUT_MS,
  BLENDER_FRAME_FORMAT,
  BLENDER_RENDERER_ID,
  BLENDER_RENDERER_VERSION,
  BLENDER_SCENE_KIND,
  BLENDER_STAGE_PRESETS,
} from "./contracts.js";
export type {
  BlenderCycleDevice,
  BlenderFrameJob,
  BlenderFramesResult,
  BlenderRenderedFrame,
  BlenderRendererId,
  BlenderRenderEngine,
  BlenderRendererVersion,
  BlenderRenderRequest,
  BlenderRenderSettings,
  BlenderRenderSettingsInput,
  BlenderSceneDocument,
  BlenderSceneDocumentInput,
  BlenderSceneSlots,
  BlenderStagePreset,
  BlenderStillResult,
  BlenderTempCleanupReport,
} from "./contracts.js";

export {
  CAMERA_EASINGS,
  CAMERA_TRAJECTORIES,
  DEFAULT_F_STOP,
  DEFAULT_ORBIT_DEGREES,
  DEFAULT_SENSOR_WIDTH_MM,
  DEFAULT_TRAVEL_DISTANCE,
  applyCameraEasing,
  evaluateCinematicCamera,
  projectCinematicCameraTo25D,
  validateCinematicCameraRig,
} from "./camera-rig.js";
export type {
  CameraEasing,
  CameraTrajectory,
  Cinematic25DProjection,
  CinematicCameraDof,
  CinematicCameraDofInput,
  CinematicCameraMotionBlur,
  CinematicCameraMotionBlurInput,
  CinematicCameraRig,
  CinematicCameraRigInput,
  EvaluatedCameraPose,
  ProjectionViewport,
  Vec3,
} from "./camera-rig.js";

export {
  BLENDER_BRIDGE_PATH,
  BLENDER_SANDBOX_FLAGS,
  DEFAULT_BLENDER_KILL_GRACE_MS,
  DEFAULT_BLENDER_MAX_LOG_BYTES,
  blenderDefaultTempRoot,
  buildBlenderArgs,
  createBlenderRenderEngine,
  describeBlenderBinaryResolution,
  resolveBlenderBinary,
} from "./blender-engine.js";
export type { BlenderBinaryResolution, BlenderRenderEngineOptions } from "./blender-engine.js";

export {
  blenderAdapterOutputMeta,
  blenderFrameFileName,
  blenderRangeDirectoryName,
  blenderStillFileName,
  createBlenderRendererAdapter,
  evaluateBlenderCameraPose,
  normalizeBlenderSceneDocument,
} from "./blender-adapter.js";
export type { BlenderAdapterOutputMeta, BlenderRendererAdapterOptions } from "./blender-adapter.js";

export {
  BLENDER_STAGE_ASPECTS,
  BLENDER_STAGE_CAMERA_PRESETS,
  BLENDER_STAGE_PACK_IDS,
  BLENDER_STAGE_PACK_SLOT_KEYS,
  BLENDER_STAGE_PACK_VERSION,
  BUILTIN_BLENDER_STAGE_PACKS,
  blenderCameraPresetStartPosition,
  blenderCameraPresetTrajectory,
  getBlenderStagePack,
  getBlenderStagePackForStage,
  materializeBlenderStageRequest,
  materializeV2BlenderEnvironment,
} from "./v2-stage-packs.js";
export type {
  BlenderStageAspect,
  BlenderStageCameraPreset,
  BlenderStagePackBooleanSlot,
  BlenderStagePackColorSlot,
  BlenderStagePackDescriptor,
  BlenderStagePackEnumSlot,
  BlenderStagePackId,
  BlenderStagePackNumberListSlot,
  BlenderStagePackNumberSlot,
  BlenderStagePackOverrides,
  BlenderStagePackSlot,
  BlenderStagePackSlotKey,
  BlenderStagePackSlotType,
  BlenderStagePackStringSlot,
  BlenderStageSelectionMeta,
  BlenderStageTempo,
  BlenderV2EnvironmentContent,
  BlenderV2EnvironmentEnvelope,
  BlenderV2HostCompatibility,
  BlenderV2ParameterSlot,
  MaterializedV2BlenderEnvironment,
} from "./v2-stage-packs.js";

export { BLENDER_ERROR_CODES, BlenderRendererError } from "./errors.js";
export type { BlenderErrorCode } from "./errors.js";

export { deriveCyclesSeed, sha256OfBuffer, sha256OfFile } from "./hash.js";

export { PNG_MAGIC, hasPngMagic, readPngDimensions, readPngIhdr } from "./png.js";
export type { PngDimensions, PngIhdr } from "./png.js";

export {
  BLENDER_TEMP_PREFIX,
  removeTempDir,
  sweepStaleRenderTempDirs,
  withTempRenderDir,
} from "./temp-cleanup.js";
export type { SweepStaleTempOptions, WithTempRenderDirOptions } from "./temp-cleanup.js";

export {
  assertLockedDirectory,
  assertNotSymlinkTarget,
  createLockedOutputDirectory,
  resolveLockedFilePath,
  resolveLockedSubdirectory,
} from "./output-path-lock.js";
export type { LockedOutputDirectory } from "./output-path-lock.js";
