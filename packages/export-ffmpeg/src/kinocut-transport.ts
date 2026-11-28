// N05-04 FFmpeg On-Demand Export — default kinocut stdio transport.
//
// kinocut is an external service (PyPI `kinocut`, CLI `kino`), integrated as an
// on-demand one-shot subprocess, not forked (ARCHITECTURE.md §1; §9). This is
// the ONLY place in the repo that starts a process for audio/video post-
// processing, and it starts `kino`, never `ffmpeg`/`ffprobe`. All FFmpeg argv
// and filtergraph construction stays inside kinocut (I-13).
//
// IPC shape: local stdio, so the I-5 network surface is absent by construction
// (no host, no port, no CORS). A network transport, if ever added, must satisfy
// I-5 (loopback + mandatory auth); see `network-binding.ts`.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import {
  DEFAULT_KINOCUT_COMMAND,
  KINOCUT_BIN_ENV,
  PINNED_KINOCUT_PATCHED_SOURCE_SHA,
  PINNED_KINOCUT_VERSION,
  type KinocutAudioQualityInvocation,
  type KinocutAudioWaveformInvocation,
  type KinocutCapabilities,
  type KinocutConvertInvocation,
  type KinocutExtractAudioInvocation,
  type KinocutFrameExtractionInvocation,
  type KinocutImageSequenceInvocation,
  type KinocutInvocation,
  type KinocutMixAudioInvocation,
  type KinocutProbeInvocation,
  type KinocutRawResult,
  type KinocutSoundTrack,
  type KinocutTransport,
  type KinocutTransportDescriptor,
} from "./contracts.js";
import { ExportError } from "./errors.js";
import { canonicalJsonStringify } from "./hash.js";
import { runBoundedProcess } from "./quota.js";

/** Configuration for {@link createStdioKinocutTransport}. */
export interface StdioKinocutTransportConfig {
  /** Executable to run; defaults from {@link KINOCUT_BIN_ENV} then the platform default. */
  readonly command?: string;
  /** Environment for the child; defaults to the current process environment. */
  readonly env?: NodeJS.ProcessEnv;
  /** Parent directory for the transient timeline file; defaults to the OS temp dir. */
  readonly tempDir?: string;
  /** Working directory for the child. */
  readonly cwd?: string;
  /** Injectable clock (ms). */
  readonly now?: () => number;
}

/**
 * Resolve the kinocut executable.
 *
 * The env override wins; otherwise a platform-appropriate default is used. We
 * return a bare token (optionally with `.exe`), never a path with arguments, so
 * the token can be passed directly to `spawn` with `shell: false`.
 */
export function resolveKinocutCommand(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const override = env[KINOCUT_BIN_ENV];
  if (typeof override === "string" && override.trim().length > 0) {
    return override.trim();
  }
  if (platform === "win32") {
    return `${DEFAULT_KINOCUT_COMMAND}.exe`;
  }
  return DEFAULT_KINOCUT_COMMAND;
}

/** Build the structured argv for a `kino edit` call (global flags precede the command). */
export function buildEditArgv(outputPath: string, timelinePath: string): string[] {
  return ["--format", "json", "edit", timelinePath, "-o", outputPath];
}

/**
 * Build the structured argv for a frame-exact `kino create-from-images` call.
 *
 * ACR-FACTORY-FP04-FIX-01-R2 §6 item 4: the frame list travels through
 * `--list <file>` only; individual frame paths never become argv entries, so a
 * long shot cannot exceed the Windows CreateProcess command-line limit. The
 * rate is the composition's integer fps.
 */
export function buildImageSequenceArgv(
  listPath: string,
  fps: number,
  outputPath: string,
): string[] {
  return [
    "--format",
    "json",
    "create-from-images",
    "--list",
    listPath,
    "-f",
    String(fps),
    "-o",
    outputPath,
  ];
}

/**
 * Serialize the ordered frame paths to the UTF-8 list file body.
 *
 * kinocut reads one absolute image path per line. A path containing a line
 * break would silently split into two entries, so such a path is refused before
 * any file is written.
 */
export function formatImageSequenceList(framePaths: readonly string[]): string {
  if (framePaths.length === 0) {
    throw new ExportError("INVALID_REQUEST", "image-sequence export needs at least one frame path");
  }
  for (const framePath of framePaths) {
    if (framePath.includes("\n") || framePath.includes("\r")) {
      throw new ExportError(
        "INVALID_REQUEST",
        "an image-sequence frame path contains a line break and cannot be listed",
      );
    }
    if (!isAbsolute(framePath)) {
      throw new ExportError(
        "PATH_REJECTED",
        `image-sequence frame path is not absolute: ${framePath}`,
      );
    }
  }
  return `${framePaths.join("\n")}\n`;
}

/**
 * Attest `exact-probe` from the `info --help` text (ACR-FACTORY-FP05-FIX-01).
 *
 * Pure and exported so the gate is testable without a kinocut install.
 */
export function attestExactProbe(helpText: string, exitCode: number): boolean {
  return exitCode === 0 && /--exact\b/.test(helpText);
}

/**
 * Attest `exact-image-sequence` from the `create-from-images --help` text.
 *
 * ACR-FACTORY-FP04-FIX-01-R2 §6 item 3: the patched build is the only one that
 * advertises BOTH the `--list FILE` input and the rational `num/den` rate form
 * on the `create-from-images` command. A stock 1.16.1 build advertises neither,
 * so an unpatched binary that merely shares the version string is refused. The
 * marker set is deliberately narrow (three independent tokens) so a lookalike
 * or a partially patched build cannot pass.
 */
export function attestExactImageSequence(helpText: string, exitCode: number): boolean {
  if (exitCode !== 0) return false;
  if (!/\bcreate-from-images\b/.test(helpText)) return false;
  if (!/--list\s+FILE\b/.test(helpText)) return false;
  if (!/\brational\b/i.test(helpText)) return false;
  if (!/\bnum\/den\b/i.test(helpText)) return false;
  return true;
}

/**
 * Build the structured argv for the read-only `kino info` probe (global flags
 * precede the command). This is the authorized real-container validation path:
 * kinocut performs the ffprobe-backed read, so I-13 (FFmpeg only via kinocut)
 * is preserved and this client never calls `ffprobe` directly.
 */
export function buildInfoArgv(inputPath: string, exact = false): string[] {
  return exact
    ? ["--format", "json", "info", inputPath, "--exact"]
    : ["--format", "json", "info", inputPath];
}

/**
 * Format a frame timestamp for the kinocut CLI.
 *
 * Avoids scientific notation (which some argument parsers reject) by falling
 * back to fixed-point when `String` would emit an exponent.
 */
export function formatFrameTimestamp(timeSeconds: number): string {
  const text = String(timeSeconds);
  if (text.includes("e") || text.includes("E")) {
    return timeSeconds.toFixed(9);
  }
  return text;
}

/**
 * Build the structured argv for a `kino extract-frame` call (global flags
 * precede the command). kinocut owns the decode; this client never spawns
 * `ffmpeg`/`ffprobe` (I-13).
 */
export function buildExtractFrameArgv(
  inputPath: string,
  timeSeconds: number,
  outputPath: string,
): string[] {
  return [
    "--format",
    "json",
    "extract-frame",
    inputPath,
    "-t",
    formatFrameTimestamp(timeSeconds),
    "-o",
    outputPath,
  ];
}

/**
 * Build the structured argv for a `kino mix-audio` call (FP24).
 *
 * The typed {@link KinocutSoundTrack} fields are composed into kinocut's own
 * `--sounds` JSON contract (`path`, `start`, `volume`, `fade_in`, `fade_out`).
 * This is passing typed data to kinocut, exactly as the `edit` timeline does;
 * the client builds no FFmpeg argument or filtergraph string (I-13).
 */
export function buildMixAudioArgv(
  videoPath: string,
  sounds: readonly KinocutSoundTrack[],
  keepSourceAudio: boolean,
  audioBitrate: string | undefined,
  outputPath: string,
): string[] {
  const encoded = sounds.map((sound) => ({
    path: sound.source,
    start: sound.startSeconds,
    volume: sound.gain,
    ...(sound.fadeInSeconds !== undefined ? { fade_in: sound.fadeInSeconds } : {}),
    ...(sound.fadeOutSeconds !== undefined ? { fade_out: sound.fadeOutSeconds } : {}),
  }));
  return [
    "--format",
    "json",
    "mix-audio",
    videoPath,
    "--sounds",
    JSON.stringify(encoded),
    keepSourceAudio ? "--keep-source" : "--no-keep-source",
    ...(audioBitrate !== undefined && audioBitrate.length > 0
      ? ["--audio-bitrate", audioBitrate]
      : []),
    "-o",
    outputPath,
  ];
}

/** Build the structured argv for a `kino video-quality-check` read (FP24). */
export function buildAudioQualityArgv(inputPath: string): string[] {
  return ["--format", "json", "video-quality-check", inputPath];
}

/** Build the structured argv for a `kino audio-waveform` read (FP24). */
export function buildAudioWaveformArgv(inputPath: string, bins: number | undefined): string[] {
  return bins === undefined
    ? ["--format", "json", "audio-waveform", inputPath]
    : ["--format", "json", "audio-waveform", "-b", String(bins), inputPath];
}

/**
 * Build the structured argv for a `kino convert` call (FP29 derivation).
 *
 * The client passes a typed container/quality only; kinocut owns every FFmpeg
 * argument and filtergraph (I-13).
 */
export function buildConvertArgv(
  inputPath: string,
  format: string,
  quality: string | undefined,
  outputPath: string,
): string[] {
  return [
    "--format",
    "json",
    "convert",
    inputPath,
    "-f",
    format,
    ...(quality !== undefined && quality.length > 0 ? ["-q", quality] : []),
    "-o",
    outputPath,
  ];
}

/**
 * Build the structured argv for a `kino extract-audio` call (FP29 derivation).
 *
 * The client passes a typed audio format only; kinocut owns the decode (I-13).
 */
export function buildExtractAudioArgv(
  inputPath: string,
  format: string,
  outputPath: string,
): string[] {
  return ["--format", "json", "extract-audio", inputPath, "-f", format, "-o", outputPath];
}

const versionCache = new Map<string, string | null>();
const capabilitiesCache = new Map<string, KinocutCapabilities>();

async function probeKinocutVersion(
  command: string,
  config: StdioKinocutTransportConfig,
): Promise<string | null> {
  if (versionCache.has(command)) {
    return versionCache.get(command) ?? null;
  }
  try {
    const result = await runBoundedProcess(command, ["--version"], {
      timeoutMs: 30_000,
      maxStdoutBytes: 64 * 1024,
      maxStderrBytes: 64 * 1024,
      ...(config.env !== undefined ? { env: config.env } : {}),
      ...(config.now !== undefined ? { now: config.now } : {}),
    });
    const match = /(\d+\.\d+\.\d+)/.exec(result.stdout) ?? /(\d+\.\d+\.\d+)/.exec(result.stderr);
    const version = match?.[1] ?? null;
    versionCache.set(command, version);
    return version;
  } catch {
    versionCache.set(command, null);
    return null;
  }
}

/**
 * Attest the build's capabilities from its own `--help` output.
 *
 * ACR-FACTORY-FP05-FIX-01 §6 item 1: `exact-probe` is attested once per
 * executable and per process from `info --help`. ACR-FACTORY-FP04-FIX-01-R2 §6
 * item 3 adds `exact-image-sequence`, attested from `create-from-images --help`
 * (list file + rational rate form). Both fail closed when the help command
 * cannot run or the markers are absent. Cached per command.
 */
async function probeKinocutCapabilities(
  command: string,
  config: StdioKinocutTransportConfig,
): Promise<KinocutCapabilities> {
  const cached = capabilitiesCache.get(command);
  if (cached !== undefined) {
    return cached;
  }
  const runHelp = async (
    argv: readonly string[],
    maxBytes: number,
  ): Promise<{
    exitCode: number;
    text: string;
  }> => {
    try {
      const result = await runBoundedProcess(command, argv, {
        timeoutMs: 30_000,
        maxStdoutBytes: maxBytes,
        maxStderrBytes: maxBytes,
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
      return { exitCode: result.exitCode, text: `${result.stdout}\n${result.stderr}` };
    } catch {
      return { exitCode: -1, text: "" };
    }
  };

  const infoHelp = await runHelp(["info", "--help"], 256 * 1024);
  const imagesHelp = await runHelp(["create-from-images", "--help"], 256 * 1024);
  const capabilities: KinocutCapabilities = {
    exactProbe: attestExactProbe(infoHelp.text, infoHelp.exitCode),
    exactImageSequence: attestExactImageSequence(imagesHelp.text, imagesHelp.exitCode),
  };
  capabilitiesCache.set(command, capabilities);
  return capabilities;
}

/** Test seam: clear the cached version so a fake command is re-probed. */
export function __resetKinocutVersionCache(): void {
  versionCache.clear();
  capabilitiesCache.clear();
}

/**
 * Create the production transport: spawn kinocut once per export.
 *
 * The timeline is serialized in its canonical form (so the same timeline always
 * yields the same file bytes and hash) and written to a private temp directory
 * that is removed after the call.
 */
export function createStdioKinocutTransport(
  config: StdioKinocutTransportConfig = {},
): KinocutTransport & {
  detectScenes(inputPath: string, minimumSeconds: number): Promise<readonly number[]>;
} {
  const command = config.command ?? resolveKinocutCommand();

  return {
    describe(): KinocutTransportDescriptor {
      return { kind: "stdio-cli", command };
    },

    async detectScenes(inputPath, minimumSeconds) {
      if (!isAbsolute(inputPath) || !Number.isFinite(minimumSeconds) || minimumSeconds <= 0) {
        throw new Error(
          "Scene detection needs an absolute video path and positive minimum duration.",
        );
      }
      const result = await runBoundedProcess(
        command,
        ["--format", "json", "detect-scenes", inputPath, "--min-duration", String(minimumSeconds)],
        { ...config, timeoutMs: 120_000, maxStdoutBytes: 1024 * 1024, maxStderrBytes: 64 * 1024 },
      );
      if (result.timedOut || result.exitCode !== 0) {
        throw new Error(`Kinocut scene detection failed: ${result.stderr.slice(-1000)}`);
      }
      const response = JSON.parse(result.stdout) as {
        success?: boolean;
        duration?: number;
        scenes?: { start_frame: number; end_frame: number; end: number }[];
      };
      const scenes = response.scenes;
      if (
        response.success !== true ||
        !Number.isFinite(response.duration) ||
        !Array.isArray(scenes)
      ) {
        throw new Error("Kinocut returned an invalid scene list.");
      }
      // The final end is rounded from container duration. The caller uses the decoded
      // frame count there. An ultra-short final scene can be omitted by Kinocut.
      const cuts = scenes.map(({ start_frame, end_frame }) => {
        if (
          !Number.isSafeInteger(start_frame) ||
          start_frame < 0 ||
          !Number.isSafeInteger(end_frame) ||
          end_frame < start_frame
        ) {
          throw new Error("Kinocut returned an invalid scene frame interval.");
        }
        return start_frame;
      });
      const last = scenes.at(-1);
      if (last && response.duration! - last.end > 0.005) cuts.push(last.end_frame);
      return cuts;
    },

    async invoke(invocation: KinocutInvocation): Promise<KinocutRawResult> {
      const baseDir = config.tempDir ?? tmpdir();
      const callDir = mkdtempSync(join(baseDir, "n05-04-kinocut-"));
      const timelinePath = join(callDir, "timeline.json");
      const timelineText = canonicalJsonStringify(invocation.timeline);
      writeFileSync(timelinePath, timelineText, "utf8");

      const argv = buildEditArgv(invocation.outputPath, timelinePath);

      try {
        const result = await runBoundedProcess(command, argv, {
          timeoutMs: invocation.timeoutMs,
          maxStdoutBytes: invocation.maxStdoutBytes,
          maxStderrBytes: invocation.maxStderrBytes,
          ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
          ...(config.env !== undefined ? { env: config.env } : {}),
          ...(config.now !== undefined ? { now: config.now } : {}),
        });
        const kinocutVersion = await probeKinocutVersion(command, config);
        return {
          command,
          argv,
          kinocutVersion,
          exitCode: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
          timedOut: result.timedOut,
          stdoutBytes: result.stdoutBytes,
          stderrBytes: result.stderrBytes,
          wallClockMs: result.wallClockMs,
        };
      } finally {
        try {
          rmSync(callDir, { recursive: true, force: true });
        } catch {
          // transient-file cleanup is best-effort
        }
      }
    },

    async imageSequence(invocation: KinocutImageSequenceInvocation): Promise<KinocutRawResult> {
      // Supported-build gate FIRST: the version string is not enough, because
      // the patched build and a stock 1.16.1 report the same string.
      const capabilities = await probeKinocutCapabilities(command, config);
      const kinocutVersion = await probeKinocutVersion(command, config);
      if (kinocutVersion !== PINNED_KINOCUT_VERSION) {
        throw new ExportError(
          "KINOCUT_BUILD_UNSUPPORTED",
          `image-sequence export requires kinocut ${PINNED_KINOCUT_VERSION}; ` +
            `the executable reports ${JSON.stringify(kinocutVersion)}`,
        );
      }
      if (capabilities.exactProbe !== true) {
        throw new ExportError(
          "KINOCUT_BUILD_UNSUPPORTED",
          "image-sequence export requires the exact-probe capability (`info --exact`)",
        );
      }
      if (capabilities.exactImageSequence !== true) {
        throw new ExportError(
          "KINOCUT_BUILD_UNSUPPORTED",
          "image-sequence export requires the exact-image-sequence capability " +
            "(`create-from-images --list` plus the rational rate form); this build " +
            `is not the patched source ${PINNED_KINOCUT_PATCHED_SOURCE_SHA}`,
        );
      }
      // Defense in depth: the client already refuses both, but a direct caller
      // of the transport must not be able to hand kinocut an unsupported rate.
      if (!Number.isInteger(invocation.fps) || invocation.fps < 1 || invocation.fps > 60) {
        throw new ExportError(
          "IMAGE_SEQUENCE_FPS_UNSUPPORTED",
          `image-sequence v1 supports integer frame rates in [1, 60]; got ${invocation.fps}`,
        );
      }

      const baseDir = config.tempDir ?? tmpdir();
      const callDir = mkdtempSync(join(baseDir, "n05-04-kinocut-images-"));
      const listPath = join(callDir, "frames.txt");
      writeFileSync(listPath, formatImageSequenceList(invocation.framePaths), "utf8");
      const argv = buildImageSequenceArgv(listPath, invocation.fps, invocation.outputPath);

      try {
        const result = await runBoundedProcess(command, argv, {
          timeoutMs: invocation.timeoutMs,
          maxStdoutBytes: invocation.maxStdoutBytes,
          maxStderrBytes: invocation.maxStderrBytes,
          ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
          ...(config.env !== undefined ? { env: config.env } : {}),
          ...(config.now !== undefined ? { now: config.now } : {}),
        });
        return {
          command,
          argv,
          kinocutVersion,
          capabilities,
          exitCode: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
          timedOut: result.timedOut,
          stdoutBytes: result.stdoutBytes,
          stderrBytes: result.stderrBytes,
          wallClockMs: result.wallClockMs,
        };
      } finally {
        try {
          rmSync(callDir, { recursive: true, force: true });
        } catch {
          // transient-list cleanup is best-effort
        }
      }
    },

    async probe(invocation: KinocutProbeInvocation): Promise<KinocutRawResult> {
      const argv = buildInfoArgv(invocation.inputPath, invocation.exact === true);
      const result = await runBoundedProcess(command, argv, {
        timeoutMs: invocation.timeoutMs,
        maxStdoutBytes: invocation.maxStdoutBytes,
        maxStderrBytes: invocation.maxStderrBytes,
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
      return {
        command,
        argv,
        kinocutVersion: await probeKinocutVersion(command, config),
        capabilities: await probeKinocutCapabilities(command, config),
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut,
        stdoutBytes: result.stdoutBytes,
        stderrBytes: result.stderrBytes,
        wallClockMs: result.wallClockMs,
      };
    },

    async extractFrame(invocation: KinocutFrameExtractionInvocation): Promise<KinocutRawResult> {
      const argv = buildExtractFrameArgv(
        invocation.inputPath,
        invocation.timeSeconds,
        invocation.outputPath,
      );
      const result = await runBoundedProcess(command, argv, {
        timeoutMs: invocation.timeoutMs,
        maxStdoutBytes: invocation.maxStdoutBytes,
        maxStderrBytes: invocation.maxStderrBytes,
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
      return {
        command,
        argv,
        kinocutVersion: await probeKinocutVersion(command, config),
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut,
        stdoutBytes: result.stdoutBytes,
        stderrBytes: result.stderrBytes,
        wallClockMs: result.wallClockMs,
      };
    },

    async mixAudio(invocation: KinocutMixAudioInvocation): Promise<KinocutRawResult> {
      const argv = buildMixAudioArgv(
        invocation.videoPath,
        invocation.sounds,
        invocation.keepSourceAudio,
        invocation.audioBitrate,
        invocation.outputPath,
      );
      const result = await runBoundedProcess(command, argv, {
        timeoutMs: invocation.timeoutMs,
        maxStdoutBytes: invocation.maxStdoutBytes,
        maxStderrBytes: invocation.maxStderrBytes,
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
      return {
        command,
        argv,
        kinocutVersion: await probeKinocutVersion(command, config),
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut,
        stdoutBytes: result.stdoutBytes,
        stderrBytes: result.stderrBytes,
        wallClockMs: result.wallClockMs,
      };
    },

    async audioQuality(invocation: KinocutAudioQualityInvocation): Promise<KinocutRawResult> {
      const argv = buildAudioQualityArgv(invocation.inputPath);
      const result = await runBoundedProcess(command, argv, {
        timeoutMs: invocation.timeoutMs,
        maxStdoutBytes: invocation.maxStdoutBytes,
        maxStderrBytes: invocation.maxStderrBytes,
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
      return {
        command,
        argv,
        kinocutVersion: await probeKinocutVersion(command, config),
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut,
        stdoutBytes: result.stdoutBytes,
        stderrBytes: result.stderrBytes,
        wallClockMs: result.wallClockMs,
      };
    },

    async audioWaveform(invocation: KinocutAudioWaveformInvocation): Promise<KinocutRawResult> {
      const argv = buildAudioWaveformArgv(invocation.inputPath, invocation.bins);
      const result = await runBoundedProcess(command, argv, {
        timeoutMs: invocation.timeoutMs,
        maxStdoutBytes: invocation.maxStdoutBytes,
        maxStderrBytes: invocation.maxStderrBytes,
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
      return {
        command,
        argv,
        kinocutVersion: await probeKinocutVersion(command, config),
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut,
        stdoutBytes: result.stdoutBytes,
        stderrBytes: result.stderrBytes,
        wallClockMs: result.wallClockMs,
      };
    },

    async convert(invocation: KinocutConvertInvocation): Promise<KinocutRawResult> {
      const argv = buildConvertArgv(
        invocation.inputPath,
        invocation.format,
        invocation.quality,
        invocation.outputPath,
      );
      const result = await runBoundedProcess(command, argv, {
        timeoutMs: invocation.timeoutMs,
        maxStdoutBytes: invocation.maxStdoutBytes,
        maxStderrBytes: invocation.maxStderrBytes,
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
      return {
        command,
        argv,
        kinocutVersion: await probeKinocutVersion(command, config),
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut,
        stdoutBytes: result.stdoutBytes,
        stderrBytes: result.stderrBytes,
        wallClockMs: result.wallClockMs,
      };
    },

    async extractAudio(invocation: KinocutExtractAudioInvocation): Promise<KinocutRawResult> {
      const argv = buildExtractAudioArgv(
        invocation.inputPath,
        invocation.format,
        invocation.outputPath,
      );
      const result = await runBoundedProcess(command, argv, {
        timeoutMs: invocation.timeoutMs,
        maxStdoutBytes: invocation.maxStdoutBytes,
        maxStderrBytes: invocation.maxStderrBytes,
        ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
        ...(config.env !== undefined ? { env: config.env } : {}),
        ...(config.now !== undefined ? { now: config.now } : {}),
      });
      return {
        command,
        argv,
        kinocutVersion: await probeKinocutVersion(command, config),
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut,
        stdoutBytes: result.stdoutBytes,
        stderrBytes: result.stderrBytes,
        wallClockMs: result.wallClockMs,
      };
    },
  };
}
