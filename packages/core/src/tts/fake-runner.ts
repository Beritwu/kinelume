// FP34-tts-provider (phase A) — the deterministic FAKE engine runner and its
// pre-recorded WAV fixture (ACR-FACTORY-FP34-002 §6 item 2; node document §6
// item 6).
//
// PHASE A ONLY. This runner is a contract/negative-test stand-in: it writes a
// fixed, committed WAV byte pattern and reports fixed engine facts, so the ingest,
// provenance, cost and idempotency paths can be exercised without running the
// real MeloTTS (which must never run outside the FP30 gate). It emits NO word
// timing. It is never a production engine and is never counted as production
// proof (node §8).
import { writeFileSync } from "node:fs";

import type { TtsEngineInvocation, TtsEngineRunner, TtsEngineRunResult, TtsTiming } from "./contract.js";

const DEFAULT_TIMING_NONE: TtsTiming = Object.freeze({
  kind: "none",
  reason: "MeloTTS emits no per-word timing for Mandarin; recorded as absent, never fabricated.",
});

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    target[offset + i] = text.charCodeAt(i);
  }
}

/**
 * A deterministic, small, valid PCM WAV fixture (8000 Hz mono 16-bit, 0.1 s of a
 * fixed pseudo-random pattern). The same bytes every call, so a deterministic
 * engine's idempotency can be tested end to end through the REAL FP28 ingest.
 */
export function narrationFixtureWav(): Uint8Array {
  const sampleRate = 8000;
  const sampleCount = 800;
  const bytesPerSample = 2;
  const dataBytes = sampleCount * bytesPerSample;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  writeAscii(out, 0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(out, 8, "WAVE");
  writeAscii(out, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(out, 36, "data");
  view.setUint32(40, dataBytes, true);
  let seed = 12345;
  for (let i = 0; i < sampleCount; i += 1) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    view.setInt16(44 + i * bytesPerSample, (seed % 2000) - 1000, true);
  }
  return out;
}

/** Options of {@link createFakeTtsRunner} (all optional; defaults are the happy path). */
export interface FakeTtsRunnerOptions {
  readonly engineId?: string;
  readonly engineVersion?: string | null;
  readonly timing?: TtsTiming;
  /** WAV bytes to write; defaults to {@link narrationFixtureWav}. */
  readonly wav?: () => Uint8Array;
  /** Return a non-zero exit. */
  readonly fail?: boolean;
  /** Return a timeout observation. */
  readonly timedOut?: boolean;
  /** When false, write no output file (drives the `TTS_OUTPUT_MISSING` path). */
  readonly writeOutput?: boolean;
  /** Receives the number of times `run` was invoked (idempotency assertions). */
  readonly counter?: { calls: number };
}

/** A deterministic {@link TtsEngineRunner} for phase-A contract and negative tests. */
export function createFakeTtsRunner(options: FakeTtsRunnerOptions = {}): TtsEngineRunner {
  const engineId = options.engineId ?? "melo-tts";
  const engineVersion = options.engineVersion ?? "fake-phase-a";
  const timing = options.timing ?? DEFAULT_TIMING_NONE;
  let calls = 0;

  return {
    describe: () => ({ kind: "fake", engineId }),
    run: (invocation: TtsEngineInvocation): Promise<TtsEngineRunResult> => {
      calls += 1;
      if (options.counter !== undefined) options.counter.calls = calls;
      if (options.fail === true || options.timedOut === true) {
        return Promise.resolve({
          engineId,
          engineVersion,
          timing,
          exitCode: 1,
          timedOut: options.timedOut === true,
          wallClockMs: 1,
          stderr: "fake runner refused",
        });
      }
      if (options.writeOutput !== false) {
        writeFileSync(invocation.outputPath, options.wav !== undefined ? options.wav() : narrationFixtureWav());
      }
      return Promise.resolve({
        engineId,
        engineVersion,
        timing,
        exitCode: 0,
        timedOut: false,
        wallClockMs: 1,
        stderr: "",
      });
    },
  };
}
