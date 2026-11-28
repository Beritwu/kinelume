// FP34-tts-provider (phase A) — engine pin verification tests (node §6 item 4).
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { TtsError } from "./errors.js";
import {
  DEFAULT_MELO_CHECKPOINT_KEY,
  assertVoiceWeightsPinned,
  readPinnedRuntimeHashes,
  verifyEnginePins,
} from "./pins.js";
import type { TtsEnginePinSet } from "./pins.js";
import type { TtsVoiceEntry } from "./voice-registry.js";

let tempDir: string;

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp34-pins-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

function writePinFixture(
  content: Uint8Array,
  hash: string,
): { pinsFile: string; roots: Record<string, string> } {
  const root = join(tempDir, "melo");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "checkpoint.pth"), content);
  const pinsFile = join(tempDir, "PINS.json");
  writeFileSync(
    pinsFile,
    JSON.stringify({
      files: { "melo/checkpoint.pth": { sha256: hash, bytes: content.byteLength } },
      melotts_source_commit: "0".repeat(40),
    }),
  );
  return { pinsFile, roots: { melo: root } };
}

describe("verifyEnginePins", () => {
  it("verifies matching hashes and returns the pinned facts", () => {
    const content = new TextEncoder().encode("pinned weights");
    const config = writePinFixture(content, sha256(content));
    const set = verifyEnginePins(config);
    expect(set.files).toHaveLength(1);
    expect(set.files[0]?.key).toBe("melo/checkpoint.pth");
    expect(set.files[0]?.sha256).toBe(sha256(content));
    expect(set.engineSourceCommit).toBe("0".repeat(40));
  });

  it("fails closed on a hash mismatch", () => {
    const content = new TextEncoder().encode("real weights");
    const config = writePinFixture(content, "f".repeat(64));
    try {
      verifyEnginePins(config);
      throw new Error("expected a rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(TtsError);
      expect((error as TtsError).code).toBe("TTS_ENGINE_PIN_MISMATCH");
    }
  });

  it("fails closed when a pinned file is missing", () => {
    const content = new TextEncoder().encode("weights");
    const config = writePinFixture(content, sha256(content));
    rmSync(join(config.roots["melo"] as string, "checkpoint.pth"));
    try {
      verifyEnginePins(config);
      throw new Error("expected a rejection");
    } catch (error) {
      expect((error as TtsError).code).toBe("TTS_ENGINE_PIN_MISSING");
    }
  });

  it("fails closed on an unreadable or malformed pin set", () => {
    try {
      verifyEnginePins({ pinsFile: join(tempDir, "absent.json"), roots: {} });
      throw new Error("expected a rejection");
    } catch (error) {
      expect((error as TtsError).code).toBe("TTS_ENGINE_PINS_INVALID");
    }
    const pinsFile = join(tempDir, "bad.json");
    writeFileSync(pinsFile, "not json");
    try {
      verifyEnginePins({ pinsFile, roots: {} });
      throw new Error("expected a rejection");
    } catch (error) {
      expect((error as TtsError).code).toBe("TTS_ENGINE_PINS_INVALID");
    }
  });

  it("fails closed when a pin key has no host root", () => {
    const content = new TextEncoder().encode("weights");
    const config = writePinFixture(content, sha256(content));
    try {
      verifyEnginePins({ pinsFile: config.pinsFile, roots: {} });
      throw new Error("expected a rejection");
    } catch (error) {
      expect((error as TtsError).code).toBe("TTS_ENGINE_PINS_INVALID");
    }
  });

  // FP30-FIX-02 §6 item 5(a) / §10 item 3: an empty pin set and a missing
  // host-required key must both fail closed (pre-fix an empty `files` passed).
  it("fails closed on an empty files map and on a missing host-required key", () => {
    const pinsFile = join(tempDir, "empty-PINS.json");
    writeFileSync(pinsFile, JSON.stringify({ files: {} }));
    try {
      // `requiredKeys: []` isolates the empty-`files` rejection: with no required
      // key the empty check is the only thing that can fail closed here.
      verifyEnginePins({ pinsFile, roots: {}, requiredKeys: [] });
      throw new Error("expected a rejection");
    } catch (error) {
      expect((error as TtsError).code).toBe("TTS_ENGINE_PINS_INVALID");
    }
    const content = new TextEncoder().encode("weights");
    const config = writePinFixture(content, sha256(content));
    try {
      verifyEnginePins({ ...config, requiredKeys: ["python/python.exe"] });
      throw new Error("expected a rejection");
    } catch (error) {
      expect((error as TtsError).code).toBe("TTS_ENGINE_PINS_INVALID");
    }
  });
});

// FP30-FIX-02 §6 item 5(b) / §10 item 3: the voice weights hash is tied to the
// verified checkpoint pin, not merely shape-checked.
describe("assertVoiceWeightsPinned", () => {
  const voice = (weightsSha256: string): TtsVoiceEntry => ({
    voiceId: "melo-zh-default",
    producerKind: "local",
    engineId: "melo-tts",
    engineName: "MeloTTS",
    speakerId: "ZH",
    languages: ["zh"],
    weightsSha256,
    licenseId: "MIT",
    attribution: "MeloTTS (MyShell.ai), MIT License",
    engineSourceCommit: null,
    emitsWordTiming: false,
  });
  const pinSet = (hex: string): TtsEnginePinSet => ({
    engineSourceCommit: null,
    files: [{ key: DEFAULT_MELO_CHECKPOINT_KEY, path: "x", sha256: hex, bytes: 1 }],
  });

  it("accepts a voice whose weights hash equals the checkpoint pin", () => {
    expect(() =>
      assertVoiceWeightsPinned(voice("a".repeat(64)), pinSet("a".repeat(64))),
    ).not.toThrow();
  });

  it("rejects a voice whose weights hash differs from the checkpoint pin", () => {
    try {
      assertVoiceWeightsPinned(voice("b".repeat(64)), pinSet("a".repeat(64)));
      throw new Error("expected a rejection");
    } catch (error) {
      expect((error as TtsError).code).toBe("TTS_ENGINE_PIN_MISMATCH");
    }
  });

  it("rejects when the pin set carries no checkpoint pin at all", () => {
    const emptySet: TtsEnginePinSet = { engineSourceCommit: null, files: [] };
    try {
      assertVoiceWeightsPinned(voice("a".repeat(64)), emptySet);
      throw new Error("expected a rejection");
    } catch (error) {
      expect((error as TtsError).code).toBe("TTS_ENGINE_PINS_INVALID");
    }
  });
});

// FP30-FIX-02 §6 item 5(c): the runtime pin reader fails closed when an entry is
// absent or non-canonical (the runner re-hashes the real paths against it).
describe("readPinnedRuntimeHashes", () => {
  it("reads the three canonical runtime hashes from PINS.json", () => {
    const pinsFile = join(tempDir, "runtime-PINS.json");
    writeFileSync(
      pinsFile,
      JSON.stringify({
        files: {
          "python/python.exe": { sha256: "1".repeat(64) },
          "launcher/fp34_melo_launcher.py": { sha256: "2".repeat(64) },
          "melo/checkpoint.pth": { sha256: "3".repeat(64) },
        },
      }),
    );
    expect(readPinnedRuntimeHashes(pinsFile)).toEqual({
      python: "1".repeat(64),
      launcher: "2".repeat(64),
      checkpoint: "3".repeat(64),
    });
  });

  it("fails closed on an absent or non-canonical entry", () => {
    const pinsFile = join(tempDir, "partial-PINS.json");
    writeFileSync(
      pinsFile,
      JSON.stringify({ files: { "melo/checkpoint.pth": { sha256: "not-hex" } } }),
    );
    try {
      readPinnedRuntimeHashes(pinsFile);
      throw new Error("expected a rejection");
    } catch (error) {
      expect((error as TtsError).code).toBe("TTS_ENGINE_PINS_INVALID");
    }
  });
});
