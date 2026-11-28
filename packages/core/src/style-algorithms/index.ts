// M5-01 — native procedural art style algorithms (`RA-21`).
//
// Reusable algorithm identities, the closed pure-data parameter contracts and the
// six built-in variants (2 per algorithm). Host rendering lives in
// `@motion/renderer-native`; this module is renderer-free pure data + validation.

export {
  ART_CEL_ANIME_MOTIFS,
  ART_STYLE_ALGORITHM_IDS,
  ART_STYLE_ALGORITHM_LABELS,
  ART_STYLE_BOUNDS,
  ART_STYLE_ISSUE_CODES,
  assertArtStyleParams,
  isArtStyleAlgorithmId,
  validateArtPalette,
  validateArtStyleParams,
} from "./contract.js";
export type {
  ArtCelAnimeMotif,
  ArtCelAnimePalette,
  ArtCelAnimeStyleData,
  ArtDecoPalette,
  ArtDecoStyleData,
  ArtStyleAlgorithmId,
  ArtStyleDataById,
  ArtStyleIssue,
  ArtStyleIssueCode,
  ArtStyleValidationResult,
  UkiyoEPalette,
  UkiyoEStyleData,
} from "./contract.js";
export {
  ART_STYLE_VARIANT_IDS,
  BUILTIN_ART_STYLE_VARIANTS,
  assertBuiltinArtStyleVariantsValid,
  getArtStyleVariant,
  listArtStyleVariants,
} from "./variants.js";
export type { ArtStyleVariant } from "./variants.js";
export { materializeV2StylePackEffect, toSelectorCandidate } from "./v2-materialize.js";
export type {
  MaterializeV2StylePackOptions,
  MaterializedV2StylePackEffect,
  ToSelectorCandidateOptions,
  V2StylePackInvocation,
} from "./v2-materialize.js";
