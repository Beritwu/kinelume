import { describe, expect, it } from "vitest";

import {
  PROCEDURAL_SFX_KINDS,
  deriveCodeWalkthroughSfxCues,
  renderSfxCueTrackWav,
  synthesizeSfxCue,
} from "./procedural-sfx.js";

describe("Stage 4 — Deterministic Frame-Synced Procedural SFX Engine", () => {
  it("synthesizes non-silent, deterministic mono waveforms for all 6 cue kinds", () => {
    for (const kind of PROCEDURAL_SFX_KINDS) {
      const a = synthesizeSfxCue(kind, 48_000, 42);
      const b = synthesizeSfxCue(kind, 48_000, 42);
      expect(a.length).toBeGreaterThan(1000);
      expect(a).toEqual(b);
      let peak = 0;
      for (let i = 0; i < a.length; i += 1) {
        peak = Math.max(peak, Math.abs(a[i]!));
      }
      expect(peak).toBeGreaterThan(0.05);
    }
  });

  it("renders a byte-identical, valid 16-bit PCM WAV track with bounded headroom", () => {
    const cues = deriveCodeWalkthroughSfxCues({
      typingStartFrame: 4,
      typingChars: 60,
      typingRate: 3,
      highlightFrames: [30],
      impactFrames: [45],
      transitionFrames: [75],
    });
    expect(cues.length).toBeGreaterThan(5);

    const run1 = renderSfxCueTrackWav({ cues, durationFrames: 90, fps: 30, sampleRate: 48_000 });
    const run2 = renderSfxCueTrackWav({ cues, durationFrames: 90, fps: 30, sampleRate: 48_000 });

    expect(run1.wavBytes).toEqual(run2.wavBytes);
    expect(run1.sampleCount).toBe(144_000);
    expect(run1.wavBytes.byteLength).toBe(44 + 144_000 * 2);
    // Valid RIFF/WAVE header
    expect(String.fromCharCode(...run1.wavBytes.slice(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...run1.wavBytes.slice(8, 12))).toBe("WAVE");
    // Soft-clipping limiter keeps peak strictly <= 0.88 (< -1.0 dBTP)
    expect(run1.peakAmplitude).toBeGreaterThan(0.1);
    expect(run1.peakAmplitude).toBeLessThanOrEqual(0.88);
  });
});
