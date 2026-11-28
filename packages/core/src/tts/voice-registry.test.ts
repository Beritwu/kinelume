// FP34-tts-provider (phase A) — voice registry tests (node §6 item 1; ACR §6 item 7).
import { describe, expect, it } from "vitest";

import { TtsError } from "./errors.js";
import { TTS_VOICES, assertVoiceEntry, getTtsVoice, ttsVoiceIds, type TtsVoiceEntry } from "./voice-registry.js";

describe("tts voice registry", () => {
  it("registers exactly the first-delivery voice melo-zh-default", () => {
    expect(ttsVoiceIds()).toEqual(["melo-zh-default"]);
    const voice = getTtsVoice("melo-zh-default");
    expect(voice).not.toBeNull();
    expect(voice?.producerKind).toBe("local");
    expect(voice?.engineId).toBe("melo-tts");
    expect(voice?.speakerId).toBe("ZH");
    expect(voice?.languages).toEqual(["zh"]);
    expect(voice?.licenseId).toBe("MIT");
    expect(voice?.emitsWordTiming).toBe(false);
    expect(voice?.weightsSha256).toHaveLength(64);
  });

  it("returns null for an unregistered voice", () => {
    expect(getTtsVoice("nope")).toBeNull();
  });

  it("accepts the registered entry and rejects an entry without a licence id or hash", () => {
    assertVoiceEntry(TTS_VOICES["melo-zh-default"] as TtsVoiceEntry);

    const noLicense = { ...(TTS_VOICES["melo-zh-default"] as TtsVoiceEntry), licenseId: "" };
    expect(() => assertVoiceEntry(noLicense)).toThrow(TtsError);
    try {
      assertVoiceEntry(noLicense);
    } catch (error) {
      expect((error as TtsError).code).toBe("TTS_VOICE_INVALID_REGISTRATION");
    }

    const noHash = { ...(TTS_VOICES["melo-zh-default"] as TtsVoiceEntry), weightsSha256: "not-a-hash" };
    try {
      assertVoiceEntry(noHash);
      throw new Error("expected a rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(TtsError);
      expect((error as TtsError).code).toBe("TTS_VOICE_INVALID_REGISTRATION");
    }
  });
});
