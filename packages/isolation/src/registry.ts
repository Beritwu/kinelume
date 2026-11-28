// FP30-untrusted-ingest-isolation — the closed, typed launcher registry
// (ACR-FACTORY-FP30-001 §6 item 2; node document §6 item 1).
//
// A `job` is `{ kind, params }`. `kind` belongs to a CLOSED registry of
// host-defined launchers; a launcher fixes its executable (resolved by host
// configuration, never from a request), its argument template (typed slots
// `{inputDir}` and `{outputDir}`) and its params validator. No job, command
// line, script text, environment variable or filesystem path is accepted from a
// model or tool caller (I-1/I-2). Dependents register their own launchers; this
// package ships the registry mechanism and one clean test launcher.
import type { AssetKind } from "@motion/project-store";

import { IsolationError } from "./errors.js";

/** A host-defined launcher that fixes an executable, its arg template and params. */
export interface LauncherDefinition {
  /** Registry key a `job.kind` must match exactly. */
  readonly kind: string;
  /** Host-configured executable (absolute path or a name the host resolves); never caller-supplied. */
  readonly command: string;
  /**
   * Argument template. The only recognized slots are `{inputDir}` (the staged,
   * read-only input directory) and `{outputDir}` (the write-only output directory).
   * Everything else is a literal host-fixed token.
   */
  readonly argTemplate: readonly string[];
  /** The asset kinds an output of this launcher may be declared as (ingest declared kind). */
  readonly outputKinds: readonly AssetKind[];
  /** Closed-shape params validator (I-12). Omitted means params must be `{}`. */
  readonly validateParams?: (params: unknown) => void;
}

/** A closed, immutable registry of host-defined launchers. */
export interface IsolationRegistry {
  /** The registered kinds, in insertion order. */
  readonly kinds: readonly string[];
  /** Look up a launcher by exact kind, or `undefined`. */
  get(kind: string): LauncherDefinition | undefined;
}

/** Reject an empty kind, a non-command, or a template/params shape that is not host-fixed. */
function assertLauncher(def: LauncherDefinition): void {
  if (typeof def.kind !== "string" || def.kind.trim().length === 0) {
    throw new IsolationError("ISOLATION_INVALID_JOB", "a launcher kind must be a non-empty string.");
  }
  if (typeof def.command !== "string" || def.command.trim().length === 0) {
    throw new IsolationError("ISOLATION_INVALID_JOB", `launcher ${def.kind} has no command.`);
  }
  if (!Array.isArray(def.argTemplate)) {
    throw new IsolationError("ISOLATION_INVALID_JOB", `launcher ${def.kind} has no argTemplate.`);
  }
  for (const arg of def.argTemplate) {
    if (typeof arg !== "string") {
      throw new IsolationError("ISOLATION_INVALID_JOB", `launcher ${def.kind} has a non-string arg.`);
    }
  }
  if (!Array.isArray(def.outputKinds) || def.outputKinds.length === 0) {
    throw new IsolationError(
      "ISOLATION_INVALID_JOB",
      `launcher ${def.kind} must declare at least one output kind.`,
    );
  }
}

/**
 * Build a closed launcher registry from host-defined definitions. Duplicate or
 * empty kinds are rejected (the registry is closed, not open to accumulation).
 */
export function createIsolationRegistry(
  definitions: readonly LauncherDefinition[],
): IsolationRegistry {
  const byKind = new Map<string, LauncherDefinition>();
  for (const def of definitions) {
    assertLauncher(def);
    if (byKind.has(def.kind)) {
      throw new IsolationError(
        "ISOLATION_INVALID_JOB",
        `duplicate launcher kind ${JSON.stringify(def.kind)}.`,
      );
    }
    byKind.set(def.kind, Object.freeze({ ...def, argTemplate: Object.freeze([...def.argTemplate]) }));
  }
  return {
    kinds: Object.freeze([...byKind.keys()]),
    get(kind: string): LauncherDefinition | undefined {
      return byKind.get(kind);
    },
  };
}

/** Recognized argument-template slots: only these are substituted. */
export const ARG_SLOT_INPUT_DIR = "{inputDir}";
export const ARG_SLOT_OUTPUT_DIR = "{outputDir}";

/** Substitute the two recognized slots in a launcher's argument template. */
export function renderArgv(
  argTemplate: readonly string[],
  inputDir: string,
  outputDir: string,
): readonly string[] {
  return argTemplate.map((arg) =>
    arg
      .replaceAll(ARG_SLOT_INPUT_DIR, inputDir)
      .replaceAll(ARG_SLOT_OUTPUT_DIR, outputDir),
  );
}
