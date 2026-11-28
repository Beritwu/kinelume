// M6-01 `@motion/core/text-layout` — deterministic multi-language typography.
//
// Renderer-free pure functions: segmentation + CJK Kinsoku line breaking, slot
// auto-fit with a structured overflow failure, responsive multi-aspect pixel
// boxes + Brand Kit lock, and locale-aware speech normalization / frame budgets.

export {
  KINSOKU_LINE_END_FORBIDDEN,
  KINSOKU_LINE_START_FORBIDDEN,
  TEXT_LAYOUT_LOCALES,
  charWidthEm,
  isCjkChar,
  isLineEndForbidden,
  isLineStartForbidden,
  isWideChar,
  measureTextEm,
  measureTextWidth,
  segmentBreakUnits,
  wrapTextLines,
} from "./segment.js";
export type { TextLayoutLocale, WrapTextSpec } from "./segment.js";

export {
  AUTO_FIT_DEFAULT_LINE_HEIGHT,
  AUTO_FIT_DEFAULT_MIN_SCALE,
  autoFitTextSlot,
} from "./auto-fit.js";
export type {
  AutoFitOverflow,
  AutoFitResult,
  AutoFitSuccess,
  AutoFitTextSlotSpec,
} from "./auto-fit.js";

export {
  ASPECT_DIMENSIONS,
  ASPECT_RATIOS,
  SEMANTIC_REGIONS,
  SPLIT_LAYOUT_ALIASES,
  assertBrandKitLock,
  expandSplitLayout,
  resolveResponsiveRegion,
  validateBrandKitLock,
} from "./responsive-grid.js";
export type {
  AspectRatio,
  BrandFontStack,
  BrandKitIssue,
  BrandKitIssueCode,
  BrandKitLock,
  BrandKitValidationResult,
  PixelBox,
  ResolvedRegionBox,
  ResolvedResponsiveRegion,
  ResponsiveRegionOptions,
  SemanticRegion,
  SplitLayoutAlias,
} from "./responsive-grid.js";

export {
  SPEECH_LOCALES,
  SPEECH_RATES,
  estimateSpeechBudget,
  estimateSpeechDurationMs,
  estimateSpeechFrames,
  normalizeSpeechText,
} from "./speech.js";
export type {
  SpeechBudget,
  SpeechLocale,
  SpeechNormalization,
  SpeechRate,
  SpeechReplacement,
  SpeechReplacementKind,
  SpeechUnit,
} from "./speech.js";
