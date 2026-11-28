// FP30-FIX-01-runtime-roots — the FP30-isolated `DerivationRunner`
// (ACR-FACTORY-FP29-002 §6 option A; corrective node FP30-FIX-01).
//
// This is the production replacement for `createKinocutDerivationRunner`'s
// unisolated seam: it runs each frozen recipe through the FP30 gate
// (`createIsolationHost(...).runIsolated(...)`) with kinocut as the sole decoder
// (I-13). The decoder's runtime (its Python venv, the base interpreter and the
// system FFmpeg) is a HOST-configured `runtimeRoots` grant — never caller-,
// job- or model-supplied. A host-owned Python runtime adapter runs inside the
// sandbox so the decoder's own filesystem assumptions are bounded to the staged
// directories the sandbox actually grants (see
// `packages/isolation/native/fp30_python_decoder_launcher.py`).
//
// The flow mirrors the unisolated runner from the caller's point of view: given
// a materialized source path and an output path, it produces the derivative at
// the output path. Internally it (1) derives the source CAS ref from the bytes
// it was handed, (2) runs the gated job, and (3) materializes the gate's CAS
// output to the requested output path. `deriveAsset` then re-hashes and records
// it exactly as before — no caller change.
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";

import {
  createIsolationHost,
  createIsolationRegistry,
  type IsolationHost,
  type IsolationLimits,
  type LauncherDefinition,
} from "@motion/isolation";
import {
  computeContentHash,
  materializeAsset,
  type ProjectStoreConnection,
} from "@motion/project-store";

import type {
  DerivationInvocation,
  DerivationRecipe,
  DerivationRunResult,
  DerivationRunner,
} from "./contract.js";
import { DerivationError } from "./errors.js";
import { DERIVATION_RECIPES } from "./recipes.js";

/** The host-owned Python runtime adapter shipped with the isolation package. */
export const KINOCUT_PYTHON_ENTRY = "kinocut.__main__:main";
export const KINOCUT_PUBLICATION_MODULE = "kinocut.publication_windows";

/** Default per-run sandbox limits (I-4); overridable by the host. */
const DEFAULT_LIMITS: Omit<IsolationLimits, "maxWallClockMs"> = {
  maxMemoryBytes: 2048 * 1024 * 1024,
  maxProcessCount: 16,
  maxOutputBytes: 1024 * 1024 * 1024,
  maxOutputFiles: 8,
};

/** Configuration for {@link createIsolatedKinocutRunner}. */
export interface IsolatedKinocutRunnerConfig {
  readonly connection: ProjectStoreConnection;
  readonly casRoot: string;
  readonly projectId: string;
  /** Host-configured FP30 helper executable (like KINOCUT_BIN). */
  readonly sandboxHelperPath: string;
  readonly appContainerName: string;
  readonly stagingRoot: string;
  /** Host-configured decoder runtime roots (venv, base interpreter, FFmpeg, adapter dir). */
  readonly runtimeRoots?: readonly string[];
  /** The venv's `python.exe` (host-configured; never caller-supplied). */
  readonly kinocutPython: string;
  /** The host-owned adapter script path (ships in `@motion/isolation/native`). */
  readonly runtimeAdapterPath: string;
  /** The pinned decoder version, recorded in the provenance (host-known). */
  readonly kinocutVersion?: string | null;
  /** Host-configured limits; `maxWallClockMs` is per-invocation unless overridden. */
  readonly limits?: Partial<IsolationLimits>;
}

function decoderArgv(recipe: DerivationRecipe, inputDir: string, outputDir: string): readonly string[] {
  const input = `${inputDir}\\0-input`;
  const output = `${outputDir}\\out.${recipe.extension}`;
  if (recipe.operation === "extract-audio") {
    return ["--format", "json", "extract-audio", input, "-f", recipe.format, "-o", output];
  }
  return [
    "--format",
    "json",
    "convert",
    input,
    "-f",
    recipe.format,
    ...(recipe.quality !== undefined ? ["-q", recipe.quality] : []),
    "-o",
    output,
  ];
}

/** Build the closed launcher registry: one launcher per frozen recipe. */
export function createIsolatedKinocutLaunchers(config: {
  readonly kinocutPython: string;
  readonly runtimeAdapterPath: string;
}): readonly LauncherDefinition[] {
  const adapterPrefix = [
    config.runtimeAdapterPath,
    "--entry",
    KINOCUT_PYTHON_ENTRY,
    "--publication-module",
    KINOCUT_PUBLICATION_MODULE,
  ];
  return Object.values(DERIVATION_RECIPES).map((recipe) => ({
    kind: recipe.id,
    command: config.kinocutPython,
    argTemplate: [...adapterPrefix, ...decoderArgv(recipe, "{inputDir}", "{outputDir}")],
    outputKinds: [recipe.outputKind],
  }));
}

/** Map an invocation to its frozen recipe id (there is no open-ended format). */
function recipeForInvocation(invocation: DerivationInvocation): DerivationRecipe {
  const match = Object.values(DERIVATION_RECIPES).find(
    (recipe) =>
      recipe.operation === invocation.operation &&
      recipe.format === invocation.format &&
      (recipe.quality ?? undefined) === (invocation.quality ?? undefined),
  );
  if (match === undefined) {
    throw new DerivationError(
      "DERIVE_UNKNOWN_RECIPE",
      `no frozen recipe matches operation=${JSON.stringify(invocation.operation)} ` +
        `format=${JSON.stringify(invocation.format)}; refusing an unvetted conversion.`,
    );
  }
  return match;
}

/**
 * Create the FP30-isolated derivation runner: the production `DerivationRunner`.
 *
 * The returned runner never accepts a caller path or command; the decoder, its
 * runtime roots and its argv are all host-configured, and the only caller input
 * is the typed invocation the seam already carries.
 *
 * FP29-FIX-01 (ACR-FACTORY-FP29-FIX-01-001 section 6 item 4): the runner exposes the
 * host's idempotent `dispose()`, which releases the temporary runtime-root grants
 * the host cached across jobs. A failed dispose throws a typed `ISOLATION_REQUIRED`
 * and may be retried; it is never a silent success.
 */
export function createIsolatedKinocutRunner(
  config: IsolatedKinocutRunnerConfig,
): DerivationRunner & { dispose(): void } {
  const launchers = createIsolatedKinocutLaunchers({
    kinocutPython: config.kinocutPython,
    runtimeAdapterPath: config.runtimeAdapterPath,
  });
  const registry = createIsolationRegistry(launchers);
  const host: IsolationHost = createIsolationHost({
    registry,
    projectId: config.projectId,
    connection: config.connection,
    casRoot: config.casRoot,
    sandboxHelperPath: config.sandboxHelperPath,
    appContainerName: config.appContainerName,
    stagingRoot: config.stagingRoot,
    ...(config.runtimeRoots !== undefined ? { runtimeRoots: config.runtimeRoots } : {}),
  });

  return {
    dispose(): void {
      host.dispose();
    },

    describe(): { readonly kind: string; readonly command: string } {
      return { kind: "fp30-isolated-kinocut", command: config.kinocutPython };
    },

    async run(invocation: DerivationInvocation): Promise<DerivationRunResult> {
      const recipe = recipeForInvocation(invocation);
      const inputRef = computeContentHash(readFileSync(invocation.inputPath));
      const limits: IsolationLimits = {
        ...DEFAULT_LIMITS,
        maxWallClockMs: invocation.timeoutMs,
        ...config.limits,
      };
      const started = Date.now();
      const result = host.runIsolated({ kind: recipe.id, params: {} }, [inputRef], limits);
      const outputRef = result.outputs[0];
      if (outputRef === undefined) {
        throw new DerivationError(
          "DERIVE_OUTPUT_MISSING",
          `the gated recipe ${recipe.id} reported success but produced no derivative in CAS.`,
        );
      }
      // Bring the gate's CAS output back to the requested output path so the
      // caller's existing read/hash/ingest flow is unchanged.
      materializeAsset(config.connection, config.casRoot, {
        projectId: config.projectId,
        assetRef: outputRef,
        workspace: dirname(invocation.outputPath),
        fileName: basename(invocation.outputPath),
      });
      return {
        command: config.kinocutPython,
        argv: decoderArgv(recipe, "<inputDir>", "<outputDir>"),
        exitCode: 0,
        timedOut: false,
        stdout: "",
        stderr: "",
        stdoutBytes: 0,
        stderrBytes: 0,
        wallClockMs: Date.now() - started,
        kinocutVersion: config.kinocutVersion ?? null,
      };
    },
  };
}
