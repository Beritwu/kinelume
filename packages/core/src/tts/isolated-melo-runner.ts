// FP34-tts-provider (phase B) — the FP30-isolated MeloTTS `TtsEngineRunner`
// (ACR-FACTORY-FP34-002 §6 item 2; node document §6 item 7; FP30-FIX-01 §6).
//
// This is the production replacement for the phase-A fake runner: it runs the
// pinned MeloTTS inside the FP30 AppContainer
// (`createIsolationHost(...).runIsolated(...)`) with the host-configured
// `runtimeRoots` grant, exactly as `packages/core/src/derivation/isolated-runner.ts`
// does for kinocut. There is NO caller change: the seam is
// `TtsEngineRunner.run(invocation) -> TtsEngineRunResult`, and the only caller
// input is the typed invocation the seam already carries.
//
// The launcher is the host-owned `fp34_melo_launcher.py`; it receives a restricted
// JSON parameter document (base64-encoded so it survives the sandbox helper's
// simple command-line quoting) whose paths are all host configuration. The runner
// never accepts a caller path, command, code or unbounded engine parameter, and it
// never runs the real engine outside the gate: when the gate is unavailable the run
// fails closed with the FP30 `ISOLATION_REQUIRED` (no unisolated fallback, I-14).
//
// The WAV the sandbox admits reaches the caller's `outputPath` by a verified CAS
// materialization, so the phase-A ingest/hash flow is unchanged. Word timing is
// reported as `none` (MeloTTS emits none for Mandarin) and is never fabricated.
import { basename, dirname } from "node:path";

import {
  createIsolationHost,
  createIsolationRegistry,
  type IsolationHost,
  type IsolationHostConfig,
  type IsolationLimits,
} from "@motion/isolation";
import { materializeAsset, type ProjectStoreConnection } from "@motion/project-store";

import {
  TTS_OUTPUT_FILE_NAME,
  type TtsEngineInvocation,
  type TtsEngineRunner,
  type TtsEngineRunResult,
  type TtsTiming,
} from "./contract.js";
import { TtsError } from "./errors.js";
import { readPinnedRuntimeHashes, verifyRuntimePins } from "./pins.js";
import { wallClockMsFor, type TtsRuntimeConfig } from "./runtime-config.js";

/** The single registered launcher kind (the closed registry has exactly one entry). */
export const MELO_LAUNCHER_KIND = "melo.narration";

/** The engine id recorded in provenance and the FP31 zero-cost event. */
export const MELO_ENGINE_ID = "melo-tts";

const DEFAULT_TIMING_NONE: TtsTiming = Object.freeze({
  kind: "none",
  reason: "MeloTTS emits no per-word timing for Mandarin; recorded as absent, never fabricated.",
});

/** Configuration for {@link createIsolatedMeloRunner}. */
export interface IsolatedMeloRunnerConfig {
  readonly connection: ProjectStoreConnection;
  readonly casRoot: string;
  readonly projectId: string;
  /** Host-owned runtime configuration (paths, roots, limits); never caller-supplied. */
  readonly runtime: TtsRuntimeConfig;
  /**
   * FP30-FIX-02: an optional host-only seam to build the isolation host, so a test
   * can assert the runner never reaches `runIsolated` when a runtime pin is
   * tampered. Defaults to {@link createIsolationHost}; never caller- or
   * model-supplied.
   */
  readonly createHost?: (config: IsolationHostConfig) => IsolationHost;
}

/** The restricted JSON parameter document the launcher reads (all paths host-fixed). */
export interface MeloLauncherParams {
  readonly text: string;
  readonly speed: number;
  readonly speaker: string;
  readonly outputName: string;
  readonly engineVersion: string;
  readonly device: string;
  readonly meloConfigPath: string;
  readonly meloCkptPath: string;
  readonly hfHome: string;
  readonly nltkData: string;
}

/**
 * Build the restricted launcher parameter document from host configuration and the
 * typed invocation. This is the ONLY place the invocation's text/speed/speaker
 * enter the sandbox, and it is a closed shape: no path, code or command from the
 * invocation can appear here.
 */
export function meloLauncherParams(
  runtime: TtsRuntimeConfig,
  invocation: Pick<TtsEngineInvocation, "normalizedText" | "speed" | "speakerId">,
): MeloLauncherParams {
  return {
    text: invocation.normalizedText,
    speed: invocation.speed,
    speaker: invocation.speakerId,
    outputName: TTS_OUTPUT_FILE_NAME,
    engineVersion: runtime.engineVersion ?? "unknown",
    device: runtime.device,
    meloConfigPath: runtime.meloConfigPath,
    meloCkptPath: runtime.meloCkptPath,
    hfHome: runtime.hfHome,
    nltkData: runtime.nltkData,
  };
}

/** The base64-encoded parameter document the sandbox helper passes as one token. */
export function meloLauncherParamsToken(
  runtime: TtsRuntimeConfig,
  invocation: TtsEngineInvocation,
): string {
  return Buffer.from(JSON.stringify(meloLauncherParams(runtime, invocation)), "utf8").toString(
    "base64",
  );
}

/** The closed launcher registry: exactly one host-defined launcher (the launcher script). */
export function createMeloLaunchers(
  runtime: TtsRuntimeConfig,
  paramsToken: string,
): ReturnType<typeof createIsolationRegistry> {
  return createIsolationRegistry([
    {
      kind: MELO_LAUNCHER_KIND,
      command: runtime.python,
      argTemplate: [
        runtime.launcherPath,
        "--params-b64",
        paramsToken,
        "--output-dir",
        "{outputDir}",
      ],
      outputKinds: ["audio"],
    },
  ]);
}

/**
 * Create the FP30-isolated MeloTTS narration runner: the production `TtsEngineRunner`.
 *
 * The returned runner accepts only the typed invocation; the interpreter, the
 * launcher, its parameter document paths and the sandbox grant are all
 * host-configured.
 */
export function createIsolatedMeloRunner(config: IsolatedMeloRunnerConfig): TtsEngineRunner {
  const runtime = config.runtime;
  if (runtime.runtimeRoots.length === 0) {
    throw new TtsError(
      "TTS_RUNNER_UNAVAILABLE",
      "the local TTS runtime configuration declares no sandbox runtime roots; the pinned " +
        "engine cannot be read inside the FP30 gate (host configuration defect).",
    );
  }

  return {
    describe(): { readonly kind: string; readonly engineId: string } {
      return { kind: "fp30-isolated-melo", engineId: MELO_ENGINE_ID };
    },

    async run(invocation: TtsEngineInvocation): Promise<TtsEngineRunResult> {
      // FP30-FIX-02 §6 item 5(c): re-hash the interpreter, the launcher and the
      // checkpoint immediately before the sandboxed run. The expected hashes are
      // host-held: an explicit `runtimePinHashes` wins, else the operator's PINS.json
      // runtime entries. A tampered (or unpinned) artifact fails closed here, so
      // `runIsolated` is never reached.
      const expected =
        runtime.runtimePinHashes ??
        readPinnedRuntimeHashes(runtime.enginePinsFile, runtime.runtimePinKeys);
      verifyRuntimePins({
        python: runtime.python,
        launcherPath: runtime.launcherPath,
        meloCkptPath: runtime.meloCkptPath,
        expected,
      });

      const registry = createMeloLaunchers(runtime, meloLauncherParamsToken(runtime, invocation));
      const buildHost = config.createHost ?? createIsolationHost;
      const host: IsolationHost = buildHost({
        registry,
        projectId: config.projectId,
        connection: config.connection,
        casRoot: config.casRoot,
        sandboxHelperPath: runtime.sandboxHelperPath,
        appContainerName: runtime.appContainerName,
        stagingRoot: runtime.stagingRoot,
        runtimeRoots: runtime.runtimeRoots,
      });
      const limits: IsolationLimits = {
        maxMemoryBytes: runtime.maxMemoryBytes,
        maxJobMemoryBytes: runtime.maxJobMemoryBytes ?? runtime.maxMemoryBytes,
        maxProcessCount: runtime.maxProcessCount,
        maxWallClockMs: wallClockMsFor(runtime, invocation.normalizedText),
        maxOutputBytes: runtime.maxOutputBytes,
        maxOutputFiles: runtime.maxOutputFiles,
      };

      const started = Date.now();
      // IsolationError (ISOLATION_REQUIRED / SANDBOX_LIMIT / ISOLATION_JOB_FAILED /
      // ISOLATION_OUTPUT_INVALID / ISOLATION_RUNTIME_ROOT_INVALID) propagates
      // unchanged: there is deliberately no unisolated fallback (I-14).
      const result = host.runIsolated({ kind: MELO_LAUNCHER_KIND, params: {} }, [], limits);
      const outputRef = result.outputs[0];
      if (outputRef === undefined || result.outputs.length !== 1) {
        throw new TtsError(
          "TTS_OUTPUT_MISSING",
          `the sandboxed MeloTTS run reported success but produced ${result.outputs.length} ` +
            "outputs; exactly one WAV was expected.",
        );
      }

      // Bring the gate's CAS output to the caller's output path so the existing
      // phase-A read/hash/ingest flow is unchanged.
      materializeAsset(config.connection, config.casRoot, {
        projectId: config.projectId,
        assetRef: outputRef,
        workspace: dirname(invocation.outputPath),
        fileName: basename(invocation.outputPath),
      });

      return {
        engineId: MELO_ENGINE_ID,
        engineVersion: runtime.engineVersion,
        timing: DEFAULT_TIMING_NONE,
        exitCode: 0,
        timedOut: false,
        wallClockMs: Date.now() - started,
        stderr: "",
      };
    },
  };
}
