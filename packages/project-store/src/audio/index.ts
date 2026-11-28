// FP23-audio-document-model — public surface
// (ACR-FACTORY-FP23-001 section 6; node document section 9).
//
//   putAudioDocument(projectId, doc) -> CAS ref
//   getAudioDocument(projectId, revision) -> the AudioDocument on that revision
//
// The model (types, JSON-Schema-backed runtime validation, canonicalization) and
// the CAS store/revision reference live here; no mixing, muxing, measurement, TTS
// or caption logic belongs to this node (FP24/FP25/FP34).
export { AudioDocumentError } from "./errors.js";
export type { AudioDocumentErrorCode } from "./errors.js";
export {
  AUDIO_DOCUMENT_SCHEMA_VERSION,
  AUDIO_TRACK_KINDS,
  assertAudioDocument,
  canonicalizeAudioDocument,
  isAudioDocument,
} from "./model.js";
export type { AudioClip, AudioDocument, AudioFade, AudioTrack, AudioTrackKind } from "./model.js";
export {
  MAX_AUDIO_DOCUMENT_BYTES,
  getAudioDocument,
  getAudioDocumentRef,
  putAudioDocument,
  putEditedWave,
} from "./store.js";
export type {
  AudioDocumentAdmission,
  GetAudioDocumentRequest,
  PutAudioDocumentInput,
  PutAudioDocumentOptions,
  ResolvedAudioDocument,
} from "./store.js";
