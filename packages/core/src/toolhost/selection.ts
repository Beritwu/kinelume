// FP35-toolhost-component-registry — the deterministic, registry-backed
// selection rule table (ACR-FACTORY-FP35-001 §6 item 3; node document §6):
// "signals + capability coverage → component/producer/pack; ties and missing
// coverage fail closed with a typed error; the selection result and the rule
// version are written to CAS/provenance (AI-09)".
//
// The rule table keeps the FP09 `resolveCompositionPlan` priority order and gains
// a REGISTRY COVERAGE CHECK: a rule names a target slot; the reduced registry must
// cover it with exactly one entry. Zero coverage is `TOOLHOST_SELECTION_NO_MATCH`;
// more than one is `TOOLHOST_SELECTION_TIE`; both fail closed. There is no
// fallback entry and no silent default.
//
// The two hard-coded FP09 selection literals (`react-component`,
// `canvas-component`) are NOT renamed: `COMPOSITION_LITERAL_COMPONENT_MAP`
// reconciles them onto registered component ids (ACR approval scope, open
// question 5).
import type { ProjectStoreConnection } from "@motion/project-store";

import { isAnyRegisteredComponentId } from "../frame-component/index.js";
import {
  TOOL_HOST_FLAT_TOKEN,
  type ToolHostEntry,
  type ToolHostEntryKind,
  type ToolHostSelectionDiagnostic,
  type ToolHostSelectionRecord,
  type ToolHostSelectionResult,
  type ToolHostSelectionSignals,
} from "./contract.js";
import {
  recordToolHostSelectionProvenance,
  type ToolHostProvenanceEndpoints,
} from "./provenance.js";
import type { ToolHostRegistry } from "./registry.js";

/**
 * The rule-table version recorded with every selection (node §6 item 3). Bump it
 * when the rule table changes; the version is part of the CAS record so a later
 * audit can tell which rules produced a selection.
 */
export const TOOL_HOST_RULE_VERSION = "toolhost-selection/1";

/**
 * The frozen FP09 selection literals reconciled onto registered component ids
 * (ACR approval scope). The literal ids are kept verbatim; only the coverage
 * target is registry-backed.
 *
 *   * `react-component` ("component/HTML content rendered as a React tree")
 *     reconciles onto the FP10 `svg` component (the data-only React component);
 *   * `canvas-component` ("vector / procedural-2d content") reconciles onto the
 *     FP10 `canvas` component.
 */
export const COMPOSITION_LITERAL_COMPONENT_MAP: Readonly<
  Record<"react-component" | "canvas-component", string>
> = {
  "react-component": "svg",
  "canvas-component": "canvas",
};

/** The rule-table metadata, in ascending priority (audit surface). */
export const TOOL_HOST_SELECTION_RULES = [
  { priority: 1, id: "producer-hint", description: "an explicit producer hint selects that producer" },
  { priority: 2, id: "capability-pack-hint", description: "an explicit pack hint requires pack coverage (FP36)" },
  { priority: 3, id: "capability-coverage", description: "a required capability selects its single covered provider" },
  { priority: 4, id: "component-form", description: "the component form selects the react-component literal's registered component" },
  { priority: 5, id: "canvas-form", description: "the vector / procedural-2d forms select the canvas-component literal's registered component" },
] as const;

/** Persistence binding: enables the CAS/provenance write of the selection. */
export interface ToolHostSelectionPersistence {
  readonly connection: ProjectStoreConnection;
  readonly casRoot: string;
  readonly revisionId: string;
  readonly renderJobId: string;
  readonly toolchainVersion: string;
  readonly recordedAt?: string;
}

/** Options for {@link selectEntry}. */
export interface ToolHostSelectionOptions {
  /** When present, the selection is persisted to CAS and as an environment edge. */
  readonly persist?: ToolHostSelectionPersistence;
}

type Plan =
  | { readonly rule: string; readonly kinds: readonly ToolHostEntryKind[]; readonly via: "id"; readonly value: string }
  | { readonly rule: string; readonly kinds: readonly ToolHostEntryKind[]; readonly via: "capability"; readonly value: string }
  | { readonly rule: string; readonly kinds: readonly ToolHostEntryKind[]; readonly via: "pack"; readonly value: string };

function isFlatToken(value: unknown): value is string {
  return typeof value === "string" && TOOL_HOST_FLAT_TOKEN.test(value);
}

function errorDiagnostic(code: string, message: string): ToolHostSelectionDiagnostic {
  return { severity: "error", code, message };
}

/** Echo only the signal fields actually present, so the record is stable. */
function echoSignals(signals: ToolHostSelectionSignals): ToolHostSelectionSignals {
  return {
    ...(signals.assetForm !== undefined ? { assetForm: signals.assetForm } : {}),
    ...(signals.requiresReactComponent !== undefined
      ? { requiresReactComponent: signals.requiresReactComponent }
      : {}),
    ...(signals.producer !== undefined ? { producer: signals.producer } : {}),
    ...(signals.capabilityPack !== undefined ? { capabilityPack: signals.capabilityPack } : {}),
    ...(signals.requiresCapability !== undefined
      ? { requiresCapability: signals.requiresCapability }
      : {}),
    ...(signals.isPreview !== undefined ? { isPreview: signals.isPreview } : {}),
  };
}

/** Reject a malformed signal before the rule table runs (fail closed). */
function firstInvalidSignal(signals: ToolHostSelectionSignals): string | null {
  if (signals.producer !== undefined && !isFlatToken(signals.producer)) {
    return "producer";
  }
  if (signals.capabilityPack !== undefined && !isFlatToken(signals.capabilityPack)) {
    return "capabilityPack";
  }
  if (signals.requiresCapability !== undefined && !isFlatToken(signals.requiresCapability)) {
    return "requiresCapability";
  }
  return null;
}

/**
 * The pure rule table: signal → target slot, in ascending priority. The first
 * matching rule wins (deterministic, FP09 priority preserved). Returns `null` when
 * no rule maps the signal.
 */
function resolvePlan(signals: ToolHostSelectionSignals): Plan | null {
  if (signals.producer !== undefined) {
    return { rule: "producer-hint", kinds: ["producer"], via: "id", value: signals.producer };
  }
  if (signals.capabilityPack !== undefined) {
    return { rule: "capability-pack-hint", kinds: [], via: "pack", value: signals.capabilityPack };
  }
  if (signals.requiresCapability !== undefined) {
    return {
      rule: "capability-coverage",
      kinds: ["component", "producer"],
      via: "capability",
      value: signals.requiresCapability,
    };
  }
  if (signals.requiresReactComponent === true || signals.assetForm === "component") {
    return {
      rule: "component-form",
      kinds: ["component"],
      via: "id",
      value: COMPOSITION_LITERAL_COMPONENT_MAP["react-component"],
    };
  }
  if (signals.assetForm === "vector" || signals.assetForm === "procedural-2d") {
    return {
      rule: "canvas-form",
      kinds: ["component"],
      via: "id",
      value: COMPOSITION_LITERAL_COMPONENT_MAP["canvas-component"],
    };
  }
  return null;
}

/** The registry entries covering a plan's target slot (0, 1 or many). */
function coveredEntries(registry: ToolHostRegistry, plan: Plan): ToolHostEntry[] {
  if (plan.via === "pack") {
    // Packs are not an entry kind in v1 (ACR §6 item 2; FP36 owns the manifest),
    // so nothing in this registry can cover a pack: it always fails closed.
    return [];
  }
  const entries = registry.list();
  if (plan.via === "id") {
    return entries.filter((entry) => plan.kinds.includes(entry.kind) && entry.id === plan.value);
  }
  return entries.filter(
    (entry) => plan.kinds.includes(entry.kind) && entry.caps.capabilities.includes(plan.value),
  );
}

function selectionRecord(
  entry: ToolHostEntry,
  signals: ToolHostSelectionSignals,
): ToolHostSelectionRecord {
  return {
    ruleVersion: TOOL_HOST_RULE_VERSION,
    entryId: entry.id,
    entryKind: entry.kind,
    entryVersion: entry.version,
    effectClass: entry.effectClass,
    outOfProcess: entry.outOfProcess,
    signals: echoSignals(signals),
  };
}

function noMatch(code: string, message: string): ToolHostSelectionResult {
  return {
    matched: false,
    entryId: null,
    entryKind: null,
    entryVersion: null,
    effectClass: null,
    outOfProcess: null,
    ruleVersion: TOOL_HOST_RULE_VERSION,
    provenanceRef: null,
    diagnostics: [errorDiagnostic(code, message)],
  };
}

/**
 * Deterministically select one registered entry from a signal (node §9). Pure and
 * deterministic: the same registry contents and the same signal always yield the
 * same result and the same rule version, across repeated runs and process restart.
 * When `options.persist` is supplied, the selection record is written to CAS and
 * recorded as an environment edge, and `provenanceRef` carries its CAS address.
 */
export function selectEntry(
  registry: ToolHostRegistry,
  signals: ToolHostSelectionSignals,
  options: ToolHostSelectionOptions = {},
): ToolHostSelectionResult {
  const invalid = firstInvalidSignal(signals);
  if (invalid !== null) {
    return noMatch(
      "TOOLHOST_SELECTION_INVALID_SIGNAL",
      `the "${invalid}" signal must be a flat token (no separators or traversal).`,
    );
  }

  const plan = resolvePlan(signals);
  if (plan === null) {
    return noMatch(
      "TOOLHOST_SELECTION_NO_MATCH",
      `no rule maps signal ${JSON.stringify(signals)} to a registered entry; the recognised ` +
        'forms are the component form, the vector/procedural-2d forms, an explicit producer ' +
        'or pack hint and a required capability. There is no fallback entry.',
    );
  }

  const candidates = coveredEntries(registry, plan);
  if (candidates.length === 0) {
    return noMatch(
      "TOOLHOST_SELECTION_NO_MATCH",
      `rule "${plan.rule}" selected ${plan.via}:${JSON.stringify(plan.value)} but the registry ` +
        "covers it with no entry; failing closed (no fallback).",
    );
  }
  if (candidates.length > 1) {
    const ids = candidates.map((entry) => entry.id).sort();
    return noMatch(
      "TOOLHOST_SELECTION_TIE",
      `rule "${plan.rule}" is covered by ${candidates.length} entries (${ids.join(", ")}); a ` +
        "tie fails closed with no fallback.",
    );
  }

  const selected = candidates[0]!;
  const record = selectionRecord(selected, signals);
  let provenanceRef: string | null = null;
  const persist = options.persist;
  if (persist !== undefined) {
    const endpoints: ToolHostProvenanceEndpoints = {
      revisionId: persist.revisionId,
      renderJobId: persist.renderJobId,
      toolchainVersion: persist.toolchainVersion,
      ...(persist.recordedAt !== undefined ? { recordedAt: persist.recordedAt } : {}),
    };
    provenanceRef = recordToolHostSelectionProvenance(
      persist.connection,
      persist.casRoot,
      record,
      endpoints,
    ).provenanceRef;
  }

  return {
    matched: true,
    entryId: selected.id,
    entryKind: selected.kind,
    entryVersion: selected.version,
    effectClass: selected.effectClass,
    outOfProcess: selected.outOfProcess,
    ruleVersion: TOOL_HOST_RULE_VERSION,
    provenanceRef,
    diagnostics: [],
  };
}

/**
 * Guard the reconciliation table: every frozen FP09 literal must map onto a
 * registered frame-component id. Called by the boundary test so a broken mapping
 * fails closed rather than selecting a phantom component.
 */
export function assertCompositionLiteralMapWellFormed(
  map: Readonly<Record<string, string>> = COMPOSITION_LITERAL_COMPONENT_MAP,
): void {
  for (const literal of ["react-component", "canvas-component"] as const) {
    const mapped = map[literal];
    if (typeof mapped !== "string" || !isAnyRegisteredComponentId(mapped)) {
      throw new Error(
        `composition literal ${literal} must map onto a registered component id; got ${JSON.stringify(mapped)}.`,
      );
    }
  }
}
