// FP49-production-audio-caption-wiring — spike S0 (node §6 item 0; ACR §6, §8).
//
// EVIDENCE ONLY: no product merge, no assertion that gates the build. On the
// owner's hardware with the pinned MeloTTS + kinocut it measures:
//   (a) the synthesized audio seconds for 20 / 60 / 120 Mandarin characters and
//       the kinocut-measured duration of the produced WAV (window sizing);
//   (b) whether kinocut can produce an audio stream from the FP34 WAV: a real
//       `mix-audio` of the WAV into a real MP4, probed through kinocut;
//   (c) the wall time and (via the launcher facts) the compute of the
//       synthesize -> probe -> mix path. The zero-argument production root's
//       stdio JSON-RPC server applies NO request timeout (see
//       `apps/mcp-server/src/server/jsonrpc.ts` and `src/index.ts`), so a render
//       that synthesizes is bounded only by the TTS wall-clock policy.
// Runs only with ISOLATION_E2E=1 TTS_E2E=1.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";

import { sandboxHelperSourcePath } from "@motion/isolation";
import {
  createStdioKinocutTransport,
  exportViaKinocut,
  mixAndMux,
} from "@motion/export-ffmpeg";
import {
  TTS_MEMORY_CEILING_BYTES,
  defaultTtsRuntimeConfig,
  meloLauncherParamsToken,
  wallClockMsFor,
  type TtsEngineInvocation,
  type TtsRuntimeConfig,
} from "@motion/core/tts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ENABLED = process.env["ISOLATION_E2E"] === "1" && process.env["TTS_E2E"] === "1";
const CSC = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
const NATIVE_DIR = dirname(sandboxHelperSourcePath());
const APP_CONTAINER = "motion.fp49.tts.s0";
const TEXTS: ReadonlyArray<{ readonly label: string; readonly text: string }> = [
  { label: "20chars", text: "大家好，欢迎来到本节课程，我们开始。" },
  {
    label: "60chars",
    text: "大家好，欢迎来到本节课程。今天我们要一起学习如何用自然语言描述一个视频镜头，并让系统把它变成真实的画面。",
  },
  {
    label: "120chars",
    text: "大家好，欢迎来到本节课程。今天我们要学习的内容是：如何把一个复杂的课程视频拆解成若干个镜头，为每个镜头撰写解说词，并让系统在导出时自动合成配音、生成字幕文件，同时把字幕烧录到画面上。整个过程不需要你写任何代码，只需要用自然语言描述你的想法。",
  },
];

let tempDir: string;
let workspace: string;
let stagingRoot: string;
let helperBuildDir: string;
let runtime: TtsRuntimeConfig;
const facts: Record<string, unknown>[] = [];

function compileNative(): void {
  if (process.platform !== "win32") throw new Error("the sandbox helper is Windows-only");
  if (!existsSync(CSC)) throw new Error(`csc.exe not found at ${CSC}`);
  for (const [src, out] of [
    ["SandboxHelper.cs", "SandboxHelper.exe"],
    ["ProbeProgram.cs", "ProbeProgram.exe"],
  ] as const) {
    const result = spawnSync(
      CSC,
      ["/nologo", "/target:exe", `/out:${join(helperBuildDir, out)}`, join(NATIVE_DIR, src)],
      { encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(`failed to compile ${src}: ${result.stderr}`);
  }
}

let crcTable: number[] | null = null;
function crc32(buf: Buffer): number {
  if (crcTable === null) {
    crcTable = [];
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of buf) crc = (crcTable[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A valid 2x2 solid PNG (so kinocut `edit` admits it as a video frame). */
function tinyPng(): Uint8Array {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0, 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.from([0, 255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 255]);
  const idat = deflateSync(raw);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function runLauncher(paramsToken: string, timeoutMs: number): {
  readonly facts: Record<string, unknown> | null;
  readonly wallClockMs: number;
  readonly outputWav: string | null;
  readonly stdout: string;
} {
  const root = mkdtempSync(join(stagingRoot, "fp49-s0-"));
  const inputDir = join(root, "input");
  const outputDir = join(root, "output");
  mkdirSync(inputDir);
  mkdirSync(outputDir);
  const memMb = Math.ceil(TTS_MEMORY_CEILING_BYTES / (1024 * 1024));
  const args = [
    "run",
    APP_CONTAINER,
    String(memMb),
    "8",
    String(timeoutMs),
    inputDir,
    outputDir,
    ...runtime.runtimeRoots.flatMap((entry) => ["--root", entry]),
    runtime.python,
    runtime.launcherPath,
    "--params-b64",
    paramsToken,
    "--output-dir",
    outputDir,
  ];
  const started = Date.now();
  const result = spawnSync(runtime.sandboxHelperPath, args, {
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  const wallClockMs = Date.now() - started;
  const stdout = result.stdout ?? "";
  const line = stdout.split(/\r?\n/).find((entry) => entry.includes('"melo-tts-facts"'));
  const wavPath = join(outputDir, "narration.wav");
  return {
    facts: line === undefined ? null : (JSON.parse(line) as Record<string, unknown>),
    wallClockMs,
    outputWav: existsSync(wavPath) ? wavPath : null,
    stdout,
  };
}

function invocationFor(text: string, outputName: string): TtsEngineInvocation {
  return {
    normalizedText: text,
    voiceId: "melo-zh-default",
    language: "zh",
    speed: 0.85,
    speakerId: "ZH",
    outputPath: join(workspace, outputName),
    timeoutMs: 300_000,
    maxOutputBytes: 64 * 1024 * 1024,
  };
}

beforeAll(() => {
  if (!ENABLED) return;
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp49-s0-"));
  workspace = join(tempDir, "workspace");
  stagingRoot = join(tempDir, "staging");
  helperBuildDir = join(tempDir, "build");
  mkdirSync(workspace);
  mkdirSync(stagingRoot);
  mkdirSync(helperBuildDir);
  mkdirSync(join(tempDir, "kino"), { recursive: true });
  compileNative();
  runtime = defaultTtsRuntimeConfig({
    sandboxHelperPath: join(helperBuildDir, "SandboxHelper.exe"),
    stagingRoot,
    appContainerName: APP_CONTAINER,
  });
});

afterAll(() => {
  if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true });
});

describe.skipIf(!ENABLED)("FP49 spike S0", () => {
  it(
    "measures synthesis seconds per text length (launcher facts)",
    async () => {
      for (const { label, text } of TEXTS) {
        const invocation = invocationFor(text, "s0.wav");
        const capture = runLauncher(
          meloLauncherParamsToken(runtime, invocation),
          wallClockMsFor(runtime, text),
        );
        const memoryLimitHit = /MEMORY_LIMIT=1/.test(capture.stdout);
        const childExit = /CHILD_EXIT=(-?\d+)/.exec(capture.stdout)?.[1] ?? null;
        facts.push({
          label,
          chars: [...text].length,
          ok: capture.outputWav !== null,
          memoryLimitHit,
          childExit,
          wallClockMs: capture.wallClockMs,
          durationSecs: capture.facts?.["durationSecs"] ?? null,
          coldStartSecs: capture.facts?.["coldStartSecs"] ?? null,
          modelLoadSecs: capture.facts?.["modelLoadSecs"] ?? null,
          synthSecs: capture.facts?.["synthSecs"] ?? null,
          sampleRate: capture.facts?.["sampleRate"] ?? null,
        });
      }
      process.stdout.write(`FP49_S0_SYNTH ${JSON.stringify(facts)}\n`);
    },
    900_000,
  );

  it(
    "mixes a real narration WAV into a real MP4 through kinocut and probes the audio stream",
    async () => {
      const transport = createStdioKinocutTransport({ tempDir: join(tempDir, "kino") });
      const rawProbeAudioCodec = async (path: string): Promise<string | null> => {
        const raw = await transport.probe({
          operation: "probe",
          inputPath: path,
          timeoutMs: 60_000,
          maxStdoutBytes: 8 * 1024 * 1024,
          maxStderrBytes: 8 * 1024 * 1024,
        });
        const start = raw.stdout.indexOf("{");
        const parsed = JSON.parse(raw.stdout.slice(start)) as { data?: { audio_codec?: unknown } };
        const codec = parsed.data?.audio_codec;
        return typeof codec === "string" && codec.length > 0 ? codec : null;
      };
      const png = join(tempDir, "frame.png");
      writeFileSync(png, tinyPng());
      const silentMp4 = join(tempDir, "silent.mp4");
      await exportViaKinocut(
        {
          timeline: {
            width: 320,
            height: 240,
            duration: 1,
            tracks: [{ type: "video", clips: [{ source: png, duration: 1 }] }],
            export: { format: "mp4" },
          },
          outputSpec: { outputPath: silentMp4, format: "mp4" },
        },
        { transport, allowedRoots: [tempDir] },
      );
      const silentCodec = await rawProbeAudioCodec(silentMp4);

      const text = TEXTS[1]!.text;
      const invocation = invocationFor(text, "s0-mix.wav");
      const capture = runLauncher(
        meloLauncherParamsToken(runtime, invocation),
        wallClockMsFor(runtime, text),
      );
      if (capture.outputWav === null) {
        throw new Error(`S0 mix launcher produced no WAV; stdout tail: ${capture.stdout.slice(-3000)}`);
      }
      const mixed = join(tempDir, "mixed.mp4");
      const mixedResult = await mixAndMux(
        {
          videoPath: silentMp4,
          tracks: [{ source: capture.outputWav, startSeconds: 0, gain: 1 }],
          outputPath: mixed,
        },
        { transport, allowedRoots: [tempDir] },
      );
      const mixedCodec = await rawProbeAudioCodec(mixed);
      process.stdout.write(
        `FP49_S0_MIX ${JSON.stringify({
          silentAudioCodec: silentCodec,
          mixedReportedTrackCount: mixedResult.outputAudioTrackCount,
          mixedAudioCodec: mixedCodec,
          mixedMuxSettings: mixedResult.muxSettings,
          mixKinocutVersion: mixedResult.invocation.kinocutVersion,
          audioDurationSecondsFromLauncher: capture.facts?.["durationSecs"] ?? null,
        })}\n`,
      );
      expect(mixedResult.outputAudioTrackCount).toBeGreaterThanOrEqual(1);
      expect(mixedCodec).not.toBeNull();
    },
    900_000,
  );
});
