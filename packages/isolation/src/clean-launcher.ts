// FP30-untrusted-ingest-isolation — the ONE clean test launcher the package
// ships (ACR §6 item 2). Its executable (`ProbeProgram.exe`, built from
// native/ProbeProgram.cs) reads the input and writes an identity copy to the
// output directory (`result.png`), a deterministic, media-detectable (image/png)
// output whose CAS hash equals the input's content address. Manim and the other
// producer semantics stay in FP33/FP32/FP35; this launcher exists only to prove
// the gate end-to-end.
import { IsolationError } from "./errors.js";
import { ARG_SLOT_INPUT_DIR, ARG_SLOT_OUTPUT_DIR, type LauncherDefinition } from "./registry.js";

/** Registry key of the clean test launcher. */
export const CLEAN_LAUNCHER_KIND = "fp30.clean";

/**
 * Build the clean test launcher definition. `probeProgramPath` is a host-configured
 * path to the compiled `ProbeProgram.exe` (never caller-supplied).
 */
export function createCleanLauncher(probeProgramPath: string): LauncherDefinition {
  if (typeof probeProgramPath !== "string" || probeProgramPath.trim().length === 0) {
    throw new IsolationError("ISOLATION_INVALID_JOB", "clean launcher needs a non-empty executable path.");
  }
  return {
    kind: CLEAN_LAUNCHER_KIND,
    command: probeProgramPath,
    argTemplate: ["clean", ARG_SLOT_OUTPUT_DIR, ARG_SLOT_INPUT_DIR],
    outputKinds: ["image"],
    validateParams(params: unknown): void {
      if (Object.keys(params as object).length > 0) {
        throw new IsolationError("ISOLATION_INVALID_JOB", "the clean launcher accepts no params.");
      }
    },
  };
}
