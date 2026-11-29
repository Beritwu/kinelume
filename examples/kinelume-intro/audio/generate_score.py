#!/usr/bin/env python3
"""Generate the original instrumental score for the Kinelume introduction.

Original composition and synthesis for this example; no samples, recordings,
loops, pretrained generators or third-party music are used. This source and its
generated score may be reused under the repository's Apache-2.0 license.

120 seconds · 128 BPM · 48 kHz stereo · eight 15-second arrangements.
The output is a composed, layered electronic instrumental: extended chords,
plucked arpeggios, bass, drums, stereo echoes and restrained transition sounds.
All randomness is seeded. It contains no speech or voice imitation.

Usage (from any directory):
    python3 examples/kinelume-intro/audio/generate_score.py
"""

from __future__ import annotations

import hashlib
import json
import math
import wave
from pathlib import Path

import numpy as np


SAMPLE_RATE = 48_000
BPM = 128
BEAT = 60.0 / BPM
BAR = 4 * BEAT
DURATION = 120.0
SEED = 8101
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "output"
RNG = np.random.default_rng(SEED)
SAMPLES = round(DURATION * SAMPLE_RATE)
MIX = np.zeros((SAMPLES, 2), dtype=np.float32)


def hz(midi: float) -> float:
    return 440.0 * 2.0 ** ((midi - 69) / 12.0)


def clock(duration: float) -> np.ndarray:
    return np.arange(round(duration * SAMPLE_RATE), dtype=np.float64) / SAMPLE_RATE


def envelope(t: np.ndarray, attack: float, release: float) -> np.ndarray:
    """Continuous raised-cosine edges, including releases at the file boundary."""
    duration = len(t) / SAMPLE_RATE
    rise = np.sin(np.minimum(t / max(attack, 1 / SAMPLE_RATE), 1) * np.pi / 2) ** 2
    fall = np.sin(np.minimum(np.maximum(duration - t, 0) / max(release, 1 / SAMPLE_RATE), 1) * np.pi / 2) ** 2
    return rise * fall


def place(mono: np.ndarray, start: float, gain: float = 1.0, pan: float = 0.0) -> None:
    start_sample = round(start * SAMPLE_RATE)
    if start_sample >= SAMPLES:
        return
    offset = max(0, -start_sample)
    start_sample = max(0, start_sample)
    length = min(len(mono) - offset, SAMPLES - start_sample)
    if length <= 0:
        return
    angle = (np.clip(pan, -1, 1) + 1) * np.pi / 4
    signal = mono[offset:offset + length].astype(np.float32) * gain
    MIX[start_sample:start_sample + length, 0] += signal * math.cos(angle)
    MIX[start_sample:start_sample + length, 1] += signal * math.sin(angle)


def pad(notes: list[int], duration: float, section: int) -> np.ndarray:
    t = clock(duration)
    signal = np.zeros_like(t)
    for voice, note in enumerate(notes):
        f = hz(note)
        phase = RNG.uniform(0, 2 * np.pi)
        vibrato = 0.010 * np.sin(2 * np.pi * (0.13 + voice * 0.03) * t + phase)
        for harmonic, weight in [(1, 1.0), (2, 0.23), (3, 0.085), (4, 0.025)]:
            phase_a = 2 * np.pi * f * harmonic * 0.9988 * t + phase + vibrato
            phase_b = 2 * np.pi * f * harmonic * 1.0012 * t - phase - vibrato
            signal += weight * (np.sin(phase_a) + np.sin(phase_b)) * 0.5
    tremolo = 0.88 + 0.12 * np.cos(2 * np.pi * t / (8 * BEAT))
    return signal / len(notes) * envelope(t, 0.55, 1.1) * tremolo


def pluck(note: int, duration: float, brightness: float) -> np.ndarray:
    t = clock(duration)
    f = hz(note)
    signal = np.zeros_like(t)
    for harmonic, weight in [(1, 1.0), (2, 0.33), (3, 0.17), (5, 0.07)]:
        decay = np.exp(-t * (2.7 + harmonic * 1.3))
        signal += np.sin(2 * np.pi * f * harmonic * t + 0.08 * np.sin(2 * np.pi * 2 * f * t)) * weight * decay * brightness ** (harmonic / 4)
    return signal * envelope(t, 0.004, 0.12)


def bass(note: int, duration: float) -> np.ndarray:
    t = clock(duration)
    f = hz(note)
    body = np.sin(2 * np.pi * f * t) + 0.18 * np.sin(4 * np.pi * f * t) + 0.05 * np.sin(6 * np.pi * f * t)
    pulse = 0.76 + 0.24 * np.exp(-t * 9)
    return np.tanh(body * 1.25) * envelope(t, 0.012, 0.09) * pulse


def kick() -> np.ndarray:
    t = clock(0.42)
    frequency = 47 + 103 * np.exp(-t * 45)
    phase = 2 * np.pi * np.cumsum(frequency) / SAMPLE_RATE
    body = np.sin(phase) * np.exp(-t * 12)
    click = RNG.normal(0, 1, len(t)) * np.exp(-t * 600) * 0.035
    return (body + click) * envelope(t, 0.002, 0.06)


def snare() -> np.ndarray:
    t = clock(0.23)
    noise = RNG.normal(0, 1, len(t))
    softened = np.convolve(noise, np.ones(5) / 5, mode="same")
    body = np.sin(2 * np.pi * 188 * t) * np.exp(-t * 30)
    return (softened * 0.64 * np.exp(-t * 20) + body * 0.36) * envelope(t, 0.0015, 0.06)


def hat(open_hat: bool = False) -> np.ndarray:
    t = clock(0.18 if open_hat else 0.075)
    noise = RNG.normal(0, 1, len(t))
    high = noise - np.convolve(noise, np.ones(7) / 7, mode="same")
    softened = np.convolve(high, np.array([0.15, 0.7, 0.15]), mode="same")
    return softened * np.exp(-t * (23 if open_hat else 70)) * envelope(t, 0.001, 0.02)


def transition(section: int) -> None:
    """Short, soft reverse wash and tonal arrival; tied to the eight chapters."""
    boundary = section * 15.0
    if section:
        t = clock(0.85)
        noise = RNG.normal(0, 1, len(t))
        smooth = np.convolve(noise, np.ones(29) / 29, mode="same")
        lift = smooth * (t / 0.85) ** 1.8 * envelope(t, 0.2, 0.06)
        place(lift, boundary - 0.85, 0.075, -0.4)
        place(lift[::-1], boundary, 0.04, 0.45)
    note = [77, 79, 80, 75, 77, 79, 84, 80][section]
    tone = pluck(note, 2.2, 0.8)
    place(tone, boundary + 0.015, 0.058, -0.15)
    place(tone, boundary + BEAT * 0.75, 0.020, 0.6)


def compose() -> None:
    # F minor extended harmony; two bars per chord, eight bars per chapter.
    chords = [
        ([53, 56, 60, 67], 29),  # Fm(add9)
        ([51, 55, 58, 65], 27),  # Eb(add9)
        ([49, 53, 56, 60], 25),  # Dbmaj7
        ([48, 51, 55, 58], 32),  # Abmaj9 / C
    ]
    energy = [0.36, 0.58, 0.76, 0.64, 0.45, 0.72, 0.86, 0.50]
    arp_pattern = [0, 2, 1, 3, 2, 1, 3, 2]
    for section in range(8):
        transition(section)
        intensity = energy[section]
        for local_bar in range(8):
            bar = section * 8 + local_bar
            when = bar * BAR
            chord, root = chords[(local_bar // 2 + (1 if section == 4 else 0)) % 4]
            closing = section == 7 and local_bar >= 6
            if local_bar % 2 == 0:
                duration = min(2 * BAR + 1.05, DURATION - when)
                place(pad(chord, duration, section), when, 0.10 + intensity * 0.045, -0.25)
                place(pad([note + 12 for note in chord[1:]], duration, section), when, 0.035, 0.4)
            if bar >= 2 and not closing:
                # Half-time bass with a pickup; it leaves space for captions.
                for beat, note, length, velocity in [(0, root, 1.5, 1), (2, root, 1.1, 0.85), (3.5, root + 7, 0.4, 0.50)]:
                    place(bass(note, length * BEAT), when + beat * BEAT, 0.14 * intensity * velocity)
            if not closing:
                for step, degree in enumerate(arp_pattern):
                    if section == 0 and (local_bar < 2 or step % 2):
                        continue
                    if section == 4 and step % 2:
                        continue
                    pitch = chord[degree] + 12 + (12 if section == 6 and step == 7 else 0)
                    instant = when + step * BEAT / 2
                    melody = pluck(pitch, 1.15, 0.75 + intensity * 0.2)
                    volume = (0.036 + intensity * 0.02) * (0.75 if step % 2 else 1)
                    pan = -0.38 if step % 2 else 0.35
                    place(melody, instant, volume, pan)
                    place(melody, instant + 0.75 * BEAT, volume * 0.22, -pan)
                    place(melody, instant + 1.5 * BEAT, volume * 0.08, pan)
            if bar >= 4 and not closing:
                beats = [0, 2] if section in [0, 4, 7] else [0, 1.75, 2, 3.5]
                for beat in beats:
                    place(kick(), when + beat * BEAT, 0.20 * intensity * (0.65 if beat % 1 else 1))
                place(snare(), when + 2 * BEAT, 0.11 * intensity, 0.05)
                for step in range(8):
                    if section == 4 and step % 2 == 0:
                        continue
                    place(hat(step == 7 and local_bar % 2 == 1), when + step * BEAT / 2, 0.023 * intensity * (0.65 if step % 2 == 0 else 1), (-1 if step % 2 else 1) * 0.38)
            if section == 7 and local_bar == 6:
                # Resolve the closing card on F minor, then leave its tail audible.
                place(pad([53, 56, 60, 67], DURATION - when, section), when, 0.16)
                place(pluck(77, 3.0, 0.65), when, 0.05, 0.1)


def master() -> tuple[np.ndarray, dict]:
    # Low-level cross-channel room taps, with a different delay on each side.
    dry = MIX.copy()
    for seconds, gain, swap in [(0.043, 0.035, True), (0.079, 0.028, False), (0.131, 0.019, True)]:
        delay = round(seconds * SAMPLE_RATE)
        tail = dry[:-delay, ::-1] if swap else dry[:-delay]
        MIX[delay:] += tail * gain
    MIX[:] -= MIX.mean(axis=0, keepdims=True)
    # Gentle bus saturation, then a true sample-peak ceiling at -1.5 dBFS.
    MIX[:] = np.tanh(MIX * 1.12) / 1.12
    edge = clock(DURATION)
    MIX[:] *= envelope(edge, 0.12, 2.5).astype(np.float32)[:, None]
    peak = float(np.max(np.abs(MIX)))
    ceiling = 10 ** (-1.5 / 20)
    MIX[:] *= ceiling / max(peak, 1e-12)
    rms = float(np.sqrt(np.mean(np.square(MIX, dtype=np.float64))))
    dither = (RNG.random(MIX.shape) - RNG.random(MIX.shape)) / 65536
    pcm = np.clip(np.round((MIX + dither) * 32767), -32768, 32767).astype("<i2")
    return pcm, {
        "samplePeakDbFS": round(20 * math.log10(float(np.max(np.abs(MIX)))) , 3),
        "rmsDbFS": round(20 * math.log10(rms), 3),
        "dcOffset": [float(value) for value in MIX.mean(axis=0)],
        "clippedSamples": int(np.count_nonzero(np.abs(pcm.astype(np.int32)) >= 32767)),
    }


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    compose()
    pcm, levels = master()
    output = OUT / "score.wav"
    with wave.open(str(output), "wb") as wav:
        wav.setnchannels(2)
        wav.setsampwidth(2)
        wav.setframerate(SAMPLE_RATE)
        wav.writeframes(pcm.tobytes())
    raw = output.read_bytes()
    manifest = {
        "title": "Kinelume — Open Motion",
        "composition": "Original procedural instrumental; no third-party samples or voice",
        "license": "Apache-2.0",
        "source": "audio/generate_score.py",
        "seed": SEED,
        "bpm": BPM,
        "sampleRate": SAMPLE_RATE,
        "channels": 2,
        "sampleFrames": SAMPLES,
        "durationSec": DURATION,
        "chapterBoundariesSec": list(range(0, 120, 15)),
        "sha256": "sha256:" + hashlib.sha256(raw).hexdigest(),
        "sourceSha256": "sha256:" + hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        "bytes": len(raw),
        "levels": levels,
    }
    (OUT / "score.manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(output), **manifest}, indent=2))


if __name__ == "__main__":
    main()
