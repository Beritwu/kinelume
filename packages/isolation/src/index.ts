// @motion/isolation — FP30-untrusted-ingest-isolation (ACR-FACTORY-FP30-001).
//
// The hard gate before any externally sourced content executes: a closed typed
// launcher registry, `runIsolated` (Job Object + AppContainer sandbox, CAS-only
// output through the FP28 `ingestAsset` writer) and `assertIsolated` (the branded
// call context dependents must present). This package is library/host code — it
// adds no model-visible tool and never returns a path, code or shell handle
// (I-1/I-2, I-13, I-14).
export { IsolationError } from "./errors.js";
export type { IsolationErrorCode } from "./errors.js";

export {
  ARG_SLOT_INPUT_DIR,
  ARG_SLOT_OUTPUT_DIR,
  createIsolationRegistry,
  renderArgv,
} from "./registry.js";
export type { IsolationRegistry, LauncherDefinition } from "./registry.js";

export { assertIsolated, isCallContext } from "./call-context.js";
export type { CallContext } from "./call-context.js";

export { CLEAN_LAUNCHER_KIND, createCleanLauncher } from "./clean-launcher.js";

export {
  DEFAULT_MAX_RUNTIME_ROOTS,
  DEFAULT_MAX_RUNTIME_ROOTS_BYTES,
  assertRuntimeRootsClear,
  validateRuntimeRoots,
} from "./runtime-roots.js";
export type { ValidateRuntimeRootsOptions } from "./runtime-roots.js";

export { pythonDecoderLauncherPath, sandboxHelperSourcePath } from "./native-paths.js";

export { assertSandboxOutcome } from "./outcome.js";
export type { SandboxOutcomeInput } from "./outcome.js";

export { createIsolationHost } from "./run-isolated.js";
export type {
  IsolatedResult,
  IsolationHost,
  IsolationHostConfig,
  IsolationJob,
  IsolationLimits,
} from "./run-isolated.js";

export {
  DEFAULT_MAX_MANIFEST_BYTES,
  DEFAULT_MAX_PARAMS_BYTES,
  MANIFEST_END_KEY,
  assertJobParams,
  assertPlainData,
  parseSandboxManifest,
} from "./schema.js";
export type { SandboxManifest } from "./schema.js";

export {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_MAX_OUTPUT_FILES,
  createSandboxDirs,
  ingestSandboxOutputs,
  revalidateInput,
  removeSandboxDirs,
  runSandbox,
  stageInputs,
} from "./sandbox.js";
export type { RunSandboxRequest, SandboxDirs, SandboxRunResult } from "./sandbox.js";
