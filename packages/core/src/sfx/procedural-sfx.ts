// Stage 4 — Deterministic Frame-Synced Procedural SFX Synthesizer.
//
// Synthesizes 6 broadcast-ready (48 kHz, 16-bit PCM WAV) UI & motion sound
// effects strictly from pure math + seeded PRNG (no Web Audio DOM dependency,
// no network, no external binaries — 100% deterministic across Linux/Windows/Colab).
//
// Directly addresses the Fable 5.2 forensic finding: 68% of standout motion
// works gain perceived polish from frame-accurate clicks, keystrokes, whooshes,
// and impacts aligned to visual events.

export const PROCEDURAL_SFX_KINDS = [
  "keystroke",
  "click",
  "whoosh",
  "impact",
  "chime",
  "riser",
] as const;

export type ProceduralSfxKind = (typeof PROCEDURAL_SFX_KINDS)[number];

export interface SfxCue {
  readonly kind: ProceduralSfxKind;
  /** Exact 0-based video frame where the SFX transient lands. */
  readonly atFrame: number;
  /** Linear gain in [0, 1.5], default 0.7. */
  readonly gain?: number;
  /** Deterministic seed for subtle pitch/noise variation. */
  readonly seed?: number;
}

export interface RenderSfxTrackInput {
  readonly cues: readonly SfxCue[];
  readonly durationFrames: number;
  readonly fps: number;
  readonly sampleRate?: number;
}

export interface RenderedSfxTrack {
  readonly wavBytes: Uint8Array;
  readonly sampleRate: number;
  readonly sampleCount: number;
  readonly durationSeconds: number;
  readonly peakAmplitude: number;
  readonly cueCount: number;
}

/** Deterministic Mulberry32 PRNG in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Synthesize one mono float32 cue buffer in [-1, 1] at `sampleRate`. */
export function synthesizeSfxCue(
  kind: ProceduralSfxKind,
  sampleRate = 48_000,
  seed = 1,
): Float32Array {
  const rng = mulberry32(seed ^ (kind.charCodeAt(0) * 2654435761));
  const pitchJitter = 0.94 + rng() * 0.12;
  const twoPi = Math.PI * 2;

  switch (kind) {
    case "keystroke": {
      const len = Math.max(1, Math.round(sampleRate * 0.045));
      const out = new Float32Array(len);
      let lp = 0;
      for (let i = 0; i < len; i += 1) {
        const t = i / sampleRate;
        const env = Math.exp(-t * 115);
        const noise = rng() * 2 - 1;
        lp = lp * 0.68 + noise * 0.32;
        const click = (noise - lp) * 0.55;
        const body = Math.sin(twoPi * 1850 * pitchJitter * t) * Math.exp(-t * 180) * 0.45;
        const thock = Math.sin(twoPi * 260 * pitchJitter * t) * Math.exp(-t * 95) * 0.35;
        out[i] = (click + body + thock) * env;
      }
      return out;
    }
    case "click": {
      const len = Math.max(1, Math.round(sampleRate * 0.036));
      const out = new Float32Array(len);
      for (let i = 0; i < len; i += 1) {
        const t = i / sampleRate;
        const primary = Math.sin(twoPi * 3400 * pitchJitter * t) * Math.exp(-t * 240);
        const tail = Math.sin(twoPi * 1200 * pitchJitter * t) * Math.exp(-t * 140) * 0.4;
        const snap = (rng() * 2 - 1) * Math.exp(-t * 320) * 0.35;
        out[i] = primary * 0.65 + tail + snap;
      }
      return out;
    }
    case "whoosh": {
      const dur = 0.26;
      const len = Math.max(1, Math.round(sampleRate * dur));
      const out = new Float32Array(len);
      let lp1 = 0;
      let lp2 = 0;
      for (let i = 0; i < len; i += 1) {
        const t = i / sampleRate;
        const u = t / dur;
        const env = Math.sin(Math.PI * u) ** 1.6;
        const noise = rng() * 2 - 1;
        const alpha = 0.04 + 0.24 * Math.sin(Math.PI * u);
        lp1 += alpha * (noise - lp1);
        lp2 += alpha * (lp1 - lp2);
        const air = (lp1 - lp2 * 0.5) * 2.2;
        const sweep = Math.sin(twoPi * (160 + 260 * u) * t) * 0.16;
        out[i] = (air + sweep) * env;
      }
      return out;
    }
    case "impact": {
      const dur = 0.28;
      const len = Math.max(1, Math.round(sampleRate * dur));
      const out = new Float32Array(len);
      let phase = 0;
      for (let i = 0; i < len; i += 1) {
        const t = i / sampleRate;
        const freq = 46 + 110 * Math.exp(-t * 26);
        phase += (twoPi * freq) / sampleRate;
        const sub = Math.sin(phase) * Math.exp(-t * 11.5);
        const transient = (rng() * 2 - 1) * Math.exp(-t * 160) * 0.35;
        out[i] = sub * 0.8 + transient;
      }
      return out;
    }
    case "chime": {
      const dur = 0.34;
      const len = Math.max(1, Math.round(sampleRate * dur));
      const out = new Float32Array(len);
      for (let i = 0; i < len; i += 1) {
        const t = i / sampleRate;
        const attack = Math.min(1, t / 0.006);
        const decay = Math.exp(-t * 10);
        const f1 = Math.sin(twoPi * 880 * pitchJitter * t) * 0.55;
        const f2 = Math.sin(twoPi * 1318.5 * pitchJitter * t) * 0.35 * Math.exp(-t * 6);
        const f3 = Math.sin(twoPi * 1760 * pitchJitter * t) * 0.15 * Math.exp(-t * 14);
        out[i] = (f1 + f2 + f3) * attack * decay;
      }
      return out;
    }
    case "riser": {
      const dur = 0.45;
      const len = Math.max(1, Math.round(sampleRate * dur));
      const out = new Float32Array(len);
      let phase = 0;
      let lp = 0;
      for (let i = 0; i < len; i += 1) {
        const t = i / sampleRate;
        const u = t / dur;
        const env = u * u * (1 - Math.max(0, (u - 0.92) / 0.08));
        const freq = 180 + 540 * u * u;
        phase += (twoPi * freq) / sampleRate;
        const noise = rng() * 2 - 1;
        lp += (0.05 + 0.25 * u) * (noise - lp);
        out[i] = (Math.sin(phase) * 0.45 + lp * 0.55) * env;
      }
      return out;
    }
  }
}

/** Encode a mono float32 buffer in [-1, 1] into a standard 16-bit PCM RIFF/WAVE file. */
export function encodeMonoWav16(samples: Float32Array, sampleRate = 48_000): Uint8Array {
  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }
  return new Uint8Array(buf);
}

/**
 * Mix frame-aligned SFX cues into a single deterministic 16-bit PCM WAV track
 * with soft-clip limiting (`0.88 * tanh(x)`) to stay safely below -1.0 dBTP.
 */
export function renderSfxCueTrackWav(input: RenderSfxTrackInput): RenderedSfxTrack {
  const sampleRate = input.sampleRate ?? 48_000;
  const fps = Math.max(1, input.fps);
  const durationSeconds = Math.max(0, input.durationFrames) / fps;
  const sampleCount = Math.max(1, Math.round(durationSeconds * sampleRate));
  const mix = new Float32Array(sampleCount);

  for (let idx = 0; idx < input.cues.length; idx += 1) {
    const cue = input.cues[idx]!;
    const gain = Math.max(0, Math.min(1.5, cue.gain ?? 0.7));
    if (gain === 0 || cue.atFrame < 0) continue;
    const startSample = Math.round((cue.atFrame / fps) * sampleRate);
    if (startSample >= sampleCount) continue;
    const wave = synthesizeSfxCue(cue.kind, sampleRate, cue.seed ?? idx + 1);
    const limit = Math.min(wave.length, sampleCount - startSample);
    for (let i = 0; i < limit; i += 1) {
      mix[startSample + i] = (mix[startSample + i] ?? 0) + (wave[i] ?? 0) * gain;
    }
  }

  let peakAmplitude = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const limited = Math.tanh(mix[i] ?? 0) * 0.88;
    mix[i] = limited;
    const abs = Math.abs(limited);
    if (abs > peakAmplitude) peakAmplitude = abs;
  }

  return Object.freeze({
    wavBytes: encodeMonoWav16(mix, sampleRate),
    sampleRate,
    sampleCount,
    durationSeconds: Number(durationSeconds.toFixed(4)),
    peakAmplitude: Number(peakAmplitude.toFixed(4)),
    cueCount: input.cues.length,
  });
}

/**
 * Derive realistic, frame-aligned SFX cues for a code-walkthrough or UI shot
 * (throttled mechanical keystrokes, 1-frame-lead transition whooshes, and
 * highlight chimes).
 */
export function deriveCodeWalkthroughSfxCues(input: {
  readonly typingStartFrame?: number;
  readonly typingChars?: number;
  readonly typingRate?: number;
  readonly transitionFrames?: readonly number[];
  readonly highlightFrames?: readonly number[];
  readonly impactFrames?: readonly number[];
}): readonly SfxCue[] {
  const cues: SfxCue[] = [];

  if ((input.typingChars ?? 0) > 0) {
    const start = input.typingStartFrame ?? 0;
    const rate = Math.max(0.5, input.typingRate ?? 3);
    const stepChars = Math.max(3, Math.round(rate * 1.5));
    for (let c = 0; c < (input.typingChars ?? 0); c += stepChars) {
      const atFrame = start + Math.floor(c / rate);
      cues.push({ kind: "keystroke", atFrame, gain: 0.34, seed: c + 17 });
    }
  }

  for (const f of input.transitionFrames ?? []) {
    cues.push({ kind: "whoosh", atFrame: Math.max(0, f - 1), gain: 0.58, seed: f + 3 });
  }
  for (const f of input.highlightFrames ?? []) {
    cues.push({ kind: "chime", atFrame: f, gain: 0.42, seed: f + 7 });
  }
  for (const f of input.impactFrames ?? []) {
    cues.push({ kind: "impact", atFrame: f, gain: 0.65, seed: f + 11 });
  }

  cues.sort((a, b) => a.atFrame - b.atFrame);
  return Object.freeze(cues);
}
