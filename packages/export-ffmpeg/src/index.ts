// @motion/export-ffmpeg — public root entry.
//
// This is the repo's sole FFmpeg call point (I-13). Consumers import from the
// package root only (no deep imports); see `README.md` and `docs/construction/
// N05-rendering-export/N05-04-ffmpeg-ondemand-export.md`.
export { exportViaKinocut, extractClipSources } from "./export-kinocut.js";

// FP05-kinocut-artifact-probe: the production artifact-probe factory that maps
// a real kinocut `info --exact` read to the N06-02 delivery fact schema.
export {
  createKinocutArtifactProbe,
  parseRationalFrameRate,
  resolveExactProbeTimeoutMs,
} from "./artifact-probe.js";
export type { KinocutArtifactProbeOptions } from "./artifact-probe.js";

export {
  DEFAULT_EXACT_PROBE_TIMEOUT_MS,
  DEFAULT_EXPORT_TIMEOUT_MS,
  DEFAULT_KINOCUT_COMMAND,
  DEFAULT_MAX_STDERR_BYTES,
  DEFAULT_MAX_STDOUT_BYTES,
  KINOCUT_BIN_ENV,
  KINOCUT_EXACT_TIMEOUT_ENV,
  PINNED_KINOCUT_PATCHED_SOURCE_SHA,
  PINNED_KINOCUT_VERSION,
} from "./contracts.js";
export type {
  ContentHash,
  ExportArtifact,
  ExportFrameEvidence,
  ExportOutputSpec,
  ExportRequest,
  ExportResourceUsage,
  ExportResult,
  ExportViaKinocutOptions,
  ImageSequenceExport,
  ImageSequenceExportRequest,
  ImageSequenceFrame,
  KinocutCapabilities,
  KinocutClip,
  KinocutConvertInvocation,
  KinocutExportOperation,
  KinocutExportSettings,
  KinocutExtractAudioInvocation,
  KinocutFrameExtractionInvocation,
  KinocutImageSequenceInvocation,
  KinocutInvocation,
  KinocutMixAudioInvocation,
  KinocutAudioQualityInvocation,
  KinocutAudioWaveformInvocation,
  KinocutProbeInvocation,
  KinocutRawResult,
  KinocutSoundTrack,
  KinocutTimeline,
  KinocutTrack,
  KinocutTrackType,
  KinocutTransport,
  KinocutTransportDescriptor,
  TimelineExportRequest,
} from "./contracts.js";

export { ExportError, EXPORT_ERROR_CODES } from "./errors.js";
export type { ExportErrorCode, ExportErrorOptions } from "./errors.js";

export {
  canonicalJsonStringify,
  CONTENT_HASH_PATTERN,
  isContentHash,
  sha256OfBuffer,
  sha256OfText,
} from "./hash.js";

export {
  assertNoSelfOverwrite,
  assertProducedArtifact,
  createPathPolicy,
  validateInputPath,
  validateOutputPath,
} from "./paths.js";
export type { PathPolicy } from "./paths.js";

// I-2 (adapter typed ceiling): only the predefined, fixed adapter functions are
// public. `runBoundedProcess(command, args)` is a generic arbitrary-process
// primitive — a "core typed, periphery backdoor" proxy that would let any other
// package bypass the Capability Runtime and spawn arbitrary executables. It stays
// an internal utility of the kinocut transport (deep-imported by this package's
// own tests) and is deliberately NOT re-exported from the package root.
export { killProcessTree } from "./quota.js";

export {
  attestExactImageSequence,
  attestExactProbe,
  buildConvertArgv,
  buildEditArgv,
  buildExtractAudioArgv,
  buildExtractFrameArgv,
  buildImageSequenceArgv,
  buildInfoArgv,
  createStdioKinocutTransport,
  formatFrameTimestamp,
  formatImageSequenceList,
  resolveKinocutCommand,
} from "./kinocut-transport.js";
export type { StdioKinocutTransportConfig } from "./kinocut-transport.js";

// FP29-derivatives-license-binding: the kinocut-backed `DerivationRunner` — the
// single seam derivation reaches a decoder through (owner-approved interim,
// ACR-FACTORY-FP29-002 option B; FP30-FIX-01 replaces it with `runIsolated`).
export { createKinocutDerivationRunner } from "./derivation-runner.js";
export type { KinocutDerivationRunnerConfig } from "./derivation-runner.js";

// FP24-audio-mix-mux-measure: the typed mix+mux operation (kinocut `mix-audio`)
// and the audio fact producer's kinocut reads (quality-check + audio-waveform).
// The client composes typed data only and never builds FFmpeg arguments (I-13).
export { mixAndMux } from "./mix-mux.js";
export type {
  AudioMixInputSummary,
  AudioMixInvocationSummary,
  AudioMixRequest,
  AudioMixResult,
  AudioMuxSettings,
  MixAndMuxOptions,
} from "./mix-mux.js";

export { probeAudioFacts } from "./audio-facts.js";
export type {
  AudioSilenceRange,
  KinocutAudioFacts,
  ProbeAudioFactsOptions,
} from "./audio-facts.js";

// M6-01 — BGM auto-ducking: a pure FFmpeg `volume` envelope that ducks the bed
// under speech windows with attack/release ramps. It builds no subprocess call
// itself; it returns a deterministic filter string plus verification keyframes.
export { buildBgmAutoDuckingFilter, normalizeSpeechWindows } from "./bgm-ducking.js";
export type {
  BgmDuckingFilter,
  BgmDuckingOptions,
  BgmGainKeyframe,
  BgmGainPhase,
  NormalizeSpeechWindowsOptions,
  SpeechWindow,
} from "./bgm-ducking.js";

// FP13-inspection-evidence-artifacts: kinocut frame extraction (the sole decode
// path, I-13), the in-process PNG decode of kinocut output, and the evidence-set
// orchestration. Artifacts are referenced by path/hash only (AI-18).
export {
  decodePng,
  DEFAULT_EVIDENCE_OUTPUT_BYTES,
  DEFAULT_FRAME_EXTRACTION_TIMEOUT_MS,
  extractFrames,
  generateInspectionEvidence,
} from "./evidence/index.js";
export type {
  DecodedRgba,
  EvidenceArtifactKind,
  ExtractedArtifactFacts,
  ExtractedFrame,
  ExtractFramesOptions,
  ExtractFramesRequest,
  ExtractFramesResult,
  InspectionEvidenceArtifact,
  InspectionEvidenceOptions,
  InspectionEvidenceRequest,
  InspectionEvidenceResult,
} from "./evidence/index.js";

export { assertSecureNetworkBinding } from "./network-binding.js";
export type { NetworkBinding } from "./network-binding.js";

export { scanForFfmpegCallSites } from "./sole-call-point.js";
export type {
  FfmpegCallSiteViolation,
  FfmpegViolationRule,
  SoleCallPointScanOptions,
  SoleCallPointScanResult,
} from "./sole-call-point.js";
