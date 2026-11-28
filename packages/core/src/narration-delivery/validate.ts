// FP49-production-audio-caption-wiring — narration write-time validation
// (ACR-FACTORY-FP49-001 §6 item 2; node §6 item 2).
//
// `validateNarrationCapabilityPatch` validates every `narration.speak` invocation
// in a `patch.capability` BEFORE the write: a closed key set, safe text within the
// provider cap and the burn-in bound, a registered LOCAL voice, a supported
// language, an in-range speed, the exact version, a required non-null window
// inside the shot, non-overlapping windows, and the per-shot segment cap. It
// returns JSON-pointer issue strings; the facade throws the
// `CommandValidationError("updateShot", paths)` and nothing is persisted.
import { assertCaptionTextSafe } from "@motion/project-store";

import { TtsError } from "../tts/errors.js";
import { assertSafeNarrationText } from "../tts/synthesize.js";
import { TTS_LANGUAGES, TTS_MAX_TEXT_CHARS, TTS_SPEED_MAX, TTS_SPEED_MIN } from "../tts/contract.js";
import { getTtsVoice } from "../tts/voice-registry.js";
import {
  MAX_NARRATION_SEGMENTS_PER_SHOT,
  MAX_NARRATION_TEXT_CHARS_FOR_BURN_IN,
  NARRATION_CAPABILITY_ID,
  NARRATION_CAPABILITY_VERSION,
  type NarrationSegment,
} from "./contract.js";

/** The closed parameter key set of a `narration.speak` invocation. */
const PARAM_KEYS: ReadonlySet<string> = new Set(["text", "voiceId", "language", "speed"]);
/** The closed invocation key set beyond the shared capability fields. */
const INVOCATION_KEYS: ReadonlySet<string> = new Set([
  "capabilityId",
  "version",
  "target",
  "params",
  "time",
]);

/** True when a capability id names a narration delivery invocation. */
export function isNarrationCapabilityId(capabilityId: string): boolean {
  return capabilityId === NARRATION_CAPABILITY_ID;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeTextIssues(
  text: unknown,
  base: string,
): { readonly issues: readonly string[]; readonly valid: boolean } {
  if (typeof text !== "string") {
    return { issues: [`${base}: NARRATION_INVALID_INVOCATION: text must be a string`], valid: false };
  }
  try {
    assertSafeNarrationText(text);
  } catch (error) {
    const code = error instanceof TtsError ? error.code : "NARRATION_TEXT_UNSAFE";
    return { issues: [`${base}: ${code}: ${error instanceof Error ? error.message : "unsafe text"}`], valid: false };
  }
  try {
    assertCaptionTextSafe(text, base);
  } catch (error) {
    return {
      issues: [`${base}: NARRATION_TEXT_UNSAFE: ${error instanceof Error ? error.message : "unsafe text"}`],
      valid: false,
    };
  }
  return { issues: [], valid: true };
}

/** Validate one `narration.speak` invocation; return pointer issue strings. */
export function validateNarrationInvocation(
  invocation: Readonly<Record<string, unknown>>,
  shotDurationFrames: number,
  base = "",
): string[] {
  const issues: string[] = [];
  for (const key of Object.keys(invocation)) {
    if (!INVOCATION_KEYS.has(key)) {
      issues.push(`${base}/${key}: NARRATION_INVALID_INVOCATION: ${key} is not a recognised field`);
    }
  }
  if (invocation.version !== NARRATION_CAPABILITY_VERSION) {
    issues.push(
      `${base}/version: NARRATION_INVALID_INVOCATION: version must be ` +
        `${JSON.stringify(NARRATION_CAPABILITY_VERSION)}, got ${JSON.stringify(invocation.version)}`,
    );
  }
  const params = invocation.params;
  if (!isPlainObject(params)) {
    issues.push(`${base}/params: NARRATION_INVALID_INVOCATION: params must be an object`);
    return issues;
  }
  for (const key of Object.keys(params)) {
    if (!PARAM_KEYS.has(key)) {
      issues.push(
        `${base}/params/${key}: NARRATION_INVALID_INVOCATION: ${key} is not a recognised narration param`,
      );
    }
  }

  const textCheck = safeTextIssues(params["text"], `${base}/params/text`);
  issues.push(...textCheck.issues);
  if (textCheck.valid && [...(params["text"] as string)].length > MAX_NARRATION_TEXT_CHARS_FOR_BURN_IN) {
    issues.push(
      `${base}/params/text: NARRATION_TEXT_TOO_LONG_FOR_BURN_IN: text is ` +
        `${[...(params["text"] as string)].length} characters, over the ` +
        `${MAX_NARRATION_TEXT_CHARS_FOR_BURN_IN}-character burn-in bound`,
    );
  }

  const voiceId = params["voiceId"];
  if (typeof voiceId !== "string" || voiceId.length === 0) {
    issues.push(`${base}/params/voiceId: NARRATION_INVALID_INVOCATION: voiceId must be a non-empty string`);
  } else {
    const voice = getTtsVoice(voiceId);
    if (voice === null) {
      issues.push(
        `${base}/params/voiceId: NARRATION_UNKNOWN_VOICE: ${JSON.stringify(voiceId)} is not a registered voice`,
      );
    } else if (voice.producerKind !== "local") {
      issues.push(
        `${base}/params/voiceId: NARRATION_GATEWAY_VOICE_UNSUPPORTED: ` +
          `${JSON.stringify(voiceId)} is a ${voice.producerKind} voice; only local voices are admitted`,
      );
    } else {
      const language = params["language"];
      if (typeof language !== "string" || !(TTS_LANGUAGES as readonly string[]).includes(language)) {
        issues.push(
          `${base}/params/language: NARRATION_LANGUAGE_UNSUPPORTED: language must be one of ` +
            `${TTS_LANGUAGES.join(", ")}, got ${JSON.stringify(language)}`,
        );
      } else if (!voice.languages.includes(language)) {
        issues.push(
          `${base}/params/language: NARRATION_LANGUAGE_UNSUPPORTED: voice ${JSON.stringify(voiceId)} ` +
            `does not support ${JSON.stringify(language)}`,
        );
      }
    }
  }

  const speed = params["speed"];
  if (
    speed !== undefined &&
    (typeof speed !== "number" || !Number.isFinite(speed) || speed < TTS_SPEED_MIN || speed > TTS_SPEED_MAX)
  ) {
    issues.push(
      `${base}/params/speed: NARRATION_SPEED_OUT_OF_RANGE: speed must be a number in ` +
        `[${TTS_SPEED_MIN}, ${TTS_SPEED_MAX}], got ${JSON.stringify(speed)}`,
    );
  }

  const time = invocation.time;
  if (!isPlainObject(time)) {
    issues.push(`${base}/time: NARRATION_WINDOW_REQUIRED: narration requires a time window`);
    return issues;
  }
  const atFrame = time["atFrame"];
  const duration = time["durationInFrames"];
  if (typeof duration !== "number" || !Number.isInteger(duration) || duration < 1) {
    issues.push(
      `${base}/time/durationInFrames: NARRATION_WINDOW_REQUIRED: a narration window ` +
        `(durationInFrames >= 1) is required, got ${JSON.stringify(duration)}`,
    );
  }
  if (typeof atFrame !== "number" || !Number.isInteger(atFrame) || atFrame < 0) {
    issues.push(`${base}/time/atFrame: NARRATION_INVALID_INVOCATION: atFrame must be a non-negative integer`);
  } else if (
    typeof duration === "number" &&
    Number.isInteger(duration) &&
    duration >= 1 &&
    atFrame + duration > shotDurationFrames
  ) {
    issues.push(
      `${base}/time/durationInFrames: NARRATION_WINDOW_OUTSIDE_SHOT: window ` +
        `[${atFrame}, ${atFrame + duration}) is outside the shot's ${shotDurationFrames} frames`,
    );
  }
  return issues;
}

/** Extract the narration text length cap diagnostics resource (for docs). */
export { TTS_MAX_TEXT_CHARS };

/**
 * Validate every `narration.speak` invocation in a `patch.capability`, including
 * the per-shot segment cap and window non-overlap. Returns pointer issue strings.
 */
export function validateNarrationCapabilityPatch(
  capability: readonly unknown[] | undefined,
  shotDurationFrames: number,
): string[] {
  if (capability === undefined) {
    return [];
  }
  const issues: string[] = [];
  const windows: Array<{ readonly atFrame: number; readonly duration: number; readonly path: string }> = [];
  let count = 0;
  capability.forEach((raw, index) => {
    if (!isPlainObject(raw)) {
      return;
    }
    const invocation = raw as Record<string, unknown>;
    const id = invocation["capabilityId"];
    if (typeof id !== "string" || !isNarrationCapabilityId(id)) {
      return;
    }
    count += 1;
    const base = `/capability/${index}`;
    issues.push(...validateNarrationInvocation(invocation, shotDurationFrames, base));
    const time = invocation["time"];
    if (isPlainObject(time)) {
      const atFrame = time["atFrame"];
      const duration = time["durationInFrames"];
      if (
        typeof atFrame === "number" &&
        typeof duration === "number" &&
        Number.isInteger(atFrame) &&
        Number.isInteger(duration)
      ) {
        windows.push({ atFrame, duration, path: base });
      }
    }
  });
  if (count > MAX_NARRATION_SEGMENTS_PER_SHOT) {
    issues.push(
      `/capability: NARRATION_TOO_MANY_SEGMENTS: ${count} narration segments exceed the ` +
        `${MAX_NARRATION_SEGMENTS_PER_SHOT} segment cap`,
    );
  }
  const ordered = [...windows].sort((a, b) => a.atFrame - b.atFrame);
  for (let i = 1; i < ordered.length; i += 1) {
    const previous = ordered[i - 1] as (typeof ordered)[number];
    const current = ordered[i] as (typeof ordered)[number];
    if (current.atFrame < previous.atFrame + previous.duration) {
      issues.push(
        `${current.path}/time: NARRATION_WINDOWS_OVERLAP: window [${current.atFrame}, ` +
          `${current.atFrame + current.duration}) overlaps the previous narration window ` +
          `[${previous.atFrame}, ${previous.atFrame + previous.duration})`,
      );
    }
  }
  return issues;
}

/**
 * Extract the narration segments of a persisted Shot, in `atFrame` order. Assumes
 * the invocations already passed write-time validation; the params are read as
 * typed data only (I-1/I-9).
 */
export function narrationSegmentsOf(shot: {
  readonly id: string;
  readonly capability?: readonly {
    readonly capabilityId: string;
    readonly params?: Record<string, unknown>;
    readonly time?: { readonly atFrame: number; readonly durationInFrames?: number };
  }[];
}): NarrationSegment[] {
  const segments: NarrationSegment[] = [];
  for (const invocation of shot.capability ?? []) {
    if (!isNarrationCapabilityId(invocation.capabilityId)) {
      continue;
    }
    const params = invocation.params ?? {};
    segments.push({
      shotId: shot.id,
      index: segments.length,
      atFrame: invocation.time?.atFrame ?? 0,
      windowFrames: invocation.time?.durationInFrames ?? 0,
      params: {
        text: String(params["text"] ?? ""),
        voiceId: String(params["voiceId"] ?? ""),
        language: String(params["language"] ?? ""),
        ...(typeof params["speed"] === "number" ? { speed: params["speed"] } : {}),
      },
    });
  }
  return segments.sort((a, b) => a.atFrame - b.atFrame).map((segment, index) => ({ ...segment, index }));
}
