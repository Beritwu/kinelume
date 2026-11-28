// FP28-asset-schema-media-cas — public surface (ACR-FACTORY-FP28-001 §6.7, §9).
//
// Exposes the extended Asset kind taxonomy, the persisted Asset descriptor and
// its validator, the I-3 source path policy, the I-10 decode-bomb limits, the
// validated local ingest (`ingestAsset`) and the verified-copy materializer
// (`materializeAsset`). Neither `ingestAsset` nor `materializeAsset` is a
// model-visible tool: both are library/host functions (ACR §6.8; node §6 item 9).
export { MediaAssetError } from "./errors.js";
export type { MediaAssetErrorCode } from "./errors.js";

export {
  ASSET_KINDS,
  MEDIA_FAMILIES,
  detectMedia,
  familyFromMime,
  isAssetKind,
  isKindCompatibleWithFamily,
} from "./kinds.js";
export type { AssetKind, DetectedMedia, MediaFamily } from "./kinds.js";

export { assertAssetDescriptor } from "./asset-schema.js";
export type { AssetDescriptor, AssetSource } from "./asset-schema.js";

export { SENSITIVE_DIRECTORY_NAMES, resolveMediaSource } from "./path-policy.js";
export type { ResolvedMediaSource, SourcePathPolicyOptions } from "./path-policy.js";

export {
  DEFAULT_DECODE_BOMB_LIMITS,
  assertDecodeBombLimits,
  readImageDimensions,
} from "./limits.js";
export type { DecodeBombLimits, ImageDimensions } from "./limits.js";

export {
  DEFAULT_MAX_INGEST_WALL_CLOCK_MS,
  MAX_INGEST_BYTES,
  ingestAsset,
  ingestGeneratedAsset,
  updateAssetDeclaration,
} from "./ingest.js";
export type {
  IngestAssetInput,
  IngestAssetOptions,
  IngestedAsset,
  UpdateAssetDeclarationInput,
} from "./ingest.js";

export { materializeAsset } from "./materialize.js";
export type {
  MaterializeAssetOptions,
  MaterializeAssetRequest,
  MaterializedAsset,
} from "./materialize.js";

export { readAsset } from "./store.js";

// FP29-derivative-license-binding: Shot↔media binding (migration 017).
export {
  MediaBindingError,
  bindShotMedia,
  listShotMediaBindings,
  resolveEffectiveShotMediaBindings,
} from "./binding.js";
export type {
  BindShotMediaRequest,
  MediaBindingErrorCode,
  MediaInterval,
  ShotMediaBinding,
} from "./binding.js";
