// FP49-production-audio-caption-wiring — unit tests for the narration carrier,
// the write-time validator and the pure derivation (ACR-FACTORY-FP49-001 §6
// items 1, 2, 4). These run in the default `pnpm run test` and never touch the
// owner's MeloTTS/Chrome/kinocut.
import { describe, expect, it } from "vitest";

import {
  MAX_NARRATION_SEGMENTS_PER_SHOT,
  NARRATION_CAPABILITY_ID,
  NARRATION_CAPABILITY_VERSION,
  NarrationDeliveryError,
  deriveNarrationDelivery,
  narrationSegmentsOf,
  validateNarrationCapabilityPatch,
  validateNarrationInvocation,
} from "./index.js";

function invocation(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    capabilityId: NARRATION_CAPABILITY_ID,
    version: NARRATION_CAPABILITY_VERSION,
    params: { text: "大家好。", voiceId: "melo-zh-default", language: "zh" },
    time: { atFrame: 0, durationInFrames: 60 },
    ...overrides,
  };
}

describe("FP49 narration write-time validation", () => {
  it("accepts a well-formed invocation", () => {
    expect(validateNarrationInvocation(invocation(), 90)).toEqual([]);
    expect(validateNarrationCapabilityPatch([invocation()], 90)).toEqual([]);
  });

  it("refuses an unknown voice, a gateway voice, a bad language and an out-of-range speed", () => {
    expect(
      validateNarrationInvocation(
        invocation({ params: { text: "x", voiceId: "nope", language: "zh" } }),
        90,
      ).join(" "),
    ).toContain("NARRATION_UNKNOWN_VOICE");
    expect(
      validateNarrationInvocation(
        invocation({ params: { text: "x", voiceId: "melo-zh-default", language: "en" } }),
        90,
      ).join(" "),
    ).toContain("NARRATION_LANGUAGE_UNSUPPORTED");
    expect(
      validateNarrationInvocation(
        invocation({
          params: { text: "x", voiceId: "melo-zh-default", language: "zh", speed: 3 },
        }),
        90,
      ).join(" "),
    ).toContain("NARRATION_SPEED_OUT_OF_RANGE");
  });

  it("requires a non-null window inside the shot", () => {
    expect(
      validateNarrationInvocation(invocation({ time: { atFrame: 0 } }), 90).join(" "),
    ).toContain("NARRATION_WINDOW_REQUIRED");
    expect(
      validateNarrationInvocation(invocation({ time: { atFrame: 80, durationInFrames: 30 } }), 90).join(
        " ",
      ),
    ).toContain("NARRATION_WINDOW_OUTSIDE_SHOT");
  });

  it("refuses a version mismatch, an unknown key and unsafe text", () => {
    expect(validateNarrationInvocation(invocation({ version: "2" }), 90).join(" ")).toContain(
      "NARRATION_INVALID_INVOCATION",
    );
    expect(
      validateNarrationInvocation(invocation({ params: { text: "x", voiceId: "v", language: "zh", extra: 1 } }), 90).join(
        " ",
      ),
    ).toContain("NARRATION_INVALID_INVOCATION");
    expect(
      validateNarrationInvocation(
        invocation({
          params: { text: "see https://x", voiceId: "melo-zh-default", language: "zh" },
        }),
        90,
      ).join(" "),
    ).toContain("TTS_TEXT_SUSPECT_PATTERN");
  });

  it("refuses overlapping windows and the segment cap", () => {
    const overlapping = [
      invocation(),
      invocation({ time: { atFrame: 30, durationInFrames: 60 } }),
    ];
    expect(validateNarrationCapabilityPatch(overlapping, 200).join(" ")).toContain(
      "NARRATION_WINDOWS_OVERLAP",
    );
    const many = Array.from({ length: MAX_NARRATION_SEGMENTS_PER_SHOT + 1 }, (_unused, index) =>
      invocation({ time: { atFrame: index * 2, durationInFrames: 1 } }),
    );
    expect(validateNarrationCapabilityPatch(many, 200).join(" ")).toContain(
      "NARRATION_TOO_MANY_SEGMENTS",
    );
  });
});

describe("FP49 deriveNarrationDelivery", () => {
  const segments = [
    {
      shotId: "a",
      atFrame: 10,
      windowFrames: 50,
      text: "第一段",
      language: "zh",
      audioAssetRef: `sha256:${"a".repeat(64)}`,
      clipDurationInFrames: 40,
    },
    {
      shotId: "b",
      atFrame: 5,
      windowFrames: 60,
      text: "第二段",
      language: "zh",
      audioAssetRef: `sha256:${"b".repeat(64)}`,
      clipDurationInFrames: 55,
    },
  ];

  it("derives one audio track, one cue per segment and shot-relative burn-in cues", () => {
    const derived = deriveNarrationDelivery({
      fps: 30,
      scope: "project",
      shots: [
        { shotId: "a", deliveryStartFrame: 0 },
        { shotId: "b", deliveryStartFrame: 90 },
      ],
      segments,
      durationInFrames: 200,
    });
    expect(derived.audioDocument.tracks).toHaveLength(1);
    const track = derived.audioDocument.tracks[0]!;
    expect(track.kind).toBe("narration");
    // b's delivery start is 90, so its clip starts at 95 (sorted after a's 10).
    expect(track.clips.map((clip) => clip.startFrame)).toEqual([10, 95]);
    expect(track.clips.map((clip) => clip.durationInFrames)).toEqual([40, 55]);
    expect(derived.captionTrack.cues.map((cue) => [cue.startFrame, cue.endFrame])).toEqual([
      [10, 60],
      [95, 155],
    ]);
    // Burn-in cues are shot-relative regardless of scope.
    expect(derived.burnInCuesByShot.get("b")![0]).toEqual({
      startFrame: 5,
      endFrame: 65,
      text: "第二段",
    });
  });

  it("is a pure function of its inputs (equal inputs yield equal documents)", () => {
    const input = {
      fps: 30,
      scope: "shot" as const,
      shots: [{ shotId: "a", deliveryStartFrame: 0 }],
      segments: [segments[0]!],
      durationInFrames: 90,
    };
    expect(JSON.stringify(deriveNarrationDelivery(input))).toBe(
      JSON.stringify(deriveNarrationDelivery(input)),
    );
  });

  it("fails closed when a clip is longer than its window (nothing is truncated)", () => {
    expect(() =>
      deriveNarrationDelivery({
        fps: 30,
        scope: "shot",
        shots: [{ shotId: "a", deliveryStartFrame: 0 }],
        segments: [{ ...segments[0]!, clipDurationInFrames: 999 }],
        durationInFrames: 90,
      }),
    ).toThrow(NarrationDeliveryError);
  });
});

describe("FP49 narrationSegmentsOf", () => {
  it("extracts narration invocations in atFrame order and ignores others", () => {
    const shot = {
      id: "shot-1",
      capability: [
        { capabilityId: "camera.move", params: {}, time: { atFrame: 0, durationInFrames: 10 } },
        {
          capabilityId: NARRATION_CAPABILITY_ID,
          params: { text: "b", voiceId: "melo-zh-default", language: "zh" },
          time: { atFrame: 50, durationInFrames: 20 },
        },
        {
          capabilityId: NARRATION_CAPABILITY_ID,
          params: { text: "a", voiceId: "melo-zh-default", language: "zh" },
          time: { atFrame: 10, durationInFrames: 20 },
        },
      ],
    };
    const segments = narrationSegmentsOf(shot);
    expect(segments.map((segment) => segment.params.text)).toEqual(["a", "b"]);
    expect(segments.map((segment) => segment.index)).toEqual([0, 1]);
  });
});
