// FP51-validation-honesty §10 test 13 — D12/D13 on a REAL artifact.
//
// Authority: docs/construction/VM-FACTORY-001/FP51-validation-honesty.md §6 item 1
// and §10 test 13. Env-gated on `KINOCUT_E2E=1` (kinocut only; no Chrome): it
// builds real MP4s through the production export path (a frame-sequence timeline
// + `mixAndMux`, no second media tool, I-13), measures them through the REAL
// FP12 producer path (`evaluateArtifact` over kinocut) and asserts the delivery
// gate's D12/D13 honesty facts:
//
//   * a KNOWN-BAD artifact (a black span, produced through kinocut only) yields
//     the D12 advisory (`D12_SEGMENTS_PRESENT`) carrying the real measured
//     segment, never "no silence/black segment detected";
//   * a KNOWN-GOOD artifact (a non-black video WITH a non-silent audio track, so
//     both detectors measured) yields the measured-empty `D12_OK`;
//   * D13 is always `n/a` (no masking/delivery-warning source exists);
//   * the merged delivery run has exactly one entry per check id (no duplicate).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";

import {
  createStdioKinocutTransport,
  exportViaKinocut,
  mixAndMux,
  type KinocutTimeline,
  type KinocutTransport,
} from "@motion/export-ffmpeg";
import { evaluateArtifact, type MeasurementEvaluation } from "@motion/measurement-producers";
import type { DeliveryExpectedSpec } from "@motion/verifier";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const enabled = process.env["KINOCUT_E2E"] === "1";

// kinocut's `edit` timeline emits its default 25 fps; the request frame clock
// must match the produced artifact exactly (the producer extracts every frame).
const FPS = 25;
const FRAME_COUNT = 20;
const WIDTH = 320;
const HEIGHT = 240;
const DURATION_SECONDS = FRAME_COUNT / FPS;

const EXPECTED_SPEC: DeliveryExpectedSpec = {
  width: WIDTH,
  height: HEIGHT,
  frameRate: { numerator: FPS, denominator: 1 },
  frameCount: FRAME_COUNT,
  video: { codec: "h264" },
  audio: { required: false },
  durationSeconds: DURATION_SECONDS,
};

/** Minimal, dependency-free PNG writer (true solid colour, no gradient). */
function writeSolidPng(path: string, rgb: readonly [number, number, number]): void {
  const crc32 = (buf: Uint8Array): number => {
    let c = ~0;
    for (let i = 0; i < buf.length; i += 1) {
      c ^= buf[i] as number;
      for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (~c) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // truecolour RGB
  const stride = 1 + WIDTH * 3;
  const raw = Buffer.alloc(HEIGHT * stride);
  for (let y = 0; y < HEIGHT; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    for (let x = 0; x < WIDTH; x += 1) {
      const p = rowStart + 1 + x * 3;
      raw[p] = rgb[0];
      raw[p + 1] = rgb[1];
      raw[p + 2] = rgb[2];
    }
  }
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  writeFileSync(path, png);
}

/** Minimal 16-bit PCM mono WAV writer (a continuous tone; no FFmpeg/kinocut). */
function writeToneWav(path: string, seconds: number, frequency: number): void {
  const sampleRate = 44_100;
  const count = Math.floor(sampleRate * seconds);
  const data = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i += 1) {
    const sample = Math.round(Math.sin((2 * Math.PI * frequency * i) / sampleRate) * 0.5 * 32767);
    data.writeInt16LE(sample, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  writeFileSync(path, Buffer.concat([header, data]));
}

let root = "";
let transport: KinocutTransport;
let workCounter = 0;

async function buildVideo(frames: readonly (readonly [number, number, number])[]): Promise<string> {
  const framesDir = join(root, "frames", String((workCounter += 1)));
  mkdirSync(framesDir, { recursive: true });
  const paths = frames.map((rgb, index) => {
    const p = join(framesDir, `f${String(index).padStart(3, "0")}.png`);
    writeSolidPng(p, rgb);
    return p;
  });
  const outputPath = join(root, "video", `v${workCounter}.mp4`);
  mkdirSync(dirname(outputPath), { recursive: true });
  const timeline: KinocutTimeline = {
    width: WIDTH,
    height: HEIGHT,
    duration: DURATION_SECONDS,
    tracks: [{ type: "video", clips: paths.map((source) => ({ source, duration: 1 / FPS })) }],
    export: { format: "mp4" },
  };
  await exportViaKinocut(
    { timeline, outputSpec: { outputPath, format: "mp4" } },
    { allowedRoots: [root], transport, tempDir: join(root, "kinocut-temp") },
  );
  return outputPath;
}

async function measure(artifactPath: string): Promise<MeasurementEvaluation> {
  const evaluation = await evaluateArtifact(
    {
      artifactPath,
      allowedRoots: [root],
      frameRate: { numerator: FPS, denominator: 1 },
      expectedSpec: EXPECTED_SPEC,
      workDirectory: join(root, "measure-work", `run-${(workCounter += 1)}`),
    },
    { transport },
  );
  if (evaluation.facts === null) {
    process.stdout.write(
      `[FP51-T13] measurement unavailable for ${artifactPath}: ${evaluation.unavailableReason}\n`,
    );
  }
  return evaluation;
}

function d12D13(evaluation: MeasurementEvaluation): {
  d12: { code?: string; verdict: string; confidence: string };
  d13: { code?: string; verdict: string; confidence: string };
  ids: readonly string[];
} {
  const results = evaluation.delivery?.results ?? [];
  const byId = new Map(results.map((r) => [r.checkId, r]));
  const read = (id: string) => {
    const r = byId.get(id);
    if (r === undefined) throw new Error(`no ${id} result`);
    return {
      verdict: r.verdict,
      confidence: r.confidence,
      code: r.diagnostic.code,
    };
  };
  return { d12: read("D12"), d13: read("D13"), ids: results.map((r) => r.checkId) };
}

beforeAll(() => {
  if (!enabled) return;
  root = mkdtempSync(join(tmpdir(), "fp51-prod-validate-"));
  mkdirSync(join(root, "kinocut-temp"), { recursive: true });
  const bin = process.env["KINOCUT_BIN"]?.trim();
  if (bin === undefined || bin.length === 0) {
    throw new Error("FP51 test 13 requires KINOCUT_BIN");
  }
  transport = createStdioKinocutTransport({ command: bin, tempDir: join(root, "kinocut-temp") });
});

afterAll(() => {
  if (root.length > 0) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe.skipIf(!enabled)("FP51 §10 test 13 — real D12/D13 (kinocut only)", () => {
  it(
    "a known-bad black-span artifact yields the D12 advisory with the real segment; D13 is n/a",
    async () => {
      const GREY: readonly [number, number, number] = [128, 128, 128];
      const BLACK: readonly [number, number, number] = [0, 0, 0];
      const frames = Array.from({ length: FRAME_COUNT }, (_v, i) =>
        i < 2 ? BLACK : GREY,
      );
      const badPath = await buildVideo(frames);
      const evaluation = await measure(badPath);
      expect(evaluation.facts).not.toBeNull();
      const { d12, d13, ids } = d12D13(evaluation);

      process.stdout.write(
        `[FP51-T13-bad] d12=${JSON.stringify(d12)} d13=${JSON.stringify(d13)} ids=${ids.join(",")}\n`,
      );

      expect(d12.code).toBe("D12_SEGMENTS_PRESENT");
      expect(d12.verdict).toBe("pass"); // advisory: recorded, not blocking
      expect(d12.confidence).toBe("check");
      expect(d13.confidence).toBe("n/a");
      expect(d13.code).toBe("D13_UNMEASURED");
      // Exactly one entry per check id (no duplicate).
      expect(new Set(ids).size).toBe(ids.length);
    },
    300_000,
  );

  it(
    "a known-good artifact with a non-silent audio track yields measured-empty D12_OK",
    async () => {
      const frames = Array.from({ length: FRAME_COUNT }, (_v, i) =>
        (i % 2 === 0 ? [96, 96, 96] : [160, 160, 160]) as readonly [number, number, number],
      );
      const videoPath = await buildVideo(frames);
      const wav = join(root, "tone.wav");
      writeToneWav(wav, DURATION_SECONDS, 440);
      const goodPath = join(root, "video", "good.mp4");
      await mixAndMux(
        {
          videoPath,
          tracks: [{ source: wav, startSeconds: 0, gain: 1 }],
          outputPath: goodPath,
          keepSourceAudio: false,
          audioBitrate: "192k",
        },
        { transport, allowedRoots: [root] },
      );

      const evaluation = await measure(goodPath);
      expect(evaluation.facts).not.toBeNull();
      const { d12, d13, ids } = d12D13(evaluation);

      process.stdout.write(
        `[FP51-T13-good] d12=${JSON.stringify(d12)} d13=${JSON.stringify(d13)} ` +
          `silenceRanges=${JSON.stringify(evaluation.facts?.audio.silenceRanges)} ` +
          `blackSpans=${JSON.stringify(evaluation.facts?.frames?.blackSpans)}\n`,
      );

      expect(d12.code).toBe("D12_OK");
      expect(d12.confidence).toBe("clean");
      expect(d13.confidence).toBe("n/a");
      expect(new Set(ids).size).toBe(ids.length);
    },
    300_000,
  );
});
