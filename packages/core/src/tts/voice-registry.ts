// FP34-tts-provider (phase A) — the repository-owned local voice registry
// (ACR-FACTORY-FP34-002 §6 items 1 and 7).
//
// A `local` voice binds a model-visible `voiceId` to a fixed engine, a built-in
// speaker of the pinned weights, a weights sha256 and the licence/attribution
// that must appear in provenance. The registry validator rejects an entry that
// names no licence id or no weights hash (the ACR's registration gate), so a
// voice with unrecorded terms can never be selected.
//
// FIRST DELIVERY: exactly one voice, `melo-zh-default` (MeloTTS Mandarin built-in
// speaker "ZH"). No reference audio, no cloning, no second voice.
import { TtsError } from "./errors.js";

/** One registered local voice (repository data). */
export interface TtsVoiceEntry {
  readonly voiceId: string;
  readonly producerKind: "local";
  /** Stable engine id used in provenance and the FP31 zero-cost event. */
  readonly engineId: string;
  readonly engineName: string;
  /** The built-in speaker id inside the pinned model (`spk2id`). */
  readonly speakerId: string;
  /** The closed language set the voice supports. */
  readonly languages: readonly string[];
  /** sha256 of the primary weights file; must equal the PINS.json entry. */
  readonly weightsSha256: string;
  readonly licenseId: string;
  readonly attribution: string;
  /** Pinned engine source commit (recorded in provenance), or `null` if unrecorded. */
  readonly engineSourceCommit: string | null;
  /** True only when the engine really emits per-word timing for the language. */
  readonly emitsWordTiming: boolean;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * Validates a voice entry, fail-closed: the required strings, at least one
 * language, a real sha256, a licence id and an attribution. A blank licence or a
 * missing hash raises {@link TtsError} `TTS_VOICE_INVALID_REGISTRATION`.
 */
export function assertVoiceEntry(entry: TtsVoiceEntry): void {
  const required: ReadonlyArray<readonly [keyof TtsVoiceEntry, unknown]> = [
    ["voiceId", entry.voiceId],
    ["engineId", entry.engineId],
    ["engineName", entry.engineName],
    ["speakerId", entry.speakerId],
    ["licenseId", entry.licenseId],
    ["attribution", entry.attribution],
  ];
  for (const [field, value] of required) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new TtsError(
        "TTS_VOICE_INVALID_REGISTRATION",
        `voice entry field ${String(field)} must be a non-empty string; a voice with unrecorded ` +
          "terms cannot be registered (ACR-FACTORY-FP34-002 §6 item 7).",
      );
    }
  }
  if (entry.producerKind !== "local") {
    throw new TtsError(
      "TTS_VOICE_INVALID_REGISTRATION",
      `voice ${JSON.stringify(entry.voiceId)} has producerKind ${JSON.stringify(entry.producerKind)}; ` +
        "this registry admits local voices only.",
    );
  }
  if (!Array.isArray(entry.languages) || entry.languages.length === 0) {
    throw new TtsError(
      "TTS_VOICE_INVALID_REGISTRATION",
      `voice ${JSON.stringify(entry.voiceId)} declares no language.`,
    );
  }
  if (typeof entry.weightsSha256 !== "string" || !SHA256_HEX.test(entry.weightsSha256)) {
    throw new TtsError(
      "TTS_VOICE_INVALID_REGISTRATION",
      `voice ${JSON.stringify(entry.voiceId)} must declare a 64-hex weights sha256; a voice with an ` +
        "unrecorded hash cannot be registered.",
    );
  }
}

/**
 * The frozen first-delivery voice set. `melo-zh-default` is the MeloTTS Mandarin
 * built-in speaker; its weights hash equals the `melo/checkpoint.pth` pin.
 */
export const TTS_VOICES: Readonly<Record<string, TtsVoiceEntry>> = Object.freeze({
  "melo-zh-default": Object.freeze({
    voiceId: "melo-zh-default",
    producerKind: "local",
    engineId: "melo-tts",
    engineName: "MeloTTS",
    speakerId: "ZH",
    languages: Object.freeze(["zh"]),
    weightsSha256: "a74e9eadffff065c75eb6dfa040efa72cad23e72cfea70d39190bc174fb97093",
    licenseId: "MIT",
    attribution:
      "MeloTTS (MyShell.ai), MIT License, Mandarin built-in speaker ZH; " +
      "BERT multilingual uncased weights (Apache-2.0) as a MeloTTS dependency",
    engineSourceCommit: null,
    emitsWordTiming: false,
  } satisfies TtsVoiceEntry),
});

for (const entry of Object.values(TTS_VOICES)) {
  assertVoiceEntry(entry);
}

/** The registered voice for `voiceId`, or `null` when it is not registered. */
export function getTtsVoice(voiceId: string): TtsVoiceEntry | null {
  return Object.prototype.hasOwnProperty.call(TTS_VOICES, voiceId)
    ? (TTS_VOICES[voiceId] as TtsVoiceEntry)
    : null;
}

/** All registered voice ids, for diagnostics and tests. */
export function ttsVoiceIds(): readonly string[] {
  return Object.keys(TTS_VOICES);
}
