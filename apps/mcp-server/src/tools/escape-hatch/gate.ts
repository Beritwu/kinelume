// N08-05-escape-hatch-visibility-enforcement — the app-only invocation gate.
//
// The gate is the code-level expression of `I-1`'s three restrictions and of
// AC5: an escape hatch call is allowed only when (a) its descriptor is app-only,
// (b) it names an N08-02 translator (so the call is a typed translation, never a
// free-payload direct-execution branch), (c) the explicit opt-in switch is on,
// (d) the tool is in the explicit allow-list, and (e) when the entry requires an
// independent process (`I-1` third leg; N09-01) the opt-in also confirms a
// proved process boundary. Everything else is denied.
//
// Cross-module coupling note: the gate does not import the N08-02 translators
// (that would couple the tools surface to the gateway); the caller passes the
// translatable tool names it obtained from N08-02's `TRANSLATOR_TOOL_NAMES`.

import {
  APP_ONLY_DENIED_NOT_ALLOWED,
  APP_ONLY_DENIED_NOT_APP_ONLY,
  APP_ONLY_DENIED_NO_INDEPENDENT_PROCESS,
  APP_ONLY_DENIED_NO_TRANSLATOR,
  APP_ONLY_DENIED_OPT_IN_REQUIRED,
  APP_ONLY_ESCAPE_HATCH_ENTRIES,
  type AppOnlyOptInConfig,
  type AppOnlyToolEntry,
} from "./contract.js";
import { isAppOnlyDescriptor } from "../visibility.js";

/** The gateway's decision for one app-only invocation attempt. */
export interface AppOnlyGateDecision {
  readonly allowed: boolean;
  /** Null iff allowed; otherwise one of the `APP_ONLY_DENIED_*` codes. */
  readonly code: string | null;
  readonly message: string;
}

function deny(code: string, message: string): AppOnlyGateDecision {
  return { allowed: false, code, message };
}

/**
 * Decide whether one app-only escape-hatch invocation is permitted.
 *
 * `translatableToolNames` is the closed set of tool names the N08-02
 * translation layer can translate. If the entry's `translatorName` is absent
 * from it, the call is denied — there is no direct path around the translator
 * (AC5).
 */
export function evaluateAppOnlyInvocation(
  entry: AppOnlyToolEntry,
  config: AppOnlyOptInConfig,
  translatableToolNames: readonly string[],
): AppOnlyGateDecision {
  if (!isAppOnlyDescriptor(entry.descriptor)) {
    return deny(
      APP_ONLY_DENIED_NOT_APP_ONLY,
      `app-only escape hatch ${entry.descriptor.name} is not visibility ["app"]`,
    );
  }
  if (!translatableToolNames.includes(entry.translatorName)) {
    return deny(
      APP_ONLY_DENIED_NO_TRANSLATOR,
      `app-only escape hatch ${entry.descriptor.name} names translator ${JSON.stringify(
        entry.translatorName,
      )}, which is not in the N08-02 translation surface; there is no bypass`,
    );
  }
  if (!config.appOnlyEscapeHatchEnabled) {
    return deny(
      APP_ONLY_DENIED_OPT_IN_REQUIRED,
      `app-only escape hatch ${entry.descriptor.name} is disabled: explicit opt-in is off (default)`,
    );
  }
  if (!config.allowedToolNames.includes(entry.descriptor.name)) {
    return deny(
      APP_ONLY_DENIED_NOT_ALLOWED,
      `app-only escape hatch ${entry.descriptor.name} is not in the explicit opt-in allow-list`,
    );
  }
  if (entry.requiresIndependentProcess && !config.independentProcessBoundaryConfirmed) {
    return deny(
      APP_ONLY_DENIED_NO_INDEPENDENT_PROCESS,
      `app-only escape hatch ${entry.descriptor.name} requires an independent process, ` +
        `but the opt-in did not confirm a proved process boundary (I-1 third leg)`,
    );
  }
  return { allowed: true, code: null, message: "allowed by explicit opt-in" };
}

/** Throw unless {@link evaluateAppOnlyInvocation} allows the call. */
export function assertAppOnlyInvocationAllowed(
  entry: AppOnlyToolEntry,
  config: AppOnlyOptInConfig,
  translatableToolNames: readonly string[],
): AppOnlyGateDecision {
  const decision = evaluateAppOnlyInvocation(entry, config, translatableToolNames);
  if (!decision.allowed) {
    throw new Error(decision.message);
  }
  return decision;
}

/**
 * Registration guard: an app-only entry may only be registered when its
 * translator exists in the N08-02 translation surface. This prevents registering
 * an escape hatch that could only be reached by a direct (bypassing) call.
 */
export function assertEntryRoutesThroughTranslator(
  entry: AppOnlyToolEntry,
  translatableToolNames: readonly string[],
): void {
  if (!isAppOnlyDescriptor(entry.descriptor)) {
    throw new Error(`escape-hatch entry ${entry.descriptor.name} must declare visibility ["app"]`);
  }
  if (!translatableToolNames.includes(entry.translatorName)) {
    throw new Error(
      `escape-hatch entry ${entry.descriptor.name} names unknown translator ` +
        `${JSON.stringify(entry.translatorName)}; refusing to register a routing bypass`,
    );
  }
}

/**
 * The node §6.3 empty-set assertion: in V1 no app-only escape hatch is retained.
 * It is deliberately parameterised so a future node that retains one must
 * explicitly pass a non-empty list and thereby acknowledge the invariant.
 */
export function assertNoAppOnlyEscapeHatches(
  entries: readonly AppOnlyToolEntry[] = APP_ONLY_ESCAPE_HATCH_ENTRIES,
): void {
  if (entries.length > 0) {
    throw new Error(
      `V1 retains no app-only escape hatch, but ${entries.length} were registered: ` +
        `[${entries.map((entry) => entry.descriptor.name).join(", ")}]`,
    );
  }
}
