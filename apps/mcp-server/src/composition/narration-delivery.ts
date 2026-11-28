// FP49-production-audio-caption-wiring — the app-side narration delivery port
// (ACR-FACTORY-FP49-001 §6 item 3; node §6 item 3).
//
// The composition root builds this port from the HOST TTS runtime configuration
// and installs it on the facade. Everything here is host configuration: the
// pinned MeloTTS install and PINS, the FP30 sandbox helper, the CAS root, the
// kinocut transport and the FP31 cost recorder. Nothing is model-supplied and no
// field is reachable from a typed `narration.speak` request (I-1/I-2/I-3). When
// the host has not provided the sandbox helper + staging root, no port is built
// and the facade refuses every narration invocation (fail closed).
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { NarrationDeliveryPort } from "@motion/core/narration-delivery";
import { createCostGovernanceApi } from "@motion/core/cost";
import {
  createIsolatedMeloRunner,
  synthesizeNarration,
  type TtsRuntimeConfig,
} from "@motion/core/tts";
import {
  createStdioKinocutTransport,
  mixAndMux,
  type KinocutTransport,
} from "@motion/export-ffmpeg";
import { materializeAsset, type ProjectStoreConnection } from "@motion/project-store";

/** Environment variables the host sets to enable production narration. */
export const TTS_SANDBOX_HELPER_ENV = "MOTION_TTS_SANDBOX_HELPER";
/** Directory under which the FP30 sandbox stages fresh per-run trees. */
export const TTS_STAGING_ROOT_ENV = "MOTION_TTS_STAGING_ROOT";

/** The host inputs the root reads to build the narration runtime (never a model). */
export interface NarrationHostInputs {
  readonly sandboxHelperPath: string;
  readonly stagingRoot: string;
  readonly appContainerName?: string;
}

/** Options of {@link createNarrationDeliveryPort}. */
export interface CreateNarrationDeliveryPortOptions {
  readonly connection: ProjectStoreConnection;
  readonly projectId: string;
  readonly casRoot: string;
  readonly dataDir: string;
  /** Pre-built runtime config (tests); otherwise built from the host inputs. */
  readonly runtimeConfig: TtsRuntimeConfig;
  /** Overridable clock for deterministic tests. */
  readonly now?: () => number;
}

const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

/**
 * Build the host-only narration delivery port. The returned port's `isConfigured`
 * reflects only host-side availability (sandbox helper + runtime); the facade
 * additionally refuses a revision that carries an attached ref.
 */
export function createNarrationDeliveryPort(
  options: CreateNarrationDeliveryPortOptions,
): NarrationDeliveryPort {
  const { connection, casRoot, runtimeConfig } = options;
  const workspace = join(options.dataDir, "tts-workspace");
  mkdirSync(workspace, { recursive: true });
  const stagingRoot = runtimeConfig.stagingRoot;
  mkdirSync(stagingRoot, { recursive: true });
  const transport = createStdioKinocutTransport({
    tempDir: join(options.dataDir, "kinocut-narration"),
  });
  const pins = {
    pinsFile: runtimeConfig.enginePinsFile,
    roots: runtimeConfig.enginePinRoots,
  };
  const sessionId = `mcp-root:${options.projectId}`;
  const now = options.now ?? (() => Date.now());

  return {
    casRoot,
    captionFormat: "srt",
    isConfigured(): boolean {
      return (
        existsSync(runtimeConfig.sandboxHelperPath) && existsSync(runtimeConfig.enginePinsFile)
      );
    },
    async synthesize(request, context) {
      const runner = createIsolatedMeloRunner({
        connection,
        casRoot,
        projectId: context.projectId,
        runtime: runtimeConfig,
      });
      const cost = createCostGovernanceApi({ connection });
      const started = now();
      const result = await synthesizeNarration(connection, casRoot, request, {
        runner,
        pins,
        cost,
        context: {
          projectId: context.projectId,
          sessionId,
          revisionId: context.revisionId,
          shotId: context.shotId,
        },
        workspace,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxOutputBytes: DEFAULT_MAX_OUTPUT_BYTES,
        now,
      });
      return {
        audioAssetRef: result.audioAssetRef,
        canonicalRequestHash: result.canonicalRequestHash,
        synthSeconds: (now() - started) / 1000,
      };
    },
    async probeAudioDurationSeconds(casRef) {
      const path = this.resolveAssetPath(casRef);
      // A synthesized narration clip is a BARE audio file: `kino info --exact`
      // (the `probeAudioFacts` container read) refuses it with "No video stream
      // found", so the duration is read through the audio-only `kino
      // audio-waveform` read instead (kinocut only, I-13; node §6 item 5).
      const raw = await transport.audioWaveform({
        operation: "audio-waveform",
        inputPath: path,
        timeoutMs: DEFAULT_TIMEOUT_MS,
        maxStdoutBytes: DEFAULT_MAX_OUTPUT_BYTES,
        maxStderrBytes: DEFAULT_MAX_OUTPUT_BYTES,
      });
      if (raw.timedOut || raw.exitCode !== 0) {
        throw new Error(
          `audio-waveform failed (exit ${raw.exitCode}) for ${casRef}: ${(raw.stderr || raw.stdout).slice(0, 300)}`,
        );
      }
      const start = raw.stdout.indexOf("{");
      const parsed = JSON.parse(raw.stdout.slice(start)) as { duration?: unknown };
      const seconds = parsed.duration;
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
        throw new Error(
          `kinocut measured no usable audio duration for ${casRef} (audio-waveform duration=${String(seconds)}).`,
        );
      }
      return seconds;
    },
    resolveAssetPath(casRef) {
      return materializeAsset(connection, casRoot, {
        projectId: options.projectId,
        assetRef: casRef,
        workspace,
        fileName: `narration-${casRef.slice("sha256:".length, "sha256:".length + 12)}.wav`,
      }).path;
    },
    mixAndMuxInvoker: createAudioMixer(workspace, transport),
  };
}

export function createTimelineMixer(workspace: string): NarrationDeliveryPort["mixAndMuxInvoker"] {
  mkdirSync(workspace, { recursive: true });
  const transport = createStdioKinocutTransport({ tempDir: workspace });
  return async (request, options) => {
    const stage = mkdtempSync(join(workspace, "clips-"));
    try {
      const tracks = request.tracks.map((track, i) => {
        const path = join(stage, `clip-${i}.wav`);
        copyFileSync(track.path, path);
        return { ...track, path };
      });
      return await createAudioMixer(stage, transport)({ ...request, tracks }, options);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  };
}

function createAudioMixer(
  workspace: string,
  transport: KinocutTransport,
): NarrationDeliveryPort["mixAndMuxInvoker"] {
  return async (request, invokerOptions) => {
    // The narration clips live under the host TTS workspace (they are
    // materialised from CAS there); union it into the mux path policy so the
    // host-resolved asset is admissible without widening the model's roots.
    const allowedRoots = [...new Set([...(invokerOptions?.allowedRoots ?? []), workspace])];
    const result = await mixAndMux(
      {
        videoPath: request.videoPath,
        tracks: request.tracks.map((track) => ({
          source: track.path,
          startSeconds: track.startSeconds,
          gain: track.gain,
          ...(track.fadeInSeconds !== undefined ? { fadeInSeconds: track.fadeInSeconds } : {}),
          ...(track.fadeOutSeconds !== undefined ? { fadeOutSeconds: track.fadeOutSeconds } : {}),
        })),
        outputPath: request.outputPath,
        keepSourceAudio: request.keepSourceAudio,
        ...(request.audioBitrate !== undefined ? { audioBitrate: request.audioBitrate } : {}),
      },
      { ...(invokerOptions ?? {}), allowedRoots, transport },
    );
    const byPath = new Map(request.tracks.map((track) => [track.path, track.casRef]));
    return {
      output: result.output,
      audioInputs: result.audioInputs.map((input) => ({
        casRef: byPath.get(input.source) ?? input.source,
        startSeconds: input.startSeconds,
        gain: input.gain,
        fadeInSeconds: input.fadeInSeconds,
        fadeOutSeconds: input.fadeOutSeconds,
      })),
      muxSettings: result.muxSettings,
      outputAudioTrackCount: result.outputAudioTrackCount,
      kinocutVersion: result.invocation.kinocutVersion,
      diagnostics: result.diagnostics,
    };
  };
}
