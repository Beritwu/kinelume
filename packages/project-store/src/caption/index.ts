// FP25-caption-track �?public `caption` module entry.
//
// The CaptionTrack boundary document (schema + runtime validator), the SRT /
// WebVTT sidecar serializer and parser, and the CAS store with its per-revision
// reference (migration 016). See ACR-FACTORY-FP25-001.
export {
  CAPTION_TRACK_SCHEMA_VERSION,
  assertCaptionTextSafe,
  assertCaptionTrack,
  assertCaptionTrackWithinDuration,
  canonicalizeCaptionTrack,
  escapeCaptionText,
  isCaptionTrack,
} from "./model.js";
export type {
  AssertCaptionTrackOptions,
  CaptionCue,
  CaptionTrack,
  CaptionWord,
} from "./model.js";
export {
  CAPTION_SIDECAR_FORMATS,
  formatSidecarTimestamp,
  frameToMilliseconds,
  parseCaptionSidecar,
  serializeCaptionSidecar,
} from "./sidecar.js";
export type {
  CaptionSidecarFormat,
  ParsedSidecar,
  ParsedSidecarCue,
  SerializeCaptionSidecarOptions,
} from "./sidecar.js";
export {
  CAPTION_SIDECAR_ASSET_KIND,
  CAPTION_TRACK_ASSET_KIND,
  MAX_CAPTION_SIDECAR_BYTES,
  MAX_CAPTION_TRACK_BYTES,
  getCaptionTrack,
  getCaptionTrackRef,
  putCaptionSidecar,
  putCaptionTrack,
} from "./store.js";
export type {
  CaptionSidecarAdmission,
  CaptionTrackAdmission,
  GetCaptionTrackRequest,
  PutCaptionSidecarInput,
  PutCaptionTrackInput,
  PutCaptionTrackOptions,
  ResolvedCaptionTrack,
} from "./store.js";
export { CaptionTrackError } from "./errors.js";
export type { CaptionTrackErrorCode } from "./errors.js";
