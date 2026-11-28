// @motion/core/style-pack — pure-data Style Pack manifest, validator & catalog.
export {
  STYLE_PACK_CONTROL_KINDS,
  STYLE_PACK_ERROR_CODES,
  STYLE_PACK_TEMPOS,
  STYLE_PACK_TIERS,
  StylePackValidationError,
  type StylePackAvailability,
  type StylePackCapabilityPreset,
  type StylePackControlDescriptor,
  type StylePackControlKind,
  type StylePackErrorCode,
  type StylePackManifest,
  type StylePackMotionProfile,
  type StylePackPalette,
  type StylePackTemplate,
  type StylePackTemplateValues,
  type StylePackTempo,
  type StylePackTier,
  type StylePackTypography,
  type StylePackValidationIssue,
  type StylePackValidationResult,
} from "./contract.js";
export {
  FORBIDDEN_STYLE_PACK_CODE_KEYS,
  NEUTRAL_FALLBACK_PALETTE,
  assertValidStylePackManifest,
  validateStylePackManifest,
} from "./validation.js";
export {
  BUILTIN_STYLE_PACKS,
  getStylePackById,
  listBuiltinStylePacks,
  resolveStylePackStatus,
  searchStylePacks,
  type StylePackQuery,
} from "./catalog.js";
export {
  instantiateStylePack,
  listStylePackTemplateSlots,
  type StylePackTemplateOptions,
  type StylePackTemplateSlot,
} from "./template.js";
export {
  BUNDLED_STYLE_PACK_SOURCE_PREFIX,
  STYLE_PACK_V2_ADAPTER_BUILD,
  adaptStylePackToLibraryEnvelopeV2,
  getBuiltinStylePackEnvelopeV2,
  isStylePackEnvelopeV2,
  listBuiltinStylePackEnvelopesV2,
  type StylePackV2AdapterOptions,
} from "./v2-adapter.js";
