// FP34-tts-provider (phase A) — the local narration failure taxonomy
// (ACR-FACTORY-FP34-002 §6; node document §10). Every code is fail-closed: a
// request that fails validation or the engine-pin check admits no asset, records
// no provenance and (where the run never started) records no cost event.
export const TTS_ERROR_CODES = [
  /** A structurally invalid request (missing projectId/sessionId, non-object, etc.). */
  "TTS_INVALID_REQUEST",
  /** The narration text is empty or not a string. */
  "TTS_TEXT_EMPTY",
  /** The narration text exceeds the character cap (node §6 item 1). */
  "TTS_TEXT_TOO_LONG",
  /** The narration text carries a control character. */
  "TTS_TEXT_CONTROL_CHARACTER",
  /** The narration text carries a path/script/markup pattern (I-3, I-9). */
  "TTS_TEXT_SUSPECT_PATTERN",
  /** `voiceId` names no registered voice (node §6 item 1). */
  "TTS_VOICE_NOT_REGISTERED",
  /** The registered voice declares a malformed entry (licence/hash missing). */
  "TTS_VOICE_INVALID_REGISTRATION",
  /** `language` is outside the closed set the voice supports. */
  "TTS_LANGUAGE_UNSUPPORTED",
  /** `speed` is outside the closed range `[0.7, 1.2]`. */
  "TTS_SPEED_OUT_OF_RANGE",
  /** No engine runner seam was supplied (stage A contract; I-14). */
  "TTS_RUNNER_UNAVAILABLE",
  /** No engine PINS configuration was supplied (ACR-FACTORY-FP34-002 §6 item 3). */
  "TTS_ENGINE_PINS_UNAVAILABLE",
  /** A pinned engine file is missing on disk. */
  "TTS_ENGINE_PIN_MISSING",
  /** A pinned engine file's sha256 disagrees with PINS.json (fail closed, I-10). */
  "TTS_ENGINE_PIN_MISMATCH",
  /** The PINS file itself is unreadable or malformed. */
  "TTS_ENGINE_PINS_INVALID",
  /** No FP31 cost recorder was supplied; local runs must not bypass FP31. */
  "TTS_COST_UNAVAILABLE",
  /** The engine runner refused (non-zero exit) or timed out. */
  "TTS_RUNNER_FAILED",
  /** The runner reported success but produced no output file. */
  "TTS_OUTPUT_MISSING",
  /** The runner's output exceeds the per-run byte ceiling (I-4). */
  "TTS_OUTPUT_TOO_LARGE",
  /** No scratch workspace was supplied (host configuration; I-3). */
  "TTS_WORKSPACE_REQUIRED",
] as const;

/** One member of {@link TTS_ERROR_CODES}. */
export type TtsErrorCode = (typeof TTS_ERROR_CODES)[number];

/** Raised when a narration request fails closed. */
export class TtsError extends Error {
  public readonly code: TtsErrorCode;

  public constructor(code: TtsErrorCode, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "TtsError";
    this.code = code;
  }
}
