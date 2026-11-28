// FP25-caption-track �?caption delivery gate tests (node §10; ACR §6.6).
//
// The gate is pure: a matching track + sidecar passes; an invalid track, an
// out-of-range cue, an unparsable sidecar, a cue-count mismatch, a time mismatch
// and declared-but-empty captions each fail closed. The reading-time entry is
// advisory and never blocks.
import { describe, expect, it } from "vitest";

import { createCheckRegistry } from "../../registry/index.js";
import {
  CAPTION_READING_WORDS_PER_MINUTE,
  evaluateCaptionDelivery,
  evaluateCaptionDeliveryCheck,
  evaluateCaptionReadingTimeCheck,
  frameToMilliseconds,
  type CaptionGateInput,
} from "./index.js";

const SIDECAR_REF = { casRef: `sha256:${"c".repeat(64)}` };
const TRACK_REF = { casRef: `sha256:${"d".repeat(64)}` };

/** A hand-built but standards-shaped SRT sidecar for two cues. */
function srt(cues: ReadonlyArray<{ startMs: number; endMs: number; text: string }>): string {
  return cues
    .map((cue, index) => {
      const fmt = (ms: number): string => {
        const s = Math.floor(ms / 1000);
        const m = Math.floor(s / 60);
        const h = Math.floor(m / 60);
        const pad = (n: number, w: number): string => String(n).padStart(w, "0");
        return `${pad(h, 2)}:${pad(m % 60, 2)}:${pad(s % 60, 2)},${pad(ms % 1000, 3)}`;
      };
      return `${index + 1}\n${fmt(cue.startMs)} --> ${fmt(cue.endMs)}\n${cue.text}\n`;
    })
    .join("\n");
}

function baseInput(overrides: Partial<CaptionGateInput> = {}): CaptionGateInput {
  return {
    captionTrackRef: TRACK_REF,
    sidecarRef: SIDECAR_REF,
    format: "srt",
    fps: 30,
    durationInFrames: 60,
    track: {
      language: "en",
      cues: [
        { startFrame: 0, endFrame: 30, text: "Hello world" },
        { startFrame: 30, endFrame: 60, text: "Second line" },
      ],
    },
    sidecarText: srt([
      { startMs: frameToMilliseconds(0, 30), endMs: frameToMilliseconds(30, 30), text: "Hello world" },
      { startMs: frameToMilliseconds(30, 30), endMs: frameToMilliseconds(60, 30), text: "Second line" },
    ]),
    ...overrides,
  };
}

describe("FP25 caption delivery gate", () => {
  it("passes a matching track and sidecar and registers the two entries", () => {
    const run = evaluateCaptionDelivery(baseInput());
    expect(run.verdict).toBe("pass");
    expect(run.blockedBy).toEqual([]);
    expect(run.entries.map((entry) => entry.id)).toEqual([
      "delivery.captions",
      "delivery.captions.reading-time",
    ]);
    expect(run.entries[0]?.["layer-tag"]).toBe("delivery-container");
    expect(run.entries[0]?.gate).toBe("fail-closed");
    expect(run.entries[1]?.gate).toBe("advisory");
    // The fail-closed entry's evidence-ref points at the sidecar.
    expect(run.entries[0]?.["evidence-ref"].casRef).toBe(SIDECAR_REF.casRef);

    const registry = createCheckRegistry();
    const registration = registry.register(run.entries);
    expect(registration.valid).toBe(true);
    expect(registry.size).toBe(2);
  });

  it("fails closed when declared captions carry no cue", () => {
    const outcome = evaluateCaptionDeliveryCheck(
      baseInput({ track: { language: "en", cues: [] } }),
    );
    expect(outcome.verdict).toBe("fail");
  });

  it("fails closed on an overlapping / inverted / out-of-range / empty cue", () => {
    const cases: CaptionGateInput["track"][] = [
      { language: "en", cues: [
        { startFrame: 0, endFrame: 20, text: "a" },
        { startFrame: 10, endFrame: 30, text: "b" },
      ] },
      { language: "en", cues: [{ startFrame: 30, endFrame: 10, text: "a" }] },
      { language: "en", cues: [{ startFrame: 0, endFrame: 90, text: "a" }] },
      { language: "en", cues: [{ startFrame: 0, endFrame: 10, text: "  " }] },
    ];
    for (const track of cases) {
      expect(evaluateCaptionDeliveryCheck(baseInput({ track })).verdict).toBe("fail");
    }
  });

  it("fails closed on an unparsable sidecar", () => {
    const outcome = evaluateCaptionDeliveryCheck(baseInput({ sidecarText: "not a sidecar" }));
    expect(outcome.verdict).toBe("fail");
    expect(outcome.diagnostic.code).toBe("CAPTIONS_SIDECAR_UNPARSABLE");
  });

  it("fails closed on a sidecar cue-count or time mismatch", () => {
    const short = evaluateCaptionDeliveryCheck(
      baseInput({ sidecarText: srt([{ startMs: 0, endMs: 1000, text: "one" }]) }),
    );
    expect(short.verdict).toBe("fail");

    const shifted = evaluateCaptionDeliveryCheck(
      baseInput({
        sidecarText: srt([
          { startMs: 0, endMs: 999, text: "Hello world" },
          { startMs: 999, endMs: 2000, text: "Second line" },
        ]),
      }),
    );
    expect(shifted.verdict).toBe("fail");
    expect(shifted.diagnostic.code).toBe("CAPTIONS_SIDECAR_TIME_MISMATCH");
  });

  it("reports reading time as advisory only, never blocking", () => {
    const tightened = evaluateCaptionReadingTimeCheck(
      baseInput({
        track: {
          language: "en",
          cues: [
            {
              startFrame: 0,
              endFrame: 1,
              text: "this cue is far too short for the many words it contains and must be flagged",
            },
          ],
        },
      }),
    );
    expect(tightened.gate).toBe("advisory");
    expect(tightened.verdict).not.toBe("fail");
    expect(CAPTION_READING_WORDS_PER_MINUTE).toBe(200);
  });
});
