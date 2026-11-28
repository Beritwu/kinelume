// FP34-tts-provider (phase B) — host-owned local-TTS runtime configuration
// (ACR-FACTORY-FP34-002 §6 item 3; node document §6 item 7; FP30-FIX-01 §6).
//
// The real MeloTTS runs inside the FP30 AppContainer, and the AppContainer is
// deny-by-default: outside the freshly staged input/output directories it can read
// only the HOST-configured decoder `runtimeRoots`. This module is the single place
// that describes the pinned MeloTTS install, its offline data and the isolation
// grant. It is constructed by the host (composition root / operator) and is NEVER
// exposed to a model: no field here is reachable from the typed
// `synthesizeNarration` request or from the engine-runner invocation.
//
// Nothing here reads the process environment: the paths are the operator's pinned
// install location, resolved once by the host. The base interpreter directory is
// the REAL uv Python tree (the versioned directory), not the `cpython-3.11-*`
// junction, because `validateRuntimeRoots` refuses a runtime root that canonicalizes
// through a junction.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { TTS_MEMORY_CEILING_BYTES } from "./contract.js";
import {
  DEFAULT_MELO_CHECKPOINT_KEY,
  DEFAULT_MELO_LAUNCHER_KEY,
  DEFAULT_MELO_PYTHON_KEY,
  type TtsRuntimePinHashes,
  type TtsRuntimePinKeys,
} from "./pins.js";

/** The operator's pinned MeloTTS install (outside the repository). */
export const MELOTTS_ROOT = "C:/Users/admin/Tools/melotts";

/**
 * FP30-FIX-02 §6 item 4: the host-configured WHOLE-JOB committed-memory ceiling for
 * a MeloTTS run. The FP30-FIX-02 real-engine measurement recorded `PEAK_JOB_MEMORY`
 * and `PEAK_PROCESS_MEMORY` both about 3.14 GB against the 3 GiB per-process cap
 * (3 221 225 472 B) — within 5 percent of the cap, exactly the case the node calls
 * out (raw figures in `docs/construction/proof/FP30-FIX-02.md`). Setting the job cap
 * explicitly at 4 GiB keeps the job cap from being the accidental limit while the
 * 3 GiB PER-PROCESS cap (unchanged) remains the real single-process guard; the job
 * cap still bounds a multi-process tree far below the 8 x 3 GiB a per-process-only
 * cap would allow. Host-owned; never caller-supplied.
 */
export const TTS_JOB_MEMORY_CEILING_BYTES = 4 * 1024 * 1024 * 1024;
/**
 * The REAL uv-managed CPython 3.11 base interpreter directory. `pyvenv.cfg`'s
 * `home` points at `cpython-3.11-windows-x86_64-none`, which is a junction to this
 * directory; the sandbox refuses a junction, so the host grants the real tree.
 */
export const UV_PYTHON_ROOT =
  "C:/Users/admin/AppData/Roaming/uv/python/cpython-3.11.15-windows-x86_64-none";

/** The wall-clock policy: a base (cold import + load), a per-character charge and a hard cap. */
export interface TtsWallClockPolicy {
  /** Cold-start + model-load allowance in milliseconds. */
  readonly baseMs: number;
  /** Additional allowance per narration character (RTF margin). */
  readonly perCharMs: number;
  /** Absolute ceiling for one sandboxed run. */
  readonly hardCapMs: number;
}

/**
 * Host-owned runtime configuration for {@link import("./isolated-melo-runner.js").createIsolatedMeloRunner}.
 * Every field is host-supplied; none is model-, caller- or job-derived.
 */
export interface TtsRuntimeConfig {
  /** The venv's `python.exe` (the interpreter that runs the launcher inside the sandbox). */
  readonly python: string;
  /** The host-owned launcher script (ships in `packages/core/src/tts/native`). */
  readonly launcherPath: string;
  /** Directories the sandbox grants the container read+execute on (never write). */
  readonly runtimeRoots: readonly string[];
  /** The compiled Windows sandbox helper (host builds it from `SandboxHelper.cs`). */
  readonly sandboxHelperPath: string;
  readonly appContainerName: string;
  /** An existing directory under which fresh sandbox trees are created. */
  readonly stagingRoot: string;
  /** The PINS.json path (host configures it; never the caller). */
  readonly enginePinsFile: string;
  /** The pin-key-segment to host-directory mapping consumed by the pin verifier. */
  readonly enginePinRoots: Readonly<Record<string, string>>;
  /**
   * FP30-FIX-02 §6 item 5(a): the PINS.json keys the host requires to be present.
   * Host configuration, never PINS.json content.
   */
  readonly engineRequiredKeys?: readonly string[];
  /** FP30-FIX-02 §6 item 5(b): the PINS.json key the voice weights hash must equal. */
  readonly engineCheckpointKey?: string;
  /**
   * FP30-FIX-02 §6 item 5(c): the host-held expected sha256 of the interpreter, the
   * launcher and the checkpoint, re-verified immediately before the sandboxed run.
   * Absent means the runner fails closed (`TTS_ENGINE_PINS_INVALID`).
   */
  readonly runtimePinHashes?: TtsRuntimePinHashes;
  /**
   * FP30-FIX-02 §6 item 5(c): the PINS.json keys that carry the interpreter,
   * launcher and checkpoint hashes. Host configuration; defaults to the MeloTTS
   * keys. The runner resolves the expected hashes from these entries when
   * `runtimePinHashes` is not set.
   */
  readonly runtimePinKeys?: TtsRuntimePinKeys;
  /** The pinned MeloTTS source commit, recorded in provenance and reported by the launcher. */
  readonly engineVersion: string | null;
  /** The compute device; CPU is the baseline for this machine. */
  readonly device: string;
  readonly meloConfigPath: string;
  readonly meloCkptPath: string;
  /** The offline Hugging Face cache root (read-only in the sandbox). */
  readonly hfHome: string;
  /** The offline NLTK data root (read-only in the sandbox). */
  readonly nltkData: string;
  readonly wallClock: TtsWallClockPolicy;
  /** The sandbox memory cap in bytes (the owner's 3 GB ceiling). */
  readonly maxMemoryBytes: number;
  /**
   * FP30-FIX-02 §6 item 4: the WHOLE-JOB committed-memory cap in bytes (host-only,
   * never caller-supplied). Defaults to `maxMemoryBytes`; set higher only from a
   * recorded measured job peak (a job counts committed memory summed over every
   * process — a single Python process is not the whole job).
   */
  readonly maxJobMemoryBytes?: number;
  /** The sandbox output byte cap in bytes. */
  readonly maxOutputBytes: number;
  /** The sandbox output file cap; exactly one file (the WAV) is expected. */
  readonly maxOutputFiles: number;
  /** The sandbox process-count cap. */
  readonly maxProcessCount: number;
}

/** Host inputs the operator must supply (they cannot be defaulted). */
export interface TtsRuntimeHostInputs {
  readonly sandboxHelperPath: string;
  readonly stagingRoot: string;
  readonly appContainerName?: string;
  /**
   * FP30-FIX-02 §6 item 5(c): host-held expected sha256 for the interpreter, the
   * launcher and the checkpoint. The operator computes these from the pinned
   * install (see the node's verification command). Omitting them leaves the runner
   * fail-closed (`TTS_ENGINE_PINS_INVALID`).
   */
  readonly runtimePinHashes?: TtsRuntimePinHashes;
  /** FP30-FIX-02 §6 item 5(c): override the PINS.json runtime pin keys. */
  readonly runtimePinKeys?: TtsRuntimePinKeys;
}

/** The absolute path of the host-owned launcher script shipped with this module. */
export function meloLauncherPath(): string {
  return fileURLToPath(new URL("./native/fp34_melo_launcher.py", import.meta.url));
}

/**
 * The default runtime roots for the pinned install: the venv (all Python packages,
 * including `melo`), the REAL uv base interpreter, the model weights, the offline
 * HF cache, the NLTK data and the launcher's own directory. Read+execute only.
 */
export function defaultMeloRuntimeRoots(): readonly string[] {
  return [
    `${MELOTTS_ROOT}/venv`,
    UV_PYTHON_ROOT,
    `${MELOTTS_ROOT}/downloads`,
    `${MELOTTS_ROOT}/hf-cache`,
    `${MELOTTS_ROOT}/nltk_data`,
    dirname(meloLauncherPath()),
  ];
}

/**
 * The default pin-key-segment to host-directory mapping for `PINS.json`.
 *
 * The owner's installed `PINS.json` also pins the runtime interpreter and the
 * host-owned launcher (`python/python.exe`, `launcher/fp34_melo_launcher.py`)
 * alongside the model weights, so those two segments are mapped here too; the
 * verifier still re-hashes and fails closed on every listed file (I-10).
 */
export function defaultMeloPinRoots(): Readonly<Record<string, string>> {
  return {
    melo: `${MELOTTS_ROOT}/downloads/melo`,
    bert: `${MELOTTS_ROOT}/downloads/bert`,
    // FP30-FIX-02 §6 item 5(c): the interpreter and launcher pin roots. The keys
    // (`python/python.exe`, `launcher/fp34_melo_launcher.py`) are operator entries
    // in PINS.json; the runner re-hashes the real paths against them before a run.
    python: `${MELOTTS_ROOT}/venv/Scripts`,
    launcher: dirname(meloLauncherPath()),
  };
}

function requireNonEmpty(value: string, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`TtsRuntimeConfig.${field} must be a non-empty string.`);
  }
  return value;
}

/**
 * Build the host-owned runtime configuration from the operator's pinned install.
 * Only the host calls this; the returned object is passed as the runner config and
 * is never derived from a request.
 */
export function defaultTtsRuntimeConfig(inputs: TtsRuntimeHostInputs): TtsRuntimeConfig {
  return {
    python: `${MELOTTS_ROOT}/venv/Scripts/python.exe`,
    launcherPath: meloLauncherPath(),
    runtimeRoots: defaultMeloRuntimeRoots(),
    sandboxHelperPath: requireNonEmpty(inputs.sandboxHelperPath, "sandboxHelperPath"),
    appContainerName: inputs.appContainerName ?? "motion.fp34.tts.isolated",
    stagingRoot: requireNonEmpty(inputs.stagingRoot, "stagingRoot"),
    enginePinsFile: `${MELOTTS_ROOT}/PINS.json`,
    enginePinRoots: defaultMeloPinRoots(),
    engineRequiredKeys: [DEFAULT_MELO_CHECKPOINT_KEY],
    engineCheckpointKey: DEFAULT_MELO_CHECKPOINT_KEY,
    ...(inputs.runtimePinHashes === undefined ? {} : { runtimePinHashes: inputs.runtimePinHashes }),
    runtimePinKeys: inputs.runtimePinKeys ?? {
      python: DEFAULT_MELO_PYTHON_KEY,
      launcher: DEFAULT_MELO_LAUNCHER_KEY,
      checkpoint: DEFAULT_MELO_CHECKPOINT_KEY,
    },
    engineVersion: "209145371cff8fc3bd60d7be902ea69cbdb7965a",
    device: "cpu",
    meloConfigPath: `${MELOTTS_ROOT}/downloads/melo/config.json`,
    meloCkptPath: `${MELOTTS_ROOT}/downloads/melo/checkpoint.pth`,
    hfHome: `${MELOTTS_ROOT}/hf-cache`,
    nltkData: `${MELOTTS_ROOT}/nltk_data`,
    wallClock: { baseMs: 180_000, perCharMs: 400, hardCapMs: 900_000 },
    maxMemoryBytes: TTS_MEMORY_CEILING_BYTES,
    maxJobMemoryBytes: TTS_JOB_MEMORY_CEILING_BYTES,
    maxOutputBytes: 64 * 1024 * 1024,
    maxOutputFiles: 1,
    maxProcessCount: 8,
  };
}

/**
 * The sandbox wall-clock ceiling for one run: a base allowance plus a per-character
 * charge (measured RTF margin), bounded by the hard cap. Never below the base.
 */
export function wallClockMsFor(config: TtsRuntimeConfig, text: string): number {
  const characters = [...text].length;
  const derived = config.wallClock.baseMs + characters * config.wallClock.perCharMs;
  return Math.min(
    config.wallClock.hardCapMs,
    Math.max(config.wallClock.baseMs, Math.ceil(derived)),
  );
}
