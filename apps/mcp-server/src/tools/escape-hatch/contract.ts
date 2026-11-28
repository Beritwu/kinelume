// N08-05-escape-hatch-visibility-enforcement — app-only escape-hatch entries.
//
// This submodule is the *gateway-side* landing point for the N03-06 Engine
// Escape Hatch Contract. It consumes that contract read-only (it does not import
// `packages/capability-runtime`, per node §7) and enforces the three I-1
// restrictions on any escape hatch that is ever retained:
//   1. app-only visibility (`["app"]`, never model-visible);
//   2. explicit opt-in, default off;
//   3. a typed, translation-layer-routed invocation (never a free-payload
//      direct-execution branch); process isolation itself is N09.
//
// V1 currently retains **zero** app-only escape hatches: `15` §5.1 realizes the
// L1 engine escape hatch as the model-visible, typed `render` tool with a
// `renderer` enum (already part of the frozen 9), and N03-06 §14 leaves its
// `BUILTIN_ESCAPE_HATCHES` declaration unregistered (execution belongs to the
// N04/N05 renderer adapters). `APP_ONLY_ESCAPE_HATCH_ENTRIES` is therefore the
// explicit empty set, and `assertNoAppOnlyEscapeHatches()` is the node §6.3
// empty-set assertion.

import { APP_ONLY_VISIBILITY } from "../visibility.js";
import type { ToolDescriptor, ToolVisibility } from "../contract.js";

export { APP_ONLY_VISIBILITY };

/**
 * A registered app-only escape-hatch tool entry.
 *
 * `descriptor._meta.ui.visibility` MUST be exactly `["app"]`; the gate re-checks
 * this at construction/invocation time. `translatorName` is the name of the
 * N08-02 translation-layer entry that must carry the call — an escape hatch is
 * never invoked directly (AC5 / node §8).
 */
export interface AppOnlyToolEntry {
  readonly descriptor: ToolDescriptor;
  readonly translatorName: string;
  /**
   * `I-1`'s third leg: if an escape hatch is retained it must run in an
   * independent process. This node only *annotates* the dependency; the process
   * isolation implementation/audit belongs to N09.
   */
  readonly requiresIndependentProcess: boolean;
}

/**
 * The app-only escape hatches registered by the gateway in V1. Empty by design
 * (see the module header): the L1 escape hatch is the typed, model-visible
 * `render` tool, and no out-of-main-table dangerous tool is retained.
 */
export const APP_ONLY_ESCAPE_HATCH_ENTRIES: readonly AppOnlyToolEntry[] = Object.freeze([]);

/**
 * Dependency annotation for a retained app-only escape hatch: it must be a typed
 * adapter call capped by `I-2` and must cross a process + protocol boundary per
 * `I-12`. This node does not implement process isolation (N09 does).
 */
export const APP_ONLY_PROCESS_DEPENDENCIES = Object.freeze({
  invariants: Object.freeze(["I-2", "I-12"] as const),
  note:
    "A retained app-only escape hatch must be a typed adapter call (I-2) and " +
    "must cross a process + protocol boundary (I-12); process isolation itself is N09.",
});

/** Explicit opt-in configuration for app-only invocation. Default: disabled. */
export interface AppOnlyOptInConfig {
  /** Master switch. `false` (the default) denies every app-only call. */
  readonly appOnlyEscapeHatchEnabled: boolean;
  /** Allow-list of app-only tool names that may be called when enabled. */
  readonly allowedToolNames: readonly string[];
  /**
   * `I-1`'s third leg: confirmation that a retained escape hatch executes in an
   * independent process (not the `packages/core` process). `false` (the
   * default) denies any entry whose `requiresIndependentProcess` is set, so a
   * hatch can never silently run in-process. Required rather than optional so
   * every caller must acknowledge the process boundary explicitly (fail-closed;
   * `I-14`'s spirit).
   */
  readonly independentProcessBoundaryConfirmed: boolean;
}

/**
 * The default opt-in configuration: disabled, empty and no process boundary
 * confirmed. A caller must opt in explicitly, name the tool *and* affirm the
 * independent process boundary; there is no "default on, user opts out"
 * reversal (`I-1`; `I-14`'s spirit).
 */
export const DEFAULT_APP_ONLY_OPT_IN: AppOnlyOptInConfig = Object.freeze({
  appOnlyEscapeHatchEnabled: false,
  allowedToolNames: Object.freeze([]),
  independentProcessBoundaryConfirmed: false,
});

/** Denial: the entry's visibility is not exactly `["app"]`. */
export const APP_ONLY_DENIED_NOT_APP_ONLY = "app-only-not-app-only";
/** Denial: the entry has no N08-02 translator (would require a direct call). */
export const APP_ONLY_DENIED_NO_TRANSLATOR = "app-only-no-translator";
/** Denial: the opt-in switch is off (the default). */
export const APP_ONLY_DENIED_OPT_IN_REQUIRED = "app-only-opt-in-required";
/** Denial: the opt-in is on but the tool is not in the explicit allow-list. */
export const APP_ONLY_DENIED_NOT_ALLOWED = "app-only-not-in-allowlist";
/**
 * Denial: the entry requires an independent process but the opt-in did not
 * confirm a proved process boundary (`I-1`'s third leg; N09-01).
 */
export const APP_ONLY_DENIED_NO_INDEPENDENT_PROCESS = "app-only-independent-process-unconfirmed";

/**
 * Process-boundary evidence for a retained escape hatch (N09-01, `I-1` third
 * leg). The escape hatch's execution PID must differ from the `packages/core`
 * process PID. No production escape hatch exists in V1, so this is the audit
 * utility the gate and the N09-01 tests use to express the third restriction.
 */
export interface EscapeHatchProcessBoundary {
  /** PID of the `packages/core` process that owns the call. */
  readonly corePid: number;
  /** PID of the process that would execute the escape hatch. */
  readonly escapeHatchPid: number;
}

/**
 * `true` iff `boundary` proves a distinct, live process: a positive integer
 * escape-hatch PID that differs from the core PID.
 */
export function isIndependentProcessBoundary(boundary: EscapeHatchProcessBoundary): boolean {
  return (
    Number.isInteger(boundary.escapeHatchPid) &&
    Number.isInteger(boundary.corePid) &&
    boundary.escapeHatchPid > 0 &&
    boundary.escapeHatchPid !== boundary.corePid
  );
}

/** Throw unless {@link isIndependentProcessBoundary} holds for `boundary`. */
export function assertIndependentProcessBoundary(boundary: EscapeHatchProcessBoundary): void {
  if (!isIndependentProcessBoundary(boundary)) {
    throw new Error(
      `escape hatch must run in an independent process: corePid=${boundary.corePid}, ` +
        `escapeHatchPid=${boundary.escapeHatchPid} (I-1 third leg)`,
    );
  }
}

/** The visibility a retained escape hatch must declare. */
export type AppOnlyVisibility = readonly ToolVisibility[];
