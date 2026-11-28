// FP34-tts-provider (phase A) — pinned engine weights/runtime verification
// (ACR-FACTORY-FP34-002 §6 item 3; node document §6 item 4).
//
// The operator places the MeloTTS weights and their dependency data at pinned
// locations OUTSIDE the repository and records every file's sha256 in a PINS.json
// (the machine's file is `C:/Users/admin/Tools/melotts/PINS.json`; the host
// configures that path, never the caller). Before every run this module re-hashes
// each pinned file and refuses to proceed on any disagreement.
//
// A hash is integrity, not safety (I-10): passing this check never makes the
// engine trusted; the engine still runs (from phase B) inside the FP30 gate.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { TtsError } from "./errors.js";
import type { TtsVoiceEntry } from "./voice-registry.js";

/** The default PINS.json key that holds the MeloTTS checkpoint weights. */
export const DEFAULT_MELO_CHECKPOINT_KEY = "melo/checkpoint.pth";
/** FP30-FIX-02 §6 item 5(c): the default PINS.json key for the venv interpreter. */
export const DEFAULT_MELO_PYTHON_KEY = "python/python.exe";
/** FP30-FIX-02 §6 item 5(c): the default PINS.json key for the launcher script. */
export const DEFAULT_MELO_LAUNCHER_KEY = "launcher/fp34_melo_launcher.py";

/**
 * Host-supplied pin configuration. `pinsFile` is the PINS.json path; `roots` maps
 * each pin key's leading path segment to the real host directory (for example
 * `{ melo: "<MeloTTS>/downloads/melo", bert: "<hf-cache>/.../snapshots/<rev>" }`),
 * so a pin key like `melo/checkpoint.pth` resolves under `roots.melo`.
 */
export interface TtsEnginePinsConfig {
  readonly pinsFile: string;
  readonly roots: Readonly<Record<string, string>>;
  /**
   * FP30-FIX-02 §6 item 5(a): the PINS.json keys the host REQUIRES to be present.
   * This is host configuration, never PINS.json content, so an operator cannot
   * satisfy the check by editing PINS.json. Defaults to the MeloTTS checkpoint.
   */
  readonly requiredKeys?: readonly string[];
  /**
   * FP30-FIX-02 §6 item 5(b): the PINS.json key whose verified sha256 the selected
   * voice's `weightsSha256` must equal. Defaults to the MeloTTS checkpoint.
   */
  readonly checkpointKey?: string;
}

/** One verified pinned file. */
export interface TtsPinnedFile {
  /** The PINS.json key, e.g. `melo/checkpoint.pth`. */
  readonly key: string;
  /** The resolved host path that was hashed. */
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

/** The verified pin set handed to provenance. */
export interface TtsEnginePinSet {
  /** The pinned MeloTTS source commit (`melotts_source_commit`), or `null`. */
  readonly engineSourceCommit: string | null;
  readonly files: readonly TtsPinnedFile[];
}

interface PinsJson {
  readonly files?: Record<string, { sha256?: unknown; bytes?: unknown }>;
  readonly melotts_source_commit?: unknown;
}

function sha256OfFile(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function resolvePinPath(key: string, roots: Readonly<Record<string, string>>): string {
  const slash = key.indexOf("/");
  const segment = slash === -1 ? key : key.slice(0, slash);
  const root = roots[segment];
  if (typeof root !== "string" || root.length === 0) {
    throw new TtsError(
      "TTS_ENGINE_PINS_INVALID",
      `pin key ${JSON.stringify(key)} has no host root for segment ${JSON.stringify(segment)}; ` +
        "the engine pin set cannot be resolved.",
    );
  }
  return join(root, slash === -1 ? "" : key.slice(slash + 1));
}

/**
 * Reads PINS.json and verifies every pinned file's sha256 (and its recorded byte
 * size when present). Fails closed with a typed {@link TtsError} on a missing
 * file, a hash disagreement or an unreadable/malformed pin set.
 */
export function verifyEnginePins(config: TtsEnginePinsConfig): TtsEnginePinSet {
  if (typeof config.pinsFile !== "string" || config.pinsFile.length === 0) {
    throw new TtsError("TTS_ENGINE_PINS_INVALID", "PINS.json path must be a non-empty string.");
  }

  let parsed: PinsJson;
  try {
    parsed = JSON.parse(readFileSync(config.pinsFile, "utf8")) as PinsJson;
  } catch (error) {
    throw new TtsError(
      "TTS_ENGINE_PINS_INVALID",
      `PINS.json at ${JSON.stringify(config.pinsFile)} could not be read or parsed: ` +
        `${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    typeof parsed.files !== "object" ||
    parsed.files === null
  ) {
    throw new TtsError(
      "TTS_ENGINE_PINS_INVALID",
      "PINS.json carries no `files` object; refusing to verify an empty pin set.",
    );
  }
  // FP30-FIX-02 §6 item 5(a): a PINS.json with an empty `files` object must fail
  // closed (the pre-fix code accepted it, pinning nothing).
  const entries = Object.entries(parsed.files);
  if (entries.length === 0) {
    throw new TtsError(
      "TTS_ENGINE_PINS_INVALID",
      "PINS.json `files` is empty; an engine pin set that pins no file is refused.",
    );
  }
  // The host declares the keys that MUST be present; PINS.json content cannot
  // satisfy the check by omission.
  const requiredKeys = config.requiredKeys ?? [DEFAULT_MELO_CHECKPOINT_KEY];
  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(parsed.files, key)) {
      throw new TtsError(
        "TTS_ENGINE_PINS_INVALID",
        `PINS.json is missing the host-required pin key ${JSON.stringify(key)}; failing closed.`,
      );
    }
  }

  const files: TtsPinnedFile[] = [];
  for (const [key, entry] of entries) {
    if (entry === null || typeof entry !== "object" || typeof entry.sha256 !== "string") {
      throw new TtsError(
        "TTS_ENGINE_PINS_INVALID",
        `pin entry ${JSON.stringify(key)} carries no sha256.`,
      );
    }
    const path = resolvePinPath(key, config.roots);
    let actualBytes: number;
    try {
      actualBytes = statSync(path).size;
    } catch {
      throw new TtsError(
        "TTS_ENGINE_PIN_MISSING",
        `pinned engine file ${JSON.stringify(key)} is missing at ${JSON.stringify(path)}; ` +
          "the operator must place it before a run.",
      );
    }
    const actualHash = sha256OfFile(path);
    if (actualHash !== entry.sha256) {
      throw new TtsError(
        "TTS_ENGINE_PIN_MISMATCH",
        `pinned engine file ${JSON.stringify(key)} hashes to sha256:${actualHash} but PINS.json ` +
          `records sha256:${entry.sha256}; failing closed (I-10).`,
      );
    }
    if (typeof entry.bytes === "number" && entry.bytes !== actualBytes) {
      throw new TtsError(
        "TTS_ENGINE_PIN_MISMATCH",
        `pinned engine file ${JSON.stringify(key)} is ${actualBytes} bytes but PINS.json records ` +
          `${entry.bytes}; failing closed.`,
      );
    }
    files.push({ key, path, sha256: actualHash, bytes: actualBytes });
  }

  const commit = parsed.melotts_source_commit;
  return {
    engineSourceCommit: typeof commit === "string" ? commit : null,
    files: Object.freeze(files),
  };
}

/**
 * FP30-FIX-02 §6 item 5(b): the selected voice's `weightsSha256` must equal the
 * verified sha256 of the checkpoint pin, not merely be 64 hex characters. A voice
 * that names weights the pinned engine does not actually carry fails closed.
 */
export function assertVoiceWeightsPinned(
  voice: TtsVoiceEntry,
  pinSet: TtsEnginePinSet,
  checkpointKey: string = DEFAULT_MELO_CHECKPOINT_KEY,
): void {
  const pin = pinSet.files.find((file) => file.key === checkpointKey);
  if (pin === undefined) {
    throw new TtsError(
      "TTS_ENGINE_PINS_INVALID",
      `the verified pin set carries no checkpoint pin ${JSON.stringify(checkpointKey)}; the voice's ` +
        "weights cannot be tied to a real hash (FP30-FIX-02 §6 item 5b).",
    );
  }
  if (pin.sha256 !== voice.weightsSha256) {
    throw new TtsError(
      "TTS_ENGINE_PIN_MISMATCH",
      `voice ${JSON.stringify(voice.voiceId)} declares weights sha256:${voice.weightsSha256} but the ` +
        `checkpoint pin ${JSON.stringify(checkpointKey)} verifies to sha256:${pin.sha256}; failing closed.`,
    );
  }
}

/** The host-held expected sha256 of the interpreter, launcher and checkpoint. */
export interface TtsRuntimePinHashes {
  readonly python: string;
  readonly launcher: string;
  readonly checkpoint: string;
}

/** The PINS.json keys that carry the interpreter, launcher and checkpoint hashes. */
export interface TtsRuntimePinKeys {
  readonly python: string;
  readonly launcher: string;
  readonly checkpoint: string;
}

/** The default runtime pin keys (interpreter, launcher, MeloTTS checkpoint). */
export const DEFAULT_MELO_RUNTIME_PIN_KEYS: TtsRuntimePinKeys = {
  python: DEFAULT_MELO_PYTHON_KEY,
  launcher: DEFAULT_MELO_LAUNCHER_KEY,
  checkpoint: DEFAULT_MELO_CHECKPOINT_KEY,
};

/**
 * FP30-FIX-02 §6 item 5(c): read the host-held expected sha256 of the interpreter,
 * the launcher and the checkpoint from the operator's PINS.json entries. An absent
 * key or a non-canonical sha256 fails closed with `TTS_ENGINE_PINS_INVALID` (the
 * reader never hashes a file itself; `verifyRuntimePins` does that immediately
 * before the sandboxed run).
 */
export function readPinnedRuntimeHashes(
  pinsFile: string,
  keys: TtsRuntimePinKeys = DEFAULT_MELO_RUNTIME_PIN_KEYS,
): TtsRuntimePinHashes {
  if (typeof pinsFile !== "string" || pinsFile.length === 0) {
    throw new TtsError("TTS_ENGINE_PINS_INVALID", "PINS.json path must be a non-empty string.");
  }
  let parsed: PinsJson;
  try {
    parsed = JSON.parse(readFileSync(pinsFile, "utf8")) as PinsJson;
  } catch (error) {
    throw new TtsError(
      "TTS_ENGINE_PINS_INVALID",
      `PINS.json at ${JSON.stringify(pinsFile)} could not be read or parsed: ` +
        `${error instanceof Error ? error.message : String(error)}`,
      error,
    );
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    typeof parsed.files !== "object" ||
    parsed.files === null
  ) {
    throw new TtsError("TTS_ENGINE_PINS_INVALID", "PINS.json carries no `files` object.");
  }
  const pick = (label: string, key: string): string => {
    const entry = parsed.files?.[key];
    const sha = entry === undefined ? undefined : entry.sha256;
    if (typeof sha !== "string" || !SHA256_HEX.test(sha)) {
      throw new TtsError(
        "TTS_ENGINE_PINS_INVALID",
        `PINS.json carries no canonical sha256 for ${label} (key ${JSON.stringify(key)}); ` +
          "an absent runtime pin entry fails closed (FP30-FIX-02 §6 item 5c).",
      );
    }
    return sha;
  };
  return {
    python: pick("the interpreter", keys.python),
    launcher: pick("the launcher", keys.launcher),
    checkpoint: pick("the checkpoint", keys.checkpoint),
  };
}

/** The host paths + expected hashes re-verified immediately before a sandboxed run. */
export interface TtsRuntimePinRequest {
  readonly python: string;
  readonly launcherPath: string;
  readonly meloCkptPath: string;
  readonly expected: TtsRuntimePinHashes;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * FP30-FIX-02 §6 item 5(c): immediately before `host.runIsolated`, re-hash the
 * interpreter, the launcher and the checkpoint against the host-held expected
 * hashes. An absent (or malformed) expected hash fails closed with
 * `TTS_ENGINE_PINS_INVALID`; a disagreement fails closed with
 * `TTS_ENGINE_PIN_MISMATCH`. Nothing here is caller- or model-supplied.
 */
export function verifyRuntimePins(request: TtsRuntimePinRequest): void {
  const targets: ReadonlyArray<readonly [string, string, string]> = [
    ["the interpreter", request.python, request.expected.python],
    ["the launcher", request.launcherPath, request.expected.launcher],
    ["the checkpoint", request.meloCkptPath, request.expected.checkpoint],
  ];
  for (const [label, path, expected] of targets) {
    if (typeof expected !== "string" || !SHA256_HEX.test(expected)) {
      throw new TtsError(
        "TTS_ENGINE_PINS_INVALID",
        `no host-held sha256 pin for ${label} (${JSON.stringify(path)}); failing closed ` +
          "(FP30-FIX-02 §6 item 5c).",
      );
    }
    let actual: string;
    try {
      actual = sha256OfFile(path);
    } catch (error) {
      throw new TtsError(
        "TTS_ENGINE_PINS_INVALID",
        `${label} at ${JSON.stringify(path)} could not be read for re-hashing: ` +
          `${error instanceof Error ? error.message : String(error)}`,
        error,
      );
    }
    if (actual !== expected) {
      throw new TtsError(
        "TTS_ENGINE_PIN_MISMATCH",
        `${label} at ${JSON.stringify(path)} hashes to sha256:${actual} but the host pin is ` +
          `sha256:${expected}; failing closed before the sandboxed run.`,
      );
    }
  }
}
