// ACR-HOST-COMPOSITE-001 — Visual Capability Gap (`vcg.*`) typed operator contracts.
//
// Implements the Mainline B (`09` & `10`) pure-data parameter contracts and fail-closed
// validator for commercial motion graphics & data storytelling operators:
//   * `vcg.vector.path-morph` (VCG-01): closed preset / polygon cubic-Bezier shape morph,
//     Gauss-Legendre arc-length trim-path, OKLab perceptual color interpolation.
//   * `vcg.type.kinetic`      (VCG-02): Intl.Segmenter grapheme/word/line stagger reveal,
//     descender-safe clipping, `tabular-nums` animated KPI counter.
//   * `vcg.chart.animated`    (VCG-03): editorial data chart with Wilkinson/Heckbert nice
//     ticks, mandatory zero-baseline bars, Fritsch-Carlson monotone cubic splines,
//     frame-progressive reveal, and callout badges.
//   * `vcg.ui.showcase`       (VCG-09): SaaS/product window card (CAS screenshot or clean
//     vector dashboard), normalized `[0, 1]` spotlight focus box, smooth Bezier cursor +
//     click ripple, and crisp vector window chrome.
//
// Renderer-free and dependency-free (`ARCHITECTURE.md` §9): `@motion/core` imports no
// concrete renderer package. Zero executable code, HTML, GLSL, network URL, or filesystem
// path is accepted (`I-1`, `I-2`, `I-6`, `I-7`, `I-9`).

import {
  CONTENT_COMPONENT_VERSION,
  CONTENT_MAX_DIMENSION,
  CONTENT_MAX_POINTS_PER_SERIES,
  CONTENT_MAX_SERIES,
  CONTENT_MAX_TEXT_LENGTH,
  type ChartAxis,
  type ChartSeries,
  type ContentComponentIssue,
  type ContentComponentParameter,
  type ContentComponentValidation,
} from "./content-components.js";
import { validateVectorSceneData, type VectorSceneData } from "../vector-scene/contract.js";
import {
  ART_CEL_ANIME_MOTIFS,
  ART_STYLE_BOUNDS,
  validateArtPalette,
  type ArtCelAnimeMotif,
  type ArtCelAnimePalette,
  type ArtDecoPalette,
  type UkiyoEPalette,
} from "../style-algorithms/contract.js";
import {
  BUILTIN_CHARACTER_APPEARANCES,
  BUILTIN_MOTION_CLIPS,
  CHARACTER_SOCKET_IDS,
  PROP_KINDS,
  RIG_FAMILIES,
  type CharacterSocketId,
  type PropKind,
  type RigFamily,
} from "../character/index.js";

/** Registered Mainline B `vcg.*` operator IDs inside the single Remotion composition host. */
export const VCG_COMPONENT_IDS = [
  "vcg.vector.path-morph",
  "vcg.type.kinetic",
  "vcg.chart.animated",
  "vcg.ui.showcase",
  "vcg.sdf.field2d",
  "vcg.material.glass",
  "vcg.material.liquid-sdf",
  "vcg.post.cinematic-chain",
  "vcg.paper.illustrated",
  "vcg.particle.analytic2d",
  "vcg.water.surface",
  "vcg.material.pbr-surface",
  "vcg.character.rig",
  "vcg.vector.scene",
  "vcg.art.cel-anime",
  "vcg.art.art-deco",
  "vcg.art.ukiyo-e",
] as const;

export type VcgComponentId = (typeof VCG_COMPONENT_IDS)[number];

/** Canonical version of every `vcg.*` operator (`AI-09`). */
export const VCG_COMPONENT_VERSION = CONTENT_COMPONENT_VERSION;

const VCG_COMPONENT_ID_PATTERN = /^vcg\.[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;

/** Runtime membership test for {@link VcgComponentId}. */
export function isVcgComponentId(value: unknown): value is VcgComponentId {
  return (
    typeof value === "string" &&
    VCG_COMPONENT_ID_PATTERN.test(value) &&
    (VCG_COMPONENT_IDS as readonly string[]).includes(value)
  );
}

/* ----------------------------------------------------- closed vocabularies */

export const VCG_BLEND_MODES = ["normal", "screen", "multiply", "overlay", "plus-lighter"] as const;
export type VcgBlendMode = (typeof VCG_BLEND_MODES)[number];

export const VCG_VECTOR_SHAPES = [
  "circle",
  "rounded-rect",
  "diamond",
  "hexagon",
  "pill",
  "star",
  "shield",
] as const;
export type VcgVectorShapePreset = (typeof VCG_VECTOR_SHAPES)[number];

export const VCG_KINETIC_UNITS = ["grapheme", "word", "line"] as const;
export type VcgKineticUnit = (typeof VCG_KINETIC_UNITS)[number];

export const VCG_TEXT_ALIGNS = ["left", "center", "right"] as const;
export type VcgTextAlign = (typeof VCG_TEXT_ALIGNS)[number];

export const VCG_ANIMATED_CHART_TYPES = ["bar", "line", "area"] as const;
export type VcgAnimatedChartType = (typeof VCG_ANIMATED_CHART_TYPES)[number];

export const VCG_UI_CHROME_STYLES = ["macos", "browser", "minimal"] as const;
export type VcgUiChromeStyle = (typeof VCG_UI_CHROME_STYLES)[number];

export const VCG_TONE_MAPPINGS = ["agx", "aces", "neutral"] as const;
export type VcgToneMapping = (typeof VCG_TONE_MAPPINGS)[number];

export const VCG_LIQUID_EMBLEMS = ["ring", "prism", "hex"] as const;
export type VcgLiquidEmblem = (typeof VCG_LIQUID_EMBLEMS)[number];

export const VCG_SDF_PRESETS = ["metaball-orbit", "grid-pulse", "dual-core"] as const;
export type VcgSdfPreset = (typeof VCG_SDF_PRESETS)[number];

export const VCG_PAPER_STYLES = ["woodcut", "watercolor", "risograph"] as const;
export type VcgPaperStyle = (typeof VCG_PAPER_STYLES)[number];

export const VCG_PARTICLE_PRESETS = ["dust", "sparks", "bubbles", "fireflies"] as const;
export type VcgParticlePreset = (typeof VCG_PARTICLE_PRESETS)[number];

export const VCG_WATER_PROFILES = ["still-pond", "stream", "ocean"] as const;
export type VcgWaterProfile = (typeof VCG_WATER_PROFILES)[number];

export const VCG_PBR_FINISHES = ["brushed-metal", "ceramic-clearcoat", "anodized"] as const;
export type VcgPbrFinish = (typeof VCG_PBR_FINISHES)[number];

/**
 * `vcg.character.rig` rig families: the frozen legacy pilot plus the three
 * M5-02 multi-rig families (`humanoid-adult`, `humanoid-child`,
 * `quadruped-animal`). Existing `rigFamily: "vm-humanoid-v1"` params keep
 * rendering through the untouched legacy evaluator.
 */
export const VCG_CHARACTER_RIG_FAMILIES = ["vm-humanoid-v1", ...RIG_FAMILIES] as const;
export type VcgCharacterRigFamily = (typeof VCG_CHARACTER_RIG_FAMILIES)[number];

export const VCG_CHARACTER_LOOKS = ["presenter-slate"] as const;
export type VcgCharacterLook = (typeof VCG_CHARACTER_LOOKS)[number];

export const VCG_CHARACTER_ACTIONS = ["wave", "point", "explain"] as const;
export type VcgCharacterAction = (typeof VCG_CHARACTER_ACTIONS)[number];

/** The built-in multi-rig appearance ids (catalog is the single authority). */
export const VCG_CHARACTER_APPEARANCE_IDS: readonly string[] = Object.freeze(
  BUILTIN_CHARACTER_APPEARANCES.map((appearance) => appearance.id),
);
export type VcgCharacterAppearanceId = string;

/** One placed motion-clip slot on a multi-rig action timeline. */
export interface VcgCharacterActionSlot {
  readonly clipId: string;
  readonly startFrame: number;
  readonly blendFrames?: number;
}

/** A prop attached to one rig socket. */
export interface VcgCharacterPropBinding {
  readonly socket: CharacterSocketId;
  readonly propKind: PropKind;
  readonly scale?: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

/** Honest energy-envelope lipsync (`energy-amplitude`, never phonemes). */
export interface VcgCharacterEnergyLipsync {
  readonly kind: "energy-amplitude";
  readonly samples: readonly number[];
}

/** Closed cel-anime particle motif vocabulary (`vcg.art.cel-anime`). */
export const VCG_ART_CEL_MOTIFS = ART_CEL_ANIME_MOTIFS;
export type VcgArtCelMotif = ArtCelAnimeMotif;

export const VCG_MAX_OFFSET = 4096;
export const VCG_Z_INDEX_BOUND = Object.freeze({ minimum: -100, maximum: 100 });

/* ------------------------------------------------------- typed prop shapes */

/** Shared spatial & blend compositing fields (`ACR-HOST-COMPOSITE-001` §6.1). */
export interface VcgLayerCompositeProps {
  readonly width: number;
  readonly height: number;
  readonly x?: number;
  readonly y?: number;
  readonly zIndex?: number;
  readonly opacity?: number;
  readonly blendMode?: VcgBlendMode;
  readonly background?: string;
  readonly durationInFrames?: number;
  readonly assetsLoaded?: boolean;
}

/** Props for `vcg.vector.path-morph` (`VCG-01`). */
export interface VcgVectorPathMorphProps extends VcgLayerCompositeProps {
  readonly fromShape: VcgVectorShapePreset;
  readonly toShape: VcgVectorShapePreset;
  readonly fromFill?: string;
  readonly toFill?: string;
  readonly strokeColor?: string;
  readonly strokeWidth?: number;
  /** Trim-path start fraction in `[0, 1]` (arc-length parameterized). */
  readonly trimStart?: number;
  /** Trim-path end fraction in `[0, 1]` (arc-length parameterized). */
  readonly trimEnd?: number;
  /** Morph completion window in frames (defaults to `durationInFrames` or `45`). */
  readonly morphFrames?: number;
}

/** Animated `tabular-nums` KPI counter specification (`VCG-02`). */
export interface VcgKineticCounterSpec {
  readonly from: number;
  readonly to: number;
  readonly decimals?: number;
  readonly prefix?: string;
  readonly suffix?: string;
}

/** Props for `vcg.type.kinetic` (`VCG-02`). */
export interface VcgKineticTypeProps extends VcgLayerCompositeProps {
  readonly headline: string;
  readonly subhead?: string;
  readonly logoAssetHash?: string;
  readonly fontAssetHash?: string;
  readonly splitUnit?: VcgKineticUnit;
  readonly staggerFrames?: number;
  readonly revealFrames?: number;
  readonly fontSize?: number;
  readonly fontWeight?: number;
  readonly align?: VcgTextAlign;
  readonly color?: string;
  readonly accentColor?: string;
  readonly counter?: VcgKineticCounterSpec;
}

/** Data callout annotation on `vcg.chart.animated` (`VCG-03`). */
export interface VcgChartCallout {
  readonly seriesIndex: number;
  readonly pointIndex: number;
  readonly label: string;
}

/** Props for `vcg.chart.animated` (`VCG-03`). */
export interface VcgAnimatedChartProps extends VcgLayerCompositeProps {
  readonly chartType: VcgAnimatedChartType;
  readonly series: readonly ChartSeries[];
  readonly axis: ChartAxis;
  readonly categories?: readonly string[];
  readonly revealFrames?: number;
  readonly showGrid?: boolean;
  readonly showValueLabels?: boolean;
  readonly smoothCurve?: boolean;
  readonly callout?: VcgChartCallout;
}

/** Normalized `[0, 1]` viewport rectangle or point. */
export interface VcgNormalizedBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface VcgNormalizedPoint {
  readonly x: number;
  readonly y: number;
}

/** Props for `vcg.ui.showcase` (`VCG-09`). */
export interface VcgUiShowcaseProps extends VcgLayerCompositeProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly chrome?: VcgUiChromeStyle;
  /** Optional `sha256:<64-hex>` CAS screenshot; renders crisp vector UI when omitted. */
  readonly assetHash?: string;
  readonly accentColor?: string;
  readonly focusBox?: VcgNormalizedBox;
  readonly cursorFrom?: VcgNormalizedPoint;
  readonly cursorTo?: VcgNormalizedPoint;
  readonly clickAtFrame?: number;
}

/** Props for `vcg.sdf.field2d` (`VCG-05`). */
export interface VcgSdfField2dProps extends VcgLayerCompositeProps {
  readonly preset?: VcgSdfPreset;
  readonly nodeCount?: number;
  readonly smoothRadius?: number;
  readonly glowIntensity?: number;
  readonly orbitSpeed?: number;
  readonly primaryColor?: string;
  readonly secondaryColor?: string;
}

/** Props for `vcg.material.glass` (`VCG-06`). */
export interface VcgMaterialGlassProps extends VcgLayerCompositeProps {
  readonly ior?: number;
  readonly dispersion?: number;
  readonly roughness?: number;
  readonly frost?: number;
  readonly tiltDeg?: number;
  readonly orbitSpeed?: number;
  readonly tintColor?: string;
  readonly rimColor?: string;
  readonly cardTitle?: string;
}

/** Props for `vcg.material.liquid-sdf` (`VCG-07`). */
export interface VcgMaterialLiquidSdfProps extends VcgLayerCompositeProps {
  readonly absorptionSigma?: number;
  readonly viscosity?: number;
  readonly blobCount?: number;
  readonly emblemShape?: VcgLiquidEmblem;
  readonly liquidColor?: string;
  readonly coreColor?: string;
  readonly morphFrames?: number;
}

/** Props for `vcg.post.cinematic-chain` (`VCG-08`). */
export interface VcgPostCinematicChainProps extends VcgLayerCompositeProps {
  readonly bloomStrength?: number;
  readonly bloomThreshold?: number;
  readonly toneMapping?: VcgToneMapping;
  readonly vignette?: number;
  readonly ditherStrength?: number;
  readonly grainAmount?: number;
  readonly tintColor?: string;
}

/** Props for `vcg.paper.illustrated` (`VCG-11`). */
export interface VcgPaperIllustratedProps extends VcgLayerCompositeProps {
  readonly paperStyle?: VcgPaperStyle;
  readonly paperColor?: string;
  readonly inkColor?: string;
  readonly accentInkColor?: string;
  readonly grainScale?: number;
  readonly inkBleed?: number;
  readonly misregisterPx?: number;
  /** Stepped frame-boil rate (`0` = strictly static texture, `> 0` = quantized boil). */
  readonly boilFps?: number;
}

/** Props for `vcg.particle.analytic2d` (`VCG-13`). */
export interface VcgParticleAnalytic2dProps extends VcgLayerCompositeProps {
  readonly preset?: VcgParticlePreset;
  readonly count?: number;
  readonly speed?: number;
  readonly drift?: number;
  readonly sizePx?: number;
  readonly primaryColor?: string;
  readonly secondaryColor?: string;
}

/** Props for `vcg.water.surface` (`VCG-12` + `VCG-15` + `VCG-16`). */
export interface VcgWaterSurfaceProps extends VcgLayerCompositeProps {
  readonly profile?: VcgWaterProfile;
  readonly waveAmplitude?: number;
  readonly choppiness?: number;
  readonly flowSpeed?: number;
  readonly depthMeters?: number;
  readonly sunElevationDeg?: number;
  readonly mistDensity?: number;
  readonly shorePosition?: number;
  readonly waterColor?: string;
  readonly bankColor?: string;
  readonly skyColor?: string;
}

/** Props for `vcg.material.pbr-surface` (`VCG-10` + `VCG-14`). */
export interface VcgMaterialPbrSurfaceProps extends VcgLayerCompositeProps {
  readonly finish?: VcgPbrFinish;
  readonly metallic?: number;
  readonly roughness?: number;
  readonly anisotropy?: number;
  readonly clearcoat?: number;
  readonly vaporAmount?: number;
  readonly lightAngleDeg?: number;
  readonly baseColor?: string;
  readonly accentColor?: string;
}

/** Props for `vcg.character.rig` (`M4` pilot + additive `M5-02` multi-rig). */
export interface VcgCharacterRigProps extends VcgLayerCompositeProps {
  readonly rigFamily?: VcgCharacterRigFamily;
  readonly look?: VcgCharacterLook;
  readonly action?: VcgCharacterAction;
  readonly speed?: number;
  readonly accentColor?: string;
  readonly caption?: string;
  readonly seed?: number;
  /** Built-in multi-rig appearance id (`adult-engineer`, `child-explorer`, `animal-fox`). */
  readonly appearanceId?: VcgCharacterAppearanceId;
  /** Multi-clip action timeline; each slot names a built-in clip id. */
  readonly actionSequence?: readonly VcgCharacterActionSlot[];
  /** Default cross-fade window between timeline slots. */
  readonly blendFrames?: number;
  /** Optional prop rigidly attached to a rig socket. */
  readonly propBinding?: VcgCharacterPropBinding;
  /** Energy-envelope mouth driver. */
  readonly energyLipsync?: VcgCharacterEnergyLipsync;
  /** Stable invocation namespace for internal SVG ids. */
  readonly instanceKey?: string;
}

/** Props for `vcg.vector.scene` — universal pure-data vector animation socket. */
export interface VcgVectorSceneProps extends VcgLayerCompositeProps {
  readonly scene: VectorSceneData;
  readonly title?: string;
  readonly subtitle?: string;
  readonly speed?: number;
  /**
   * Stable invocation-instance namespace (A04). The host injects the effect's
   * `instanceId` here so two vector-scene layers on one shot never collide on
   * their internal `defs`/gradient ids. Optional so existing params stay valid.
   */
  readonly instanceKey?: string;
}

/** Props for `vcg.art.cel-anime` (`RA-21`). */
export interface VcgCelAnimeProps extends VcgLayerCompositeProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly palette: ArtCelAnimePalette;
  readonly motif?: ArtCelAnimeMotif;
  readonly particleCount?: number;
  readonly tempo?: number;
  readonly halationIntensity?: number;
}

/** Props for `vcg.art.art-deco` (`RA-21`). */
export interface VcgArtDecoProps extends VcgLayerCompositeProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly palette: ArtDecoPalette;
  readonly rayCount?: number;
  readonly archLayers?: number;
  readonly sheenSpeed?: number;
  readonly tempo?: number;
}

/** Props for `vcg.art.ukiyo-e` (`RA-21`). */
export interface VcgUkiyoEProps extends VcgLayerCompositeProps {
  readonly title: string;
  readonly subtitle?: string;
  readonly hankoText: string;
  readonly palette: UkiyoEPalette;
  readonly waveLayers?: number;
  readonly sunElevation?: number;
  readonly tempo?: number;
  readonly paperGrain?: number;
}

export interface VcgComponentPropsById {
  readonly "vcg.vector.path-morph": VcgVectorPathMorphProps;
  readonly "vcg.type.kinetic": VcgKineticTypeProps;
  readonly "vcg.chart.animated": VcgAnimatedChartProps;
  readonly "vcg.ui.showcase": VcgUiShowcaseProps;
  readonly "vcg.sdf.field2d": VcgSdfField2dProps;
  readonly "vcg.material.glass": VcgMaterialGlassProps;
  readonly "vcg.material.liquid-sdf": VcgMaterialLiquidSdfProps;
  readonly "vcg.post.cinematic-chain": VcgPostCinematicChainProps;
  readonly "vcg.paper.illustrated": VcgPaperIllustratedProps;
  readonly "vcg.particle.analytic2d": VcgParticleAnalytic2dProps;
  readonly "vcg.water.surface": VcgWaterSurfaceProps;
  readonly "vcg.material.pbr-surface": VcgMaterialPbrSurfaceProps;
  readonly "vcg.character.rig": VcgCharacterRigProps;
  readonly "vcg.vector.scene": VcgVectorSceneProps;
  readonly "vcg.art.cel-anime": VcgCelAnimeProps;
  readonly "vcg.art.art-deco": VcgArtDecoProps;
  readonly "vcg.art.ukiyo-e": VcgUkiyoEProps;
}

/* ----------------------------------------------- parameter-domain schemas */

const COMMON_LAYER_PARAMETERS: readonly ContentComponentParameter[] = [
  { name: "width", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
  { name: "height", kind: "number", minimum: 1, maximum: CONTENT_MAX_DIMENSION },
  {
    name: "x",
    kind: "number",
    optional: true,
    default: 0,
    minimum: -VCG_MAX_OFFSET,
    maximum: VCG_MAX_OFFSET,
  },
  {
    name: "y",
    kind: "number",
    optional: true,
    default: 0,
    minimum: -VCG_MAX_OFFSET,
    maximum: VCG_MAX_OFFSET,
  },
  {
    name: "zIndex",
    kind: "number",
    optional: true,
    default: 0,
    minimum: VCG_Z_INDEX_BOUND.minimum,
    maximum: VCG_Z_INDEX_BOUND.maximum,
  },
  { name: "opacity", kind: "number", optional: true, default: 1, minimum: 0, maximum: 1 },
  {
    name: "blendMode",
    kind: "enum",
    enumValues: VCG_BLEND_MODES,
    optional: true,
    default: "normal",
  },
  { name: "background", kind: "string", optional: true },
  { name: "durationInFrames", kind: "number", optional: true, minimum: 1, maximum: 108_000 },
  { name: "assetsLoaded", kind: "boolean", optional: true, default: true },
];

function vcgParams(
  entries: readonly ContentComponentParameter[],
): readonly ContentComponentParameter[] {
  return Object.freeze(entries);
}

export const VCG_COMPONENT_PARAMETERS: Readonly<
  Record<VcgComponentId, readonly ContentComponentParameter[]>
> = Object.freeze({
  "vcg.vector.path-morph": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    { name: "fromShape", kind: "enum", enumValues: VCG_VECTOR_SHAPES },
    { name: "toShape", kind: "enum", enumValues: VCG_VECTOR_SHAPES },
    { name: "fromFill", kind: "string", optional: true, default: "#38bdf8" },
    { name: "toFill", kind: "string", optional: true, default: "#a855f7" },
    { name: "strokeColor", kind: "string", optional: true, default: "#f8fafc" },
    { name: "strokeWidth", kind: "number", optional: true, default: 3, minimum: 0, maximum: 64 },
    { name: "trimStart", kind: "number", optional: true, default: 0, minimum: 0, maximum: 1 },
    { name: "trimEnd", kind: "number", optional: true, default: 1, minimum: 0, maximum: 1 },
    { name: "morphFrames", kind: "number", optional: true, default: 45, minimum: 1, maximum: 3600 },
  ]),
  "vcg.type.kinetic": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    { name: "headline", kind: "text", maxLength: 500 },
    { name: "subhead", kind: "text", optional: true, maxLength: 1000 },
    { name: "logoAssetHash", kind: "cas-address", optional: true },
    { name: "fontAssetHash", kind: "cas-address", optional: true },
    {
      name: "splitUnit",
      kind: "enum",
      enumValues: VCG_KINETIC_UNITS,
      optional: true,
      default: "word",
    },
    {
      name: "staggerFrames",
      kind: "number",
      optional: true,
      default: 2,
      minimum: 0,
      maximum: 60,
    },
    {
      name: "revealFrames",
      kind: "number",
      optional: true,
      default: 14,
      minimum: 1,
      maximum: 600,
    },
    { name: "fontSize", kind: "number", optional: true, default: 44, minimum: 10, maximum: 240 },
    {
      name: "fontWeight",
      kind: "number",
      optional: true,
      default: 700,
      minimum: 300,
      maximum: 900,
    },
    {
      name: "align",
      kind: "enum",
      enumValues: VCG_TEXT_ALIGNS,
      optional: true,
      default: "left",
    },
    { name: "color", kind: "string", optional: true, default: "#f8fafc" },
    { name: "accentColor", kind: "string", optional: true, default: "#38bdf8" },
    { name: "counter", kind: "structure", optional: true },
  ]),
  "vcg.chart.animated": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    { name: "chartType", kind: "enum", enumValues: VCG_ANIMATED_CHART_TYPES },
    { name: "series", kind: "structure" },
    { name: "axis", kind: "structure" },
    { name: "categories", kind: "structure", optional: true },
    {
      name: "revealFrames",
      kind: "number",
      optional: true,
      default: 36,
      minimum: 1,
      maximum: 3600,
    },
    { name: "showGrid", kind: "boolean", optional: true, default: true },
    { name: "showValueLabels", kind: "boolean", optional: true, default: true },
    { name: "smoothCurve", kind: "boolean", optional: true, default: true },
    { name: "callout", kind: "structure", optional: true },
  ]),
  "vcg.ui.showcase": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    { name: "title", kind: "text", maxLength: 240 },
    { name: "subtitle", kind: "text", optional: true, maxLength: 400 },
    {
      name: "chrome",
      kind: "enum",
      enumValues: VCG_UI_CHROME_STYLES,
      optional: true,
      default: "macos",
    },
    { name: "assetHash", kind: "cas-address", optional: true },
    { name: "accentColor", kind: "string", optional: true, default: "#38bdf8" },
    { name: "focusBox", kind: "structure", optional: true },
    { name: "cursorFrom", kind: "structure", optional: true },
    { name: "cursorTo", kind: "structure", optional: true },
    {
      name: "clickAtFrame",
      kind: "number",
      optional: true,
      minimum: 0,
      maximum: 108_000,
    },
  ]),
  "vcg.sdf.field2d": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    {
      name: "preset",
      kind: "enum",
      enumValues: VCG_SDF_PRESETS,
      optional: true,
      default: "metaball-orbit",
    },
    { name: "nodeCount", kind: "number", optional: true, default: 5, minimum: 2, maximum: 12 },
    {
      name: "smoothRadius",
      kind: "number",
      optional: true,
      default: 0.28,
      minimum: 0.02,
      maximum: 1,
    },
    {
      name: "glowIntensity",
      kind: "number",
      optional: true,
      default: 0.85,
      minimum: 0,
      maximum: 3,
    },
    {
      name: "orbitSpeed",
      kind: "number",
      optional: true,
      default: 1,
      minimum: 0,
      maximum: 4,
    },
    { name: "primaryColor", kind: "string", optional: true, default: "#a855f7" },
    { name: "secondaryColor", kind: "string", optional: true, default: "#38bdf8" },
  ]),
  "vcg.material.glass": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    { name: "ior", kind: "number", optional: true, default: 1.52, minimum: 1.01, maximum: 2.6 },
    {
      name: "dispersion",
      kind: "number",
      optional: true,
      default: 0.035,
      minimum: 0,
      maximum: 0.25,
    },
    {
      name: "roughness",
      kind: "number",
      optional: true,
      default: 0.12,
      minimum: 0,
      maximum: 1,
    },
    { name: "frost", kind: "number", optional: true, default: 0.18, minimum: 0, maximum: 1 },
    { name: "tiltDeg", kind: "number", optional: true, default: 16, minimum: -60, maximum: 60 },
    { name: "orbitSpeed", kind: "number", optional: true, default: 1, minimum: 0, maximum: 4 },
    { name: "tintColor", kind: "string", optional: true, default: "#38bdf8" },
    { name: "rimColor", kind: "string", optional: true, default: "#22d3ee" },
    { name: "cardTitle", kind: "text", optional: true, maxLength: 160 },
  ]),
  "vcg.material.liquid-sdf": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    {
      name: "absorptionSigma",
      kind: "number",
      optional: true,
      default: 1.8,
      minimum: 0.05,
      maximum: 8,
    },
    {
      name: "viscosity",
      kind: "number",
      optional: true,
      default: 0.36,
      minimum: 0.05,
      maximum: 1,
    },
    { name: "blobCount", kind: "number", optional: true, default: 5, minimum: 2, maximum: 8 },
    {
      name: "emblemShape",
      kind: "enum",
      enumValues: VCG_LIQUID_EMBLEMS,
      optional: true,
      default: "ring",
    },
    { name: "liquidColor", kind: "string", optional: true, default: "#a855f7" },
    { name: "coreColor", kind: "string", optional: true, default: "#ec4899" },
    {
      name: "morphFrames",
      kind: "number",
      optional: true,
      default: 36,
      minimum: 1,
      maximum: 3600,
    },
  ]),
  "vcg.post.cinematic-chain": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    {
      name: "bloomStrength",
      kind: "number",
      optional: true,
      default: 0.45,
      minimum: 0,
      maximum: 2,
    },
    {
      name: "bloomThreshold",
      kind: "number",
      optional: true,
      default: 0.65,
      minimum: 0,
      maximum: 1,
    },
    {
      name: "toneMapping",
      kind: "enum",
      enumValues: VCG_TONE_MAPPINGS,
      optional: true,
      default: "agx",
    },
    { name: "vignette", kind: "number", optional: true, default: 0.32, minimum: 0, maximum: 1 },
    {
      name: "ditherStrength",
      kind: "number",
      optional: true,
      default: 0.5,
      minimum: 0,
      maximum: 2,
    },
    {
      name: "grainAmount",
      kind: "number",
      optional: true,
      default: 0.035,
      minimum: 0,
      maximum: 0.25,
    },
    { name: "tintColor", kind: "string", optional: true, default: "#38bdf8" },
  ]),
  "vcg.paper.illustrated": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    {
      name: "paperStyle",
      kind: "enum",
      enumValues: VCG_PAPER_STYLES,
      optional: true,
      default: "watercolor",
    },
    { name: "paperColor", kind: "string", optional: true, default: "#f5efe6" },
    { name: "inkColor", kind: "string", optional: true, default: "#1e293b" },
    { name: "accentInkColor", kind: "string", optional: true, default: "#c2410c" },
    { name: "grainScale", kind: "number", optional: true, default: 1, minimum: 0.2, maximum: 4 },
    { name: "inkBleed", kind: "number", optional: true, default: 0.35, minimum: 0, maximum: 1 },
    {
      name: "misregisterPx",
      kind: "number",
      optional: true,
      default: 3,
      minimum: 0,
      maximum: 24,
    },
    { name: "boilFps", kind: "number", optional: true, default: 0, minimum: 0, maximum: 24 },
  ]),
  "vcg.particle.analytic2d": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    {
      name: "preset",
      kind: "enum",
      enumValues: VCG_PARTICLE_PRESETS,
      optional: true,
      default: "dust",
    },
    { name: "count", kind: "number", optional: true, default: 36, minimum: 4, maximum: 256 },
    { name: "speed", kind: "number", optional: true, default: 1, minimum: 0, maximum: 5 },
    { name: "drift", kind: "number", optional: true, default: 0.4, minimum: 0, maximum: 2 },
    { name: "sizePx", kind: "number", optional: true, default: 6, minimum: 1, maximum: 48 },
    { name: "primaryColor", kind: "string", optional: true, default: "#fde68a" },
    { name: "secondaryColor", kind: "string", optional: true, default: "#38bdf8" },
  ]),
  "vcg.water.surface": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    {
      name: "profile",
      kind: "enum",
      enumValues: VCG_WATER_PROFILES,
      optional: true,
      default: "still-pond",
    },
    {
      name: "waveAmplitude",
      kind: "number",
      optional: true,
      default: 0.32,
      minimum: 0.01,
      maximum: 1.5,
    },
    {
      name: "choppiness",
      kind: "number",
      optional: true,
      default: 0.45,
      minimum: 0,
      maximum: 1.2,
    },
    { name: "flowSpeed", kind: "number", optional: true, default: 0.65, minimum: 0, maximum: 4 },
    {
      name: "depthMeters",
      kind: "number",
      optional: true,
      default: 2.4,
      minimum: 0.2,
      maximum: 20,
    },
    {
      name: "sunElevationDeg",
      kind: "number",
      optional: true,
      default: 28,
      minimum: 5,
      maximum: 85,
    },
    {
      name: "mistDensity",
      kind: "number",
      optional: true,
      default: 0.28,
      minimum: 0,
      maximum: 1,
    },
    {
      name: "shorePosition",
      kind: "number",
      optional: true,
      default: 0.24,
      minimum: 0,
      maximum: 0.65,
    },
    { name: "waterColor", kind: "string", optional: true, default: "#0f766e" },
    { name: "bankColor", kind: "string", optional: true, default: "#44403c" },
    { name: "skyColor", kind: "string", optional: true, default: "#bae6fd" },
  ]),
  "vcg.material.pbr-surface": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    {
      name: "finish",
      kind: "enum",
      enumValues: VCG_PBR_FINISHES,
      optional: true,
      default: "brushed-metal",
    },
    { name: "metallic", kind: "number", optional: true, default: 0.88, minimum: 0, maximum: 1 },
    {
      name: "roughness",
      kind: "number",
      optional: true,
      default: 0.22,
      minimum: 0.02,
      maximum: 1,
    },
    { name: "anisotropy", kind: "number", optional: true, default: 0.65, minimum: 0, maximum: 1 },
    { name: "clearcoat", kind: "number", optional: true, default: 0.4, minimum: 0, maximum: 1 },
    { name: "vaporAmount", kind: "number", optional: true, default: 0.25, minimum: 0, maximum: 1 },
    {
      name: "lightAngleDeg",
      kind: "number",
      optional: true,
      default: 35,
      minimum: -180,
      maximum: 180,
    },
    { name: "baseColor", kind: "string", optional: true, default: "#94a3b8" },
    { name: "accentColor", kind: "string", optional: true, default: "#38bdf8" },
  ]),
  "vcg.character.rig": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    {
      name: "rigFamily",
      kind: "enum",
      enumValues: VCG_CHARACTER_RIG_FAMILIES,
      optional: true,
      default: "vm-humanoid-v1",
    },
    {
      name: "look",
      kind: "enum",
      enumValues: VCG_CHARACTER_LOOKS,
      optional: true,
      default: "presenter-slate",
    },
    {
      name: "action",
      kind: "enum",
      enumValues: VCG_CHARACTER_ACTIONS,
      optional: true,
      default: "explain",
    },
    { name: "speed", kind: "number", optional: true, default: 1, minimum: 0.25, maximum: 3 },
    { name: "accentColor", kind: "string", optional: true, default: "#38bdf8" },
    { name: "caption", kind: "string", optional: true, maxLength: CONTENT_MAX_TEXT_LENGTH },
    { name: "seed", kind: "number", optional: true, default: 1, minimum: 0, maximum: 1_000_000 },
    {
      name: "appearanceId",
      kind: "enum",
      enumValues: VCG_CHARACTER_APPEARANCE_IDS,
      optional: true,
    },
    { name: "actionSequence", kind: "structure", optional: true },
    { name: "blendFrames", kind: "number", optional: true, default: 0, minimum: 0, maximum: 240 },
    { name: "propBinding", kind: "structure", optional: true },
    { name: "energyLipsync", kind: "structure", optional: true },
    { name: "instanceKey", kind: "string", optional: true },
  ]),
  "vcg.vector.scene": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    { name: "scene", kind: "structure" },
    { name: "title", kind: "string", optional: true, maxLength: CONTENT_MAX_TEXT_LENGTH },
    { name: "subtitle", kind: "string", optional: true, maxLength: CONTENT_MAX_TEXT_LENGTH },
    { name: "speed", kind: "number", optional: true, default: 1, minimum: 0.25, maximum: 3 },
    // A04: host-assigned instance namespace for internal SVG id isolation. It is
    // a declarative string, not a model-authored code slot, and it is never used
    // as a resource path.
    { name: "instanceKey", kind: "string", optional: true, maxLength: 128 },
  ]),
  "vcg.art.cel-anime": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    { name: "title", kind: "text", maxLength: ART_STYLE_BOUNDS.titleMaxLength },
    {
      name: "subtitle",
      kind: "text",
      optional: true,
      maxLength: ART_STYLE_BOUNDS.subtitleMaxLength,
    },
    { name: "palette", kind: "structure" },
    {
      name: "motif",
      kind: "enum",
      enumValues: VCG_ART_CEL_MOTIFS,
      optional: true,
      default: "sakura",
    },
    {
      name: "particleCount",
      kind: "number",
      optional: true,
      default: 40,
      minimum: ART_STYLE_BOUNDS.particleCount.minimum,
      maximum: ART_STYLE_BOUNDS.particleCount.maximum,
    },
    {
      name: "tempo",
      kind: "number",
      optional: true,
      default: 1,
      minimum: ART_STYLE_BOUNDS.tempo.minimum,
      maximum: ART_STYLE_BOUNDS.tempo.maximum,
    },
    {
      name: "halationIntensity",
      kind: "number",
      optional: true,
      default: 0.35,
      minimum: ART_STYLE_BOUNDS.halationIntensity.minimum,
      maximum: ART_STYLE_BOUNDS.halationIntensity.maximum,
    },
  ]),
  "vcg.art.art-deco": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    { name: "title", kind: "text", maxLength: ART_STYLE_BOUNDS.titleMaxLength },
    {
      name: "subtitle",
      kind: "text",
      optional: true,
      maxLength: ART_STYLE_BOUNDS.subtitleMaxLength,
    },
    { name: "palette", kind: "structure" },
    {
      name: "rayCount",
      kind: "number",
      optional: true,
      default: 28,
      minimum: ART_STYLE_BOUNDS.rayCount.minimum,
      maximum: ART_STYLE_BOUNDS.rayCount.maximum,
    },
    {
      name: "archLayers",
      kind: "number",
      optional: true,
      default: 4,
      minimum: ART_STYLE_BOUNDS.archLayers.minimum,
      maximum: ART_STYLE_BOUNDS.archLayers.maximum,
    },
    {
      name: "sheenSpeed",
      kind: "number",
      optional: true,
      default: 1,
      minimum: ART_STYLE_BOUNDS.sheenSpeed.minimum,
      maximum: ART_STYLE_BOUNDS.sheenSpeed.maximum,
    },
    {
      name: "tempo",
      kind: "number",
      optional: true,
      default: 1,
      minimum: ART_STYLE_BOUNDS.tempo.minimum,
      maximum: ART_STYLE_BOUNDS.tempo.maximum,
    },
  ]),
  "vcg.art.ukiyo-e": vcgParams([
    ...COMMON_LAYER_PARAMETERS,
    { name: "title", kind: "text", maxLength: ART_STYLE_BOUNDS.titleMaxLength },
    {
      name: "subtitle",
      kind: "text",
      optional: true,
      maxLength: ART_STYLE_BOUNDS.subtitleMaxLength,
    },
    { name: "hankoText", kind: "text", maxLength: ART_STYLE_BOUNDS.hankoTextMaxLength },
    { name: "palette", kind: "structure" },
    {
      name: "waveLayers",
      kind: "number",
      optional: true,
      default: 4,
      minimum: ART_STYLE_BOUNDS.waveLayers.minimum,
      maximum: ART_STYLE_BOUNDS.waveLayers.maximum,
    },
    {
      name: "sunElevation",
      kind: "number",
      optional: true,
      default: 30,
      minimum: ART_STYLE_BOUNDS.sunElevation.minimum,
      maximum: ART_STYLE_BOUNDS.sunElevation.maximum,
    },
    {
      name: "tempo",
      kind: "number",
      optional: true,
      default: 1,
      minimum: ART_STYLE_BOUNDS.tempo.minimum,
      maximum: ART_STYLE_BOUNDS.tempo.maximum,
    },
    {
      name: "paperGrain",
      kind: "number",
      optional: true,
      default: 0.4,
      minimum: ART_STYLE_BOUNDS.paperGrain.minimum,
      maximum: ART_STYLE_BOUNDS.paperGrain.maximum,
    },
  ]),
});

/* --------------------------------------------------- fail-closed validator */

const CAS_ADDRESS = /^sha256:[0-9a-f]{64}$/;
const SAFE_HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const EXTERNAL_SCHEME =
  /(?:https?|wss?|ftp|file):\/\/|(?:^|[\s"'(=])(?:javascript|vbscript|data|blob):/i;
const PATH_LIKE = /(?:^|[^0-9a-z_])(?:\/|\\|\.\.\/|\.\.\\|[a-z]:[\\/])/i;
const SCRIPT_LIKE =
  /<[a-z!/]|<\/script|javascript:|=>|\brequire\s*\(|\bfunction\s*\(|;\s*(?:rm|cat|curl|wget|sh|bash)\b|#version\b|\bvoid\s+main\s*\(|\bgl_(?:Frag|Position)\b/i;

const COLOR_PARAM_NAMES = new Set([
  "background",
  "fromFill",
  "toFill",
  "strokeColor",
  "color",
  "accentColor",
  "primaryColor",
  "secondaryColor",
  "tintColor",
  "rimColor",
  "liquidColor",
  "coreColor",
  "paperColor",
  "inkColor",
  "accentInkColor",
  "waterColor",
  "bankColor",
  "skyColor",
  "baseColor",
]);

function isSafeColorToken(value: string, allowTransparent: boolean): boolean {
  if (allowTransparent && value === "transparent") {
    return true;
  }
  return SAFE_HEX_COLOR.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPathOrExternalUrl(value: string): boolean {
  const trimmed = value.trim();
  return EXTERNAL_SCHEME.test(trimmed) || trimmed.startsWith("//") || PATH_LIKE.test(trimmed);
}

function checkAllowedNestedKeys(
  record: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  basePath: string,
  issues: ContentComponentIssue[],
): void {
  for (const k of Object.keys(record)) {
    if (!allowedKeys.has(k)) {
      issues.push({
        path: `${basePath}.${k}`,
        code: "CONTENT_PARAM_UNDECLARED",
        message: `${basePath}.${k} is not declared`,
      });
    }
  }
}

function checkSafeDisplayText(
  path: string,
  value: unknown,
  maxLength: number,
  allowEmpty: boolean,
  issues: ContentComponentIssue[],
): void {
  if (typeof value !== "string" || (!allowEmpty && value.length === 0)) {
    issues.push({
      path,
      code: "CONTENT_PARAM_TYPE",
      message: `${path} must be a ${allowEmpty ? "string" : "non-empty string"}`,
    });
    return;
  }
  if (EXTERNAL_SCHEME.test(value) || SCRIPT_LIKE.test(value)) {
    issues.push({
      path,
      code: EXTERNAL_SCHEME.test(value) ? "CONTENT_PARAM_PATH" : "CONTENT_PARAM_SCRIPT",
      message: `${path} must not contain external URLs, URI schemes, or executable script tokens`,
    });
    return;
  }
  if (value.length > maxLength) {
    issues.push({
      path,
      code: "CONTENT_PARAM_TEXT_TOO_LONG",
      message: `${path} length ${value.length} exceeds cap ${maxLength}`,
    });
  }
}

const COUNTER_ALLOWED_KEYS = new Set(["from", "to", "decimals", "prefix", "suffix"]);
const SERIES_ALLOWED_KEYS = new Set(["name", "values", "color"]);
const AXIS_ALLOWED_KEYS = new Set(["xLabel", "yLabel", "min", "max"]);
const CALLOUT_ALLOWED_KEYS = new Set(["seriesIndex", "pointIndex", "label"]);
const FOCUS_BOX_ALLOWED_KEYS = new Set(["x", "y", "width", "height"]);
const CURSOR_PT_ALLOWED_KEYS = new Set(["x", "y"]);

function checkVcgScalar(
  parameter: ContentComponentParameter,
  value: unknown,
  issues: ContentComponentIssue[],
): void {
  const path = `params.${parameter.name}`;
  switch (parameter.kind) {
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        issues.push({
          path,
          code: "CONTENT_PARAM_TYPE",
          message: `${path} must be a finite number`,
        });
        return;
      }
      if (parameter.name === "zIndex" && !Number.isInteger(value)) {
        issues.push({
          path,
          code: "CONTENT_PARAM_TYPE",
          message: `${path} must be an integer`,
        });
        return;
      }
      if (typeof parameter.minimum === "number" && value < parameter.minimum) {
        issues.push({
          path,
          code: "CONTENT_PARAM_OUT_OF_RANGE",
          message: `${path} must be >= ${parameter.minimum}, got ${value}`,
        });
      }
      if (typeof parameter.maximum === "number" && value > parameter.maximum) {
        issues.push({
          path,
          code: "CONTENT_PARAM_OUT_OF_RANGE",
          message: `${path} must be <= ${parameter.maximum}, got ${value}`,
        });
      }
      return;
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        issues.push({
          path,
          code: "CONTENT_PARAM_TYPE",
          message: `${path} must be a boolean`,
        });
      }
      return;
    }
    case "string": {
      if (typeof value !== "string") {
        issues.push({
          path,
          code: "CONTENT_PARAM_TYPE",
          message: `${path} must be a string`,
        });
        return;
      }
      if (SCRIPT_LIKE.test(value)) {
        issues.push({
          path,
          code: "CONTENT_PARAM_SCRIPT",
          message: `${path} must not contain executable script, HTML, or GLSL tokens`,
        });
        return;
      }
      if (isPathOrExternalUrl(value)) {
        issues.push({
          path,
          code: "CONTENT_PARAM_PATH",
          message: `${path} must not be a filesystem path or external URL`,
        });
        return;
      }
      if (
        COLOR_PARAM_NAMES.has(parameter.name) &&
        !isSafeColorToken(value, parameter.name === "background")
      ) {
        issues.push({
          path,
          code: "CONTENT_PARAM_TYPE",
          message: `${path} must be a canonical hex color (#RGB or #RRGGBB)${
            parameter.name === "background" ? ' or "transparent"' : ""
          }`,
        });
      }
      return;
    }
    case "text": {
      const cap = parameter.maxLength ?? CONTENT_MAX_TEXT_LENGTH;
      checkSafeDisplayText(path, value, cap, parameter.optional === true, issues);
      return;
    }
    case "enum": {
      const allowed = parameter.enumValues ?? [];
      if (typeof value !== "string" || !allowed.includes(value)) {
        const looksScript = typeof value === "string" && SCRIPT_LIKE.test(value);
        const looksPath = typeof value === "string" && isPathOrExternalUrl(value);
        issues.push({
          path,
          code: looksScript
            ? "CONTENT_PARAM_SCRIPT"
            : looksPath
              ? "CONTENT_PARAM_PATH"
              : "CONTENT_PARAM_UNKNOWN_ENUM",
          message: `${path} must be one of ${allowed.map((v) => JSON.stringify(v)).join(" | ")}`,
        });
      }
      return;
    }
    case "cas-address": {
      if (typeof value !== "string") {
        issues.push({
          path,
          code: "CONTENT_PARAM_TYPE",
          message: `${path} must be a sha256:<hex> string`,
        });
        return;
      }
      if (isPathOrExternalUrl(value) || !CAS_ADDRESS.test(value)) {
        issues.push({
          path,
          code: isPathOrExternalUrl(value) ? "CONTENT_PARAM_PATH" : "CONTENT_PARAM_TYPE",
          message: `${path} must be a canonical sha256:<64-hex> CAS address`,
        });
      }
      return;
    }
    case "structure":
      return;
  }
}

function checkUnitNumber(
  path: string,
  value: unknown,
  issues: ContentComponentIssue[],
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    issues.push({ path, code: "CONTENT_PARAM_TYPE", message: `${path} must be a finite number` });
    return null;
  }
  if (value < 0 || value > 1) {
    issues.push({
      path,
      code: "CONTENT_PARAM_OUT_OF_RANGE",
      message: `${path} must be within [0, 1], got ${value}`,
    });
    return null;
  }
  return value;
}

const CHARACTER_APPEARANCE_BY_ID = new Map(
  BUILTIN_CHARACTER_APPEARANCES.map((appearance) => [appearance.id, appearance]),
);
const CHARACTER_CLIP_BY_ID = new Map(BUILTIN_MOTION_CLIPS.map((clip) => [clip.id, clip]));
const CHARACTER_ACTION_SLOT_KEYS = new Set(["clipId", "startFrame", "blendFrames"]);
const CHARACTER_PROP_BINDING_KEYS = new Set(["socket", "propKind", "scale", "offsetX", "offsetY"]);
const CHARACTER_ENERGY_LIPSYNC_KEYS = new Set(["kind", "samples"]);
const MAX_ACTION_SEQUENCE_LENGTH = 64;
const MAX_ENERGY_SAMPLES = 4096;

/**
 * Closed-schema structural validation for the additive multi-rig params.
 *
 * Legacy `action`/`look` params are untouched; these nested objects are only
 * present on multi-rig calls and fail closed on unknown keys, unknown catalog
 * ids, incompatible `(appearance, clip)` pairs and non-unit energy samples.
 */
function checkCharacterRigStructures(
  params: Record<string, unknown>,
  issues: ContentComponentIssue[],
): void {
  let family: RigFamily | undefined;
  const appearanceId = params["appearanceId"];
  if (typeof appearanceId === "string") {
    const appearance = CHARACTER_APPEARANCE_BY_ID.get(appearanceId);
    if (appearance !== undefined) family = appearance.rigFamily;
  }
  const rigFamilyValue = params["rigFamily"];
  if (
    typeof rigFamilyValue === "string" &&
    (RIG_FAMILIES as readonly string[]).includes(rigFamilyValue)
  ) {
    family = rigFamilyValue as RigFamily;
  }
  if (
    typeof appearanceId === "string" &&
    typeof rigFamilyValue === "string" &&
    rigFamilyValue !== "vm-humanoid-v1"
  ) {
    const appearance = CHARACTER_APPEARANCE_BY_ID.get(appearanceId);
    if (appearance !== undefined && appearance.rigFamily !== rigFamilyValue) {
      issues.push({
        path: "params.rigFamily",
        code: "CONTENT_PARAM_STRUCTURE",
        message: `params.rigFamily ${JSON.stringify(rigFamilyValue)} does not match appearance ${JSON.stringify(appearanceId)} (${appearance.rigFamily})`,
      });
    }
  }

  const sequence = params["actionSequence"];
  if (sequence !== undefined) {
    if (!Array.isArray(sequence)) {
      issues.push({
        path: "params.actionSequence",
        code: "CONTENT_PARAM_TYPE",
        message: "params.actionSequence must be an array of clip slots",
      });
    } else if (sequence.length === 0 || sequence.length > MAX_ACTION_SEQUENCE_LENGTH) {
      issues.push({
        path: "params.actionSequence",
        code: "CONTENT_PARAM_OUT_OF_RANGE",
        message: `params.actionSequence must contain 1..${MAX_ACTION_SEQUENCE_LENGTH} slots`,
      });
    } else {
      // When neither an appearance nor a multi-rig family is named, the first
      // clip's leading family is the implied appearance family (matching the
      // renderer's fallback); every later clip must still be compatible.
      if (family === undefined) {
        const firstSlot = sequence[0];
        if (isRecord(firstSlot)) {
          const firstClipId = firstSlot["clipId"];
          const firstClip =
            typeof firstClipId === "string" ? CHARACTER_CLIP_BY_ID.get(firstClipId) : undefined;
          family = firstClip?.rigFamilies[0];
        }
      }
      sequence.forEach((slot, index) => {
        const path = `params.actionSequence[${index}]`;
        if (!isRecord(slot)) {
          issues.push({ path, code: "CONTENT_PARAM_TYPE", message: `${path} must be an object` });
          return;
        }
        checkAllowedNestedKeys(slot, CHARACTER_ACTION_SLOT_KEYS, path, issues);
        const clipId = slot["clipId"];
        const clip = typeof clipId === "string" ? CHARACTER_CLIP_BY_ID.get(clipId) : undefined;
        if (clip === undefined) {
          issues.push({
            path: `${path}.clipId`,
            code: "CONTENT_PARAM_UNKNOWN_ENUM",
            message: `${path}.clipId must be one of ${[...CHARACTER_CLIP_BY_ID.keys()].join(" | ")}`,
          });
        } else if (family !== undefined && !clip.rigFamilies.includes(family)) {
          issues.push({
            path: `${path}.clipId`,
            code: "CONTENT_PARAM_STRUCTURE",
            message: `clip ${JSON.stringify(clipId)} supports ${clip.rigFamilies.join(", ")} but the appearance is ${family}`,
          });
        }
        const startFrame = slot["startFrame"];
        if (
          typeof startFrame !== "number" ||
          !Number.isInteger(startFrame) ||
          startFrame < 0 ||
          startFrame > 1_000_000
        ) {
          issues.push({
            path: `${path}.startFrame`,
            code: "CONTENT_PARAM_OUT_OF_RANGE",
            message: `${path}.startFrame must be an integer within [0, 1000000]`,
          });
        }
        const blendFrames = slot["blendFrames"];
        if (
          blendFrames !== undefined &&
          (typeof blendFrames !== "number" ||
            !Number.isInteger(blendFrames) ||
            blendFrames < 0 ||
            blendFrames > 240)
        ) {
          issues.push({
            path: `${path}.blendFrames`,
            code: "CONTENT_PARAM_OUT_OF_RANGE",
            message: `${path}.blendFrames must be an integer within [0, 240]`,
          });
        }
      });
    }
  }

  const propBinding = params["propBinding"];
  if (propBinding !== undefined) {
    const path = "params.propBinding";
    if (!isRecord(propBinding)) {
      issues.push({ path, code: "CONTENT_PARAM_TYPE", message: `${path} must be an object` });
    } else {
      checkAllowedNestedKeys(propBinding, CHARACTER_PROP_BINDING_KEYS, path, issues);
      const socket = propBinding["socket"];
      if (
        typeof socket !== "string" ||
        !(CHARACTER_SOCKET_IDS as readonly string[]).includes(socket)
      ) {
        issues.push({
          path: `${path}.socket`,
          code: "CONTENT_PARAM_UNKNOWN_ENUM",
          message: `${path}.socket must be one of ${CHARACTER_SOCKET_IDS.join(" | ")}`,
        });
      }
      const propKind = propBinding["propKind"];
      if (typeof propKind !== "string" || !(PROP_KINDS as readonly string[]).includes(propKind)) {
        issues.push({
          path: `${path}.propKind`,
          code: "CONTENT_PARAM_UNKNOWN_ENUM",
          message: `${path}.propKind must be one of ${PROP_KINDS.join(" | ")}`,
        });
      }
      const scale = propBinding["scale"];
      if (
        scale !== undefined &&
        (typeof scale !== "number" || !Number.isFinite(scale) || scale <= 0 || scale > 20)
      ) {
        issues.push({
          path: `${path}.scale`,
          code: "CONTENT_PARAM_OUT_OF_RANGE",
          message: `${path}.scale must be a finite number within (0, 20]`,
        });
      }
      for (const key of ["offsetX", "offsetY"] as const) {
        const value = propBinding[key];
        if (
          value !== undefined &&
          (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 4096)
        ) {
          issues.push({
            path: `${path}.${key}`,
            code: "CONTENT_PARAM_OUT_OF_RANGE",
            message: `${path}.${key} must be a finite number within [-4096, 4096]`,
          });
        }
      }
    }
  }

  const energy = params["energyLipsync"];
  if (energy !== undefined) {
    const path = "params.energyLipsync";
    if (!isRecord(energy)) {
      issues.push({ path, code: "CONTENT_PARAM_TYPE", message: `${path} must be an object` });
    } else {
      checkAllowedNestedKeys(energy, CHARACTER_ENERGY_LIPSYNC_KEYS, path, issues);
      if (energy["kind"] !== "energy-amplitude") {
        issues.push({
          path: `${path}.kind`,
          code: "CONTENT_PARAM_UNKNOWN_ENUM",
          message: `${path}.kind must be "energy-amplitude"`,
        });
      }
      const samples = energy["samples"];
      if (!Array.isArray(samples)) {
        issues.push({
          path: `${path}.samples`,
          code: "CONTENT_PARAM_TYPE",
          message: `${path}.samples must be an array`,
        });
      } else if (samples.length === 0 || samples.length > MAX_ENERGY_SAMPLES) {
        issues.push({
          path: `${path}.samples`,
          code: "CONTENT_PARAM_OUT_OF_RANGE",
          message: `${path}.samples must contain 1..${MAX_ENERGY_SAMPLES} values`,
        });
      } else {
        samples.forEach((sample, index) => {
          if (typeof sample !== "number" || !Number.isFinite(sample) || sample < 0 || sample > 1) {
            issues.push({
              path: `${path}.samples[${index}]`,
              code: "CONTENT_PARAM_OUT_OF_RANGE",
              message: `${path}.samples[${index}] must be a finite value within [0, 1]`,
            });
          }
        });
      }
    }
  }
}

function checkVcgStructural(
  id: VcgComponentId,
  params: Record<string, unknown>,
  issues: ContentComponentIssue[],
): void {
  switch (id) {
    case "vcg.vector.path-morph": {
      const trimStart = typeof params["trimStart"] === "number" ? params["trimStart"] : 0;
      const trimEnd = typeof params["trimEnd"] === "number" ? params["trimEnd"] : 1;
      if (trimStart > trimEnd) {
        issues.push({
          path: "params.trimStart",
          code: "CONTENT_PARAM_OUT_OF_RANGE",
          message: `params.trimStart (${trimStart}) must be <= params.trimEnd (${trimEnd})`,
        });
      }
      return;
    }
    case "vcg.type.kinetic": {
      const counter = params["counter"];
      if (counter !== undefined) {
        if (!isRecord(counter)) {
          issues.push({
            path: "params.counter",
            code: "CONTENT_PARAM_STRUCTURE",
            message: "params.counter must be an object",
          });
          return;
        }
        checkAllowedNestedKeys(counter, COUNTER_ALLOWED_KEYS, "params.counter", issues);
        if (typeof counter["from"] !== "number" || !Number.isFinite(counter["from"])) {
          issues.push({
            path: "params.counter.from",
            code: "CONTENT_PARAM_TYPE",
            message: "params.counter.from must be a finite number",
          });
        }
        if (typeof counter["to"] !== "number" || !Number.isFinite(counter["to"])) {
          issues.push({
            path: "params.counter.to",
            code: "CONTENT_PARAM_TYPE",
            message: "params.counter.to must be a finite number",
          });
        }
        if (
          counter["decimals"] !== undefined &&
          (typeof counter["decimals"] !== "number" ||
            !Number.isInteger(counter["decimals"]) ||
            counter["decimals"] < 0 ||
            counter["decimals"] > 6)
        ) {
          issues.push({
            path: "params.counter.decimals",
            code: "CONTENT_PARAM_OUT_OF_RANGE",
            message: "params.counter.decimals must be an integer in [0, 6]",
          });
        }
        for (const key of ["prefix", "suffix"] as const) {
          const val = counter[key];
          if (val !== undefined) {
            checkSafeDisplayText(`params.counter.${key}`, val, 24, true, issues);
          }
        }
      }
      return;
    }
    case "vcg.chart.animated": {
      const series = params["series"];
      if (!Array.isArray(series) || series.length === 0 || series.length > CONTENT_MAX_SERIES) {
        issues.push({
          path: "params.series",
          code:
            series && Array.isArray(series) && series.length > CONTENT_MAX_SERIES
              ? "CONTENT_PARAM_TOO_MANY"
              : "CONTENT_PARAM_STRUCTURE",
          message: `params.series must be a non-empty array of at most ${CONTENT_MAX_SERIES} series`,
        });
        return;
      }
      const seriesLengths: number[] = [];
      series.forEach((item, idx) => {
        const sp = `params.series[${idx}]`;
        if (!isRecord(item)) {
          issues.push({
            path: sp,
            code: "CONTENT_PARAM_STRUCTURE",
            message: `${sp} must be an object`,
          });
          seriesLengths.push(0);
          return;
        }
        checkAllowedNestedKeys(item, SERIES_ALLOWED_KEYS, sp, issues);
        checkSafeDisplayText(`${sp}.name`, item["name"], 120, false, issues);
        const vals = item["values"];
        if (
          !Array.isArray(vals) ||
          vals.length === 0 ||
          vals.length > CONTENT_MAX_POINTS_PER_SERIES
        ) {
          issues.push({
            path: `${sp}.values`,
            code: "CONTENT_PARAM_STRUCTURE",
            message: `${sp}.values must be 1..${CONTENT_MAX_POINTS_PER_SERIES} finite numbers`,
          });
          seriesLengths.push(0);
          return;
        }
        seriesLengths.push(vals.length);
        vals.forEach((v, vi) => {
          if (typeof v !== "number" || !Number.isFinite(v)) {
            issues.push({
              path: `${sp}.values[${vi}]`,
              code: "CONTENT_PARAM_TYPE",
              message: `${sp}.values[${vi}] must be a finite number`,
            });
          }
        });
        if (item["color"] !== undefined) {
          if (typeof item["color"] !== "string" || !isSafeColorToken(item["color"], false)) {
            issues.push({
              path: `${sp}.color`,
              code:
                typeof item["color"] === "string" && SCRIPT_LIKE.test(item["color"])
                  ? "CONTENT_PARAM_SCRIPT"
                  : "CONTENT_PARAM_TYPE",
              message: `${sp}.color must be a canonical hex color (#RGB or #RRGGBB)`,
            });
          }
        }
      });

      const axis = params["axis"];
      if (!isRecord(axis)) {
        issues.push({
          path: "params.axis",
          code: "CONTENT_PARAM_STRUCTURE",
          message: "params.axis must declare string xLabel and yLabel",
        });
      } else {
        checkAllowedNestedKeys(axis, AXIS_ALLOWED_KEYS, "params.axis", issues);
        checkSafeDisplayText("params.axis.xLabel", axis["xLabel"], 120, true, issues);
        checkSafeDisplayText("params.axis.yLabel", axis["yLabel"], 120, true, issues);
        const minVal = axis["min"];
        const maxVal = axis["max"];
        const minOk =
          minVal === undefined || (typeof minVal === "number" && Number.isFinite(minVal));
        const maxOk =
          maxVal === undefined || (typeof maxVal === "number" && Number.isFinite(maxVal));
        if (!minOk) {
          issues.push({
            path: "params.axis.min",
            code: "CONTENT_PARAM_TYPE",
            message: "params.axis.min must be a finite number",
          });
        }
        if (!maxOk) {
          issues.push({
            path: "params.axis.max",
            code: "CONTENT_PARAM_TYPE",
            message: "params.axis.max must be a finite number",
          });
        }
        if (
          typeof minVal === "number" &&
          Number.isFinite(minVal) &&
          typeof maxVal === "number" &&
          Number.isFinite(maxVal)
        ) {
          if (minVal >= maxVal) {
            issues.push({
              path: "params.axis.max",
              code: "CONTENT_PARAM_OUT_OF_RANGE",
              message: "params.axis.min must be strictly less than params.axis.max",
            });
          }
        }
        // Blueprint 10 §3 VCG-03: Bar charts MUST include zero baseline (`0 ∈ [min, max]`).
        if (params["chartType"] === "bar") {
          if (typeof minVal === "number" && Number.isFinite(minVal) && minVal > 0) {
            issues.push({
              path: "params.axis.min",
              code: "CONTENT_PARAM_OUT_OF_RANGE",
              message: "bar charts require zero baseline (params.axis.min must be <= 0)",
            });
          }
          if (typeof maxVal === "number" && Number.isFinite(maxVal) && maxVal < 0) {
            issues.push({
              path: "params.axis.max",
              code: "CONTENT_PARAM_OUT_OF_RANGE",
              message: "bar charts require zero baseline (params.axis.max must be >= 0)",
            });
          }
        }
      }

      const categories = params["categories"];
      if (categories !== undefined) {
        if (!Array.isArray(categories) || categories.length > CONTENT_MAX_POINTS_PER_SERIES) {
          issues.push({
            path: "params.categories",
            code: "CONTENT_PARAM_STRUCTURE",
            message: "params.categories must be an array of short label strings",
          });
        } else {
          categories.forEach((c, ci) => {
            checkSafeDisplayText(`params.categories[${ci}]`, c, 64, true, issues);
          });
        }
      }

      const callout = params["callout"];
      if (callout !== undefined) {
        if (!isRecord(callout)) {
          issues.push({
            path: "params.callout",
            code: "CONTENT_PARAM_STRUCTURE",
            message: "params.callout must be an object",
          });
        } else {
          checkAllowedNestedKeys(callout, CALLOUT_ALLOWED_KEYS, "params.callout", issues);
          const sIdx = callout["seriesIndex"];
          const pIdx = callout["pointIndex"];
          const targetSeriesLen =
            typeof sIdx === "number" &&
            Number.isInteger(sIdx) &&
            sIdx >= 0 &&
            sIdx < seriesLengths.length
              ? (seriesLengths[sIdx] ?? 0)
              : -1;
          if (
            typeof sIdx !== "number" ||
            !Number.isInteger(sIdx) ||
            sIdx < 0 ||
            sIdx >= series.length ||
            typeof pIdx !== "number" ||
            !Number.isInteger(pIdx) ||
            pIdx < 0 ||
            pIdx >= targetSeriesLen
          ) {
            issues.push({
              path: "params.callout",
              code: "CONTENT_PARAM_OUT_OF_RANGE",
              message:
                "params.callout must reference an in-bounds (seriesIndex, pointIndex) on the target series",
            });
          }
          checkSafeDisplayText("params.callout.label", callout["label"], 120, false, issues);
        }
      }
      return;
    }
    case "vcg.ui.showcase": {
      const focusBox = params["focusBox"];
      if (focusBox !== undefined) {
        if (!isRecord(focusBox)) {
          issues.push({
            path: "params.focusBox",
            code: "CONTENT_PARAM_STRUCTURE",
            message: "params.focusBox must be an object",
          });
        } else {
          checkAllowedNestedKeys(focusBox, FOCUS_BOX_ALLOWED_KEYS, "params.focusBox", issues);
          const fx = checkUnitNumber("params.focusBox.x", focusBox["x"], issues);
          const fy = checkUnitNumber("params.focusBox.y", focusBox["y"], issues);
          const fw = checkUnitNumber("params.focusBox.width", focusBox["width"], issues);
          const fh = checkUnitNumber("params.focusBox.height", focusBox["height"], issues);
          if (fx !== null && fw !== null && (fw <= 0 || fx + fw > 1.000001)) {
            issues.push({
              path: "params.focusBox.width",
              code: "CONTENT_PARAM_OUT_OF_RANGE",
              message: "params.focusBox width must be > 0 and x + width <= 1",
            });
          }
          if (fy !== null && fh !== null && (fh <= 0 || fy + fh > 1.000001)) {
            issues.push({
              path: "params.focusBox.height",
              code: "CONTENT_PARAM_OUT_OF_RANGE",
              message: "params.focusBox height must be > 0 and y + height <= 1",
            });
          }
        }
      }
      for (const ptKey of ["cursorFrom", "cursorTo"] as const) {
        const pt = params[ptKey];
        if (pt !== undefined) {
          if (!isRecord(pt)) {
            issues.push({
              path: `params.${ptKey}`,
              code: "CONTENT_PARAM_STRUCTURE",
              message: `params.${ptKey} must be { x, y }`,
            });
          } else {
            checkAllowedNestedKeys(pt, CURSOR_PT_ALLOWED_KEYS, `params.${ptKey}`, issues);
            checkUnitNumber(`params.${ptKey}.x`, pt["x"], issues);
            checkUnitNumber(`params.${ptKey}.y`, pt["y"], issues);
          }
        }
      }
      return;
    }
    case "vcg.sdf.field2d": {
      if (params["nodeCount"] !== undefined && !Number.isInteger(params["nodeCount"])) {
        issues.push({
          path: "params.nodeCount",
          code: "CONTENT_PARAM_TYPE",
          message: "params.nodeCount must be an integer",
        });
      }
      return;
    }
    case "vcg.material.liquid-sdf": {
      if (params["blobCount"] !== undefined && !Number.isInteger(params["blobCount"])) {
        issues.push({
          path: "params.blobCount",
          code: "CONTENT_PARAM_TYPE",
          message: "params.blobCount must be an integer",
        });
      }
      return;
    }
    case "vcg.particle.analytic2d": {
      if (params["count"] !== undefined && !Number.isInteger(params["count"])) {
        issues.push({
          path: "params.count",
          code: "CONTENT_PARAM_TYPE",
          message: "params.count must be an integer",
        });
      }
      return;
    }
    case "vcg.material.glass":
    case "vcg.post.cinematic-chain":
    case "vcg.paper.illustrated":
    case "vcg.water.surface":
    case "vcg.material.pbr-surface":
      return;
    case "vcg.character.rig": {
      checkCharacterRigStructures(params, issues);
      return;
    }
    case "vcg.art.cel-anime":
    case "vcg.art.art-deco":
    case "vcg.art.ukiyo-e": {
      // The nested palette is validated by the single authoritative art-style
      // schema (closed keys + canonical hex colors); top-level unknown keys are
      // already rejected by the caller.
      const paletteResult = validateArtPalette(id, params["palette"], "params.palette");
      for (const issue of paletteResult.issues) {
        issues.push({
          path: issue.path,
          code: "CONTENT_PARAM_STRUCTURE",
          message: issue.message,
        });
      }
      const integerKeys =
        id === "vcg.art.cel-anime"
          ? (["particleCount"] as const)
          : id === "vcg.art.art-deco"
            ? (["rayCount", "archLayers"] as const)
            : (["waveLayers"] as const);
      for (const key of integerKeys) {
        const value = params[key];
        if (value !== undefined && !Number.isInteger(value)) {
          issues.push({
            path: `params.${key}`,
            code: "CONTENT_PARAM_TYPE",
            message: `params.${key} must be an integer`,
          });
        }
      }
      return;
    }
    case "vcg.vector.scene": {
      const checked = validateVectorSceneData(params["scene"]);
      if (!checked.valid) {
        for (const issue of checked.issues) {
          issues.push({
            path: `params.${issue.path}`,
            code: "CONTENT_PARAM_STRUCTURE",
            message: issue.message,
          });
        }
      }
      return;
    }
  }
}

/** Validate one `vcg.*` component's parameters pure and fail-closed. */
export function validateVcgComponentParams(
  id: string,
  params: unknown,
): ContentComponentValidation {
  if (!isVcgComponentId(id)) {
    return {
      valid: false,
      issues: [
        {
          path: "id",
          code: "CONTENT_PARAM_UNKNOWN_COMPONENT",
          message: `${JSON.stringify(id)} is not a registered vcg component`,
        },
      ],
    };
  }
  if (!isRecord(params)) {
    return {
      valid: false,
      issues: [
        { path: "params", code: "CONTENT_PARAM_TYPE", message: "params must be a plain object" },
      ],
    };
  }
  const issues: ContentComponentIssue[] = [];
  const schema = VCG_COMPONENT_PARAMETERS[id];
  for (const parameter of schema) {
    const value = params[parameter.name];
    if (value === undefined) {
      if (parameter.optional === true) continue;
      issues.push({
        path: `params.${parameter.name}`,
        code: "CONTENT_PARAM_MISSING",
        message: `params.${parameter.name} is required and is missing`,
      });
      continue;
    }
    checkVcgScalar(parameter, value, issues);
  }
  const declared = new Set(schema.map((p) => p.name));
  for (const key of Object.keys(params)) {
    if (!declared.has(key)) {
      issues.push({
        path: `params.${key}`,
        code: "CONTENT_PARAM_UNDECLARED",
        message: `params.${key} is not a declared parameter of ${id}`,
      });
    }
  }
  if (issues.length === 0) {
    checkVcgStructural(id, params, issues);
  }
  if (issues.length > 0) {
    return { valid: false, issues: Object.freeze(issues) };
  }
  return { valid: true, issues: Object.freeze([]) };
}

/** Fail-closed assertion wrapper returning typed props for a `vcg.*` component. */
export function assertVcgComponentParams<Id extends VcgComponentId>(
  id: Id,
  params: unknown,
): VcgComponentPropsById[Id] {
  const res = validateVcgComponentParams(id, params);
  if (!res.valid) {
    const detail = res.issues.map((i) => `${i.path} (${i.code}): ${i.message}`).join("; ");
    throw new Error(`VCG_PARAM_INVALID [${id}]: ${detail}`);
  }
  return params as VcgComponentPropsById[Id];
}

export interface VcgComponentPackEntry {
  readonly id: VcgComponentId;
  readonly version: string;
  readonly parameters: readonly ContentComponentParameter[];
}

/** Plain pack data consumed by `apps/mcp-server` to install `vcg-component-pack-v1` via FP36. */
export const VCG_COMPONENT_PACK: {
  readonly packId: string;
  readonly version: string;
  readonly components: readonly VcgComponentPackEntry[];
} = Object.freeze({
  packId: "vcg-component-pack-v1",
  version: "1.0.0",
  components: Object.freeze(
    VCG_COMPONENT_IDS.map((id) =>
      Object.freeze({
        id,
        version: VCG_COMPONENT_VERSION,
        parameters: VCG_COMPONENT_PARAMETERS[id],
      }),
    ),
  ),
});
