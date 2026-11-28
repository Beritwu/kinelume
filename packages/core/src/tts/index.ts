// @motion/core/tts — FP34-tts-provider (phase A) public surface.
//
// `synthesizeNarration`, the deterministic narration normalizer, the repository
// voice registry, the engine-pin verifier and the engine runner seam
// (ACR-FACTORY-FP34-001 §6 item 1 kept as approved; ACR-FACTORY-FP34-002 §6).
// This is library/host code, NOT a model-visible tool: the nine-tool surface is
// unchanged (I-1/I-2).
export { synthesizeNarration, assertSafeNarrationText } from "./synthesize.js";
export { normalizeNarration } from "./normalize.js";
export type { NormalizeResult } from "./normalize.js";
export { TTS_ERROR_CODES, TtsError } from "./errors.js";
export type { TtsErrorCode } from "./errors.js";
export { TTS_VOICES, assertVoiceEntry, getTtsVoice, ttsVoiceIds } from "./voice-registry.js";
export type { TtsVoiceEntry } from "./voice-registry.js";
export {
  DEFAULT_MELO_CHECKPOINT_KEY,
  DEFAULT_MELO_LAUNCHER_KEY,
  DEFAULT_MELO_PYTHON_KEY,
  DEFAULT_MELO_RUNTIME_PIN_KEYS,
  assertVoiceWeightsPinned,
  readPinnedRuntimeHashes,
  verifyEnginePins,
  verifyRuntimePins,
} from "./pins.js";
export type {
  TtsEnginePinSet,
  TtsEnginePinsConfig,
  TtsPinnedFile,
  TtsRuntimePinHashes,
  TtsRuntimePinKeys,
  TtsRuntimePinRequest,
} from "./pins.js";
export { createFakeTtsRunner, narrationFixtureWav } from "./fake-runner.js";
export type { FakeTtsRunnerOptions } from "./fake-runner.js";
export {
  MELO_ENGINE_ID,
  MELO_LAUNCHER_KIND,
  createIsolatedMeloRunner,
  createMeloLaunchers,
  meloLauncherParams,
  meloLauncherParamsToken,
} from "./isolated-melo-runner.js";
export type { IsolatedMeloRunnerConfig, MeloLauncherParams } from "./isolated-melo-runner.js";
export {
  MELOTTS_ROOT,
  TTS_JOB_MEMORY_CEILING_BYTES,
  UV_PYTHON_ROOT,
  defaultMeloPinRoots,
  defaultMeloRuntimeRoots,
  defaultTtsRuntimeConfig,
  meloLauncherPath,
  wallClockMsFor,
} from "./runtime-config.js";
export type {
  TtsRuntimeConfig,
  TtsRuntimeHostInputs,
  TtsWallClockPolicy,
} from "./runtime-config.js";
export {
  TTS_LANGUAGES,
  TTS_MAX_TEXT_CHARS,
  TTS_MEMORY_CEILING_BYTES,
  TTS_OUTPUT_FILE_NAME,
  TTS_SPEED_DEFAULT,
  TTS_SPEED_MAX,
  TTS_SPEED_MIN,
} from "./contract.js";
export type {
  NarrationResult,
  SynthesizeNarrationOptions,
  SynthesizeNarrationRequest,
  TtsContext,
  TtsCostRecorder,
  TtsEngineInvocation,
  TtsEngineRunner,
  TtsEngineRunResult,
  TtsLanguage,
  TtsProvenance,
  TtsProvenanceEngine,
  TtsProvenanceModel,
  TtsTiming,
  TtsTimingNone,
} from "./contract.js";

// M6-01 — word-level timing & `@word:` cue resolution. Accepts real engine
// timestamps when available and otherwise falls back to a deterministic
// locale-aware alignment, honestly tagged `estimated-alignment`.
export {
  WORD_CUE_PREFIX,
  WordTimingError,
  buildWordTimingTrack,
  deriveShotDurationFromNarration,
  msToFrame,
  resolveWordCueFrame,
  splitSpokenTokens,
} from "./word-timing.js";
export type {
  BuildWordTimingTrackInput,
  NarrationPadding,
  NarrationTimingInput,
  NativeWordTiming,
  WordCue,
  WordTiming,
  WordTimingErrorCode,
  WordTimingSource,
  WordTimingTrack,
} from "./word-timing.js";
