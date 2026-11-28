export {
  CHARACTER_ACTIONS,
  CHARACTER_LOOKS,
  CHARACTER_RIG_COMPONENT_ID,
  CHARACTER_RIG_ERROR_CODES,
  CHARACTER_RIG_FAMILY_V1,
  CharacterRigError,
  evaluateCharacterPose,
} from "./rig.js";
export type {
  CharacterAction,
  CharacterLook,
  CharacterRigErrorCode,
  CharacterRigProps,
  EvaluatedCharacterPose,
} from "./rig.js";

// M5-02 (RA-22): multi-rig families, evaluator and pilot catalog.
export {
  CHARACTER_SOCKET_IDS,
  RIG_DEFINITIONS,
  RIG_FAMILIES,
  getRigDefinition,
  isCharacterSocketId,
  isRigFamily,
} from "./rig-families.js";
export type {
  CharacterSocketId,
  RigBoneDefinition,
  RigDefinition,
  RigFamily,
  RigSocketDefinition,
} from "./rig-families.js";

export {
  CHARACTER_EXPRESSIONS,
  EAR_STYLES,
  HAIR_STYLES,
  HAND_POSES,
  MOTION_CHANNEL_PROPERTIES,
  OUTFIT_STYLES,
  PROP_KINDS,
  evaluateMultiRigPose,
  resolveClipChannelPose,
  resolveSocketTransform,
  sampleMotionChannel,
} from "./evaluator.js";
export type {
  CharacterAppearance,
  CharacterExpression,
  CharacterPalette,
  CharacterProportions,
  EarStyle,
  EnergyLipsyncCue,
  EvaluateMultiRigPoseOptions,
  EvaluatedMultiRigPose,
  EvaluatedPropPlacement,
  EvaluatedRigBone,
  EvaluatedSocketTransform,
  HairStyle,
  HandPose,
  MotionChannel,
  MotionChannelProperty,
  MotionClip,
  MotionClipSlot,
  MotionKeyframe,
  OutfitStyle,
  PropBinding,
  PropKind,
} from "./evaluator.js";

export {
  BUILTIN_CHARACTER_APPEARANCES,
  BUILTIN_MOTION_CLIPS,
  defaultAppearanceForFamily,
  defaultClipIdForFamily,
  getBuiltinCharacterAppearance,
  getBuiltinMotionClip,
} from "./catalog.js";
