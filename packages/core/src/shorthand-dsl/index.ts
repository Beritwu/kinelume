// M6-01 `@motion/core/shorthand-dsl` — compact macro DSL for low-cost models.
//
// Pure deterministic compiler from a token-frugal authored macro to the canonical
// shot payload. No second storage format: the output is a typed
// `ExpandedShotMacro` whose layers carry exact pixel boxes, frame windows,
// resolved `use` pins, slots and canonical curve parameters.

export {
  CURVE_ALIASES,
  CURVE_ALIAS_TABLE,
  ENTER_PRESETS,
  LAYOUT_ALIASES,
  LAYOUT_TO_REGION,
  PRESET_DEFAULT_CURVE,
  SINGLE_REGION_ALIASES,
  ShorthandMacroError,
  isPlainObject,
  resolveCurveAlias,
  resolveEnterPreset,
  resolveLayoutAlias,
  resolveUsePin,
} from "./contract.js";
export type {
  BezierCurveSpec,
  CanonicalCurve,
  CurveAlias,
  EnterPreset,
  ExpandShotMacroOptions,
  ExpandedLayer,
  ExpandedNarration,
  ExpandedShotMacro,
  LayoutAlias,
  LayerEnterMacro,
  NarrationMacro,
  NativeWordTimingMacro,
  ParentEnterMacro,
  ShotMacro,
  ShotMacroLayer,
  ShorthandAspect,
  ShorthandMacroErrorCode,
  SingleRegionAlias,
  SpringCurveSpec,
  UsePin,
} from "./contract.js";
export { expandShotMacro } from "./expander.js";
