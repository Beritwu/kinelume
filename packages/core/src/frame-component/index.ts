// FP09-single-remotion-host — public `@motion/core/frame-component` entry.
//
// The frame-pure component contract (ACR-FACTORY-C-HOST-001 §6 item 1). Consumers:
//   - the Remotion host (`@motion/renderer-remotion`) runs components through
//     this contract;
//   - component/capability packs (FP10, FP11, FP37) declare their components with
//     `defineFrameComponent` and the same source validator that gates admission.
//
// Framework-free and renderer-free: `@motion/core` imports no concrete renderer
// package (ARCHITECTURE.md §9), and this module imports none either.
export {
  FRAME_COMPONENT_VIOLATION_CODES,
  FrameComponentError,
  type FrameComponent,
  type FrameComponentReadiness,
  type FrameComponentRng,
  type FrameComponentValidation,
  type FrameComponentViolation,
  type FrameComponentViolationCode,
  type FrameRenderContext,
} from "./contract.js";
export { createSeededRng } from "./rng.js";
export {
  ALL_FRAME_COMPONENT_IDS,
  CANVAS_SCENE_SOURCE_HASH_FIELD,
  P5_SCENE_SOURCE_HASH_FIELD,
  REGISTERED_COMPONENT_IDS,
  REGISTERED_COMPONENT_VERSION,
  SCENE_SOURCE_COMPONENT_IDS,
  THREE_COMPONENT_IDS,
  THREE_COMPONENT_VERSION,
  isAnyRegisteredComponentId,
  isRegisteredComponentId,
  isThreeComponentId,
} from "./component-registry.js";
export type {
  AllFrameComponentId,
  CanvasComponentProps,
  GsapComponentProps,
  GsapTween,
  P5ComponentProps,
  RegisteredComponentId,
  RegisteredComponentPropsById,
  SceneSourceComponentId,
  SvgComponentProps,
  SvgShape,
  ThreeCameraProps,
  ThreeComponentId,
  ThreeComponentPropsById,
  ThreeGltfProps,
  ThreeLightKind,
  ThreeLightProps,
  ThreeMeshKind,
  ThreeMeshProps,
  ThreeSceneProps,
  ThreeVec3,
} from "./component-registry.js";
export {
  defineFrameComponent,
  installPurityGuards,
  runFrameComponent,
  stripCommentsAndStrings,
  validateFrameComponentSource,
  type FrameComponentDefinition,
} from "./validate.js";

// VM-REQ-RUNTIME-ASSET-SEPARATION-001 (S1): the unified, read-only component
// descriptor derived from the real registered content/VCG/primitives tables.
export {
  COMPONENT_MIN_ADAPTER_BUILD,
  COMPONENT_RUNTIME_BUILD,
  getComponentDescriptor,
  isRegisteredComponent,
  listComponentDescriptors,
} from "./component-descriptor.js";
export type {
  ComponentDescriptor,
  ComponentDescriptorKind,
  ComponentDeterminism,
  ComponentParameterSchema,
  ComponentResourceRole,
  ComponentResourceRoleSpec,
} from "./component-descriptor.js";

// FP37-content-component-pack-v1: the six typed content classes, their fixed
// vocabularies/bounded caps, the FP08-style parameter-domain schema + fail-closed
// validator, and the FP36-consumable pack-manifest data entries.
export {
  CONTENT_CHART_TYPES,
  CONTENT_CODE_LANGUAGES,
  CONTENT_CODE_SKINS,
  CONTENT_COMPONENT_IDS,
  CONTENT_COMPONENT_ISSUE_CODES,
  CONTENT_COMPONENT_PACK,
  CONTENT_COMPONENT_PARAMETERS,
  CONTENT_COMPONENT_VERSION,
  CONTENT_CROP_BOUND,
  CONTENT_IMAGE_FITS,
  CONTENT_IMAGE_MOTIONS,
  CONTENT_MAX_DIMENSION,
  CONTENT_MAX_EDGES,
  CONTENT_MAX_LINE_LENGTH,
  CONTENT_MAX_NODES,
  CONTENT_MAX_POINTS_PER_SERIES,
  CONTENT_MAX_SERIES,
  CONTENT_MAX_TERMINAL_ENTRIES,
  CONTENT_MAX_TEXT_LENGTH,
  CONTENT_MAX_TRANSFORMS,
  CONTENT_PERSPECTIVE_BOUND,
  CONTENT_ROTATION_BOUND,
  CONTENT_TRANSLATE_Z_BOUND,
  ContentComponentParamError,
  assertContentComponentId,
  assertContentComponentParams,
  isContentComponentId,
  validateContentComponentParams,
} from "./content-components.js";
export type {
  ArchitectureDiagramProps,
  ArchitectureEdge,
  ArchitectureNode,
  ChartAxis,
  ChartComponentProps,
  ChartSeries,
  CodeCallout,
  CodeComponentProps,
  CodeDiffLine,
  CodeHighlightSpan,
  CodeLineRange,
  CodeMorphStep,
  ContentCodeLanguage,
  ContentCodeSkin,
  ContentChartType,
  ContentComponentId,
  ContentComponentIssue,
  ContentComponentIssueCode,
  ContentComponentPackEntry,
  ContentComponentParameter,
  ContentComponentPropsById,
  ContentComponentValidation,
  ContentImageFit,
  ContentImageMotion,
  Css3dComponentProps,
  Css3dPlane,
  Css3dTransform,
  ImageCropBox,
  ImagePlacementMotion,
  ImagePlacementProps,
  TerminalEntry,
  TerminalReplayProps,
} from "./content-components.js";

// FP25-caption-track: the frame-pure burn-in caption component contract
// (cue selection by frame only + fail-closed prop validation; renderer-free).
export {
  CAPTION_BURN_IN_ISSUE_CODES,
  selectActiveCue,
  validateCaptionBurnInProps,
} from "./caption-burn-in.js";
export type {
  CaptionBurnInCue,
  CaptionBurnInIssue,
  CaptionBurnInIssueCode,
  CaptionBurnInProps,
  CaptionBurnInValidation,
} from "./caption-burn-in.js";

// ACR-HOST-COMPOSITE-001: Visual Capability Gap (`vcg.*`) operator contracts.
export {
  VCG_ANIMATED_CHART_TYPES,
  VCG_ART_CEL_MOTIFS,
  VCG_BLEND_MODES,
  VCG_COMPONENT_IDS,
  VCG_COMPONENT_PACK,
  VCG_COMPONENT_PARAMETERS,
  VCG_COMPONENT_VERSION,
  VCG_KINETIC_UNITS,
  VCG_LIQUID_EMBLEMS,
  VCG_MAX_OFFSET,
  VCG_PAPER_STYLES,
  VCG_PARTICLE_PRESETS,
  VCG_PBR_FINISHES,
  VCG_SDF_PRESETS,
  VCG_TEXT_ALIGNS,
  VCG_TONE_MAPPINGS,
  VCG_UI_CHROME_STYLES,
  VCG_VECTOR_SHAPES,
  VCG_WATER_PROFILES,
  VCG_Z_INDEX_BOUND,
  assertVcgComponentParams,
  isVcgComponentId,
  validateVcgComponentParams,
} from "./vcg-components.js";
export type {
  VcgAnimatedChartProps,
  VcgArtCelMotif,
  VcgArtDecoProps,
  VcgCelAnimeProps,
  VcgCharacterRigProps,
  VcgUkiyoEProps,
  VcgVectorSceneProps,
  VcgAnimatedChartType,
  VcgBlendMode,
  VcgChartCallout,
  VcgComponentId,
  VcgComponentPackEntry,
  VcgComponentPropsById,
  VcgKineticCounterSpec,
  VcgKineticTypeProps,
  VcgKineticUnit,
  VcgLayerCompositeProps,
  VcgLiquidEmblem,
  VcgMaterialGlassProps,
  VcgMaterialLiquidSdfProps,
  VcgMaterialPbrSurfaceProps,
  VcgNormalizedBox,
  VcgNormalizedPoint,
  VcgPaperIllustratedProps,
  VcgPaperStyle,
  VcgParticleAnalytic2dProps,
  VcgParticlePreset,
  VcgPbrFinish,
  VcgPostCinematicChainProps,
  VcgSdfField2dProps,
  VcgSdfPreset,
  VcgTextAlign,
  VcgToneMapping,
  VcgUiChromeStyle,
  VcgUiShowcaseProps,
  VcgVectorPathMorphProps,
  VcgVectorShapePreset,
  VcgWaterProfile,
  VcgWaterSurfaceProps,
} from "./vcg-components.js";
