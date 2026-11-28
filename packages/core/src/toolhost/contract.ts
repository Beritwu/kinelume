// FP35-toolhost-component-registry — the typed ToolHost executable-capability
// contract and the reduced component/producer registry (ACR-FACTORY-FP35-001
// §6 items 1-4; node document §6, §9).
//
// ACR-FACTORY-FP35-001 is APPROVED 2026-10-16 and its approval scope is binding:
//   * the effect-class vocabulary is the CLOSED set
//     `frame-pure | cas-output | gateway-call`;
//   * ToolHost entries are INTERNAL only and are not model-exposed in v1
//     (exposure would need the FP01 tool-surface procedure and a new approval);
//   * an out-of-process entry executes only through the FP30 isolation entrypoint
//     (see ./provenance.ts `assertToolHostEntryExecutable`), never unisolated;
//   * the frozen FP09 selection literals (`react-component`, `canvas-component`)
//     are reconciled onto the registered component ids by a mapping
//     (`./selection.ts`), never renamed.
//
// The registry has exactly TWO entry kinds — `component` (runs inside the single
// Remotion host; wraps the FP09 frame-component contract) and `producer` (runs
// out of process; output to CAS). There is NO renderer entry kind and no fallback
// renderer (ACR §6 item 2; MF-13 folded). Registration is app-side and static; the
// model cannot register, edit or pass code/paths/shell to any entry (I-1, I-2).
//
// This module is framework-free and renderer-free: it imports no concrete
// renderer package (ARCHITECTURE.md §9).

/**
 * The closed registry entry kinds (ACR §6 item 2).
 *
 * `component` runs inside the Remotion host; `producer` runs out of process and
 * writes its output to CAS. A `renderer` kind does NOT exist and must never be
 * added here (single-host fold, MF-13).
 */
export const TOOL_HOST_ENTRY_KINDS = ["component", "producer"] as const;

/** One member of {@link TOOL_HOST_ENTRY_KINDS}. */
export type ToolHostEntryKind = (typeof TOOL_HOST_ENTRY_KINDS)[number];

/**
 * The CLOSED effect-class vocabulary (ACR approval scope, node §6 item 1).
 *
 *   * `frame-pure`   — evaluating the entry yields frame-pure output (a component
 *                      inside the host).
 *   * `cas-output`   — the entry writes content-addressed bytes to CAS (an
 *                      out-of-process producer).
 *   * `gateway-call` — the entry reaches an external model only through the FP47
 *                      gateway (an `external-api` producer).
 */
export const TOOL_HOST_EFFECT_CLASSES = ["frame-pure", "cas-output", "gateway-call"] as const;

/** One member of {@link TOOL_HOST_EFFECT_CLASSES}. */
export type ToolHostEffectClass = (typeof TOOL_HOST_EFFECT_CLASSES)[number];

/** The closed set of typed input-field kinds a ToolHost entry may declare. */
export const TOOL_HOST_INPUT_FIELD_TYPES = [
  "string",
  "number",
  "boolean",
  "enum",
  "cas-ref",
] as const;

/** One member of {@link TOOL_HOST_INPUT_FIELD_TYPES}. */
export type ToolHostInputFieldType = (typeof TOOL_HOST_INPUT_FIELD_TYPES)[number];

/** One declared input field of a ToolHost entry's typed input schema. */
export interface ToolHostInputField {
  /** Flat field name. */
  readonly name: string;
  readonly type: ToolHostInputFieldType;
  /** Required fields must be present; omitted means optional. */
  readonly required?: boolean;
  /** Allowed members for a `type: "enum"` field (must be non-empty then). */
  readonly enumValues?: readonly string[];
}

/**
 * A DECLARED typed input schema.
 *
 * An entry that does not declare a schema is refused
 * (`TOOLHOST_UNDECLARED_SCHEMA`): declaring `{ fields: [] }` explicitly says "no
 * inputs", which is different from omitting the schema (node §10).
 */
export interface ToolHostInputSchema {
  readonly fields: readonly ToolHostInputField[];
}

/** Resource caps of one entry, inside the I-4 quota envelope. */
export interface ToolHostCaps {
  /** Byte ceiling for the entry's output or working set. */
  readonly maxBytes: number;
  /** Wall-clock ceiling in milliseconds. */
  readonly maxWallClockMs: number;
  /** Capability tokens this entry covers (used by registry-backed selection). */
  readonly capabilities: readonly string[];
}

/**
 * An app-side ToolHost entry: a typed executable capability.
 *
 * `id`/`version` are flat tokens. `kind` selects the reduced entry kind.
 * `outOfProcess` is `false` for a `component` and `true` for a `producer` (the
 * producer by definition runs out of process; the flag is explicit per node §6
 * item 1 and enforced by `defineToolHostEntry`). `deterministic` is the
 * determinism declaration that feeds the AI-11 key through the existing slots.
 */
export interface ToolHostEntryDefinition {
  readonly id: string;
  readonly kind: ToolHostEntryKind;
  readonly version: string;
  readonly inputSchema: ToolHostInputSchema;
  readonly caps: ToolHostCaps;
  readonly effectClass: ToolHostEffectClass;
  readonly outOfProcess: boolean;
  readonly deterministic: boolean;
  /**
   * Host binding. For a `component`, the registered frame-component id it
   * materializes (e.g. `canvas`, `svg`); for a `producer`, an opaque host binding
   * token. Never code, a path or a shell command (I-1, I-2).
   */
  readonly hostBinding?: string;
}

/**
 * A minted, frozen ToolHost entry (an app-side static record). Constructed only by
 * `defineToolHostEntry` (see ./registry.ts); it is structurally the definition plus
 * a module-private brand, so a plain object — including one decoded from a model or
 * tool request — is never a `ToolHostEntry` (I-1, I-2).
 */
export type ToolHostEntry = ToolHostEntryDefinition;

/**
 * The stable diagnostic codes the deterministic selection emits (node §6 item 3,
 * §10). These are typed selection facts, not tool-returnable gateway codes.
 */
export const TOOL_HOST_SELECTION_DIAGNOSTIC_CODES = [
  "TOOLHOST_SELECTION_NO_MATCH",
  "TOOLHOST_SELECTION_TIE",
  "TOOLHOST_SELECTION_INVALID_SIGNAL",
] as const;

/** One member of {@link TOOL_HOST_SELECTION_DIAGNOSTIC_CODES}. */
export type ToolHostSelectionDiagnosticCode =
  (typeof TOOL_HOST_SELECTION_DIAGNOSTIC_CODES)[number];

/** A ToolHost-selection diagnostic (a selection fact, not a render signal). */
export interface ToolHostSelectionDiagnostic {
  readonly severity: "error" | "warning" | "info";
  readonly code: string;
  readonly message: string;
}

/**
 * The structured requirement signal of the deterministic selection (node §6 item
 * 3). It is a structured value, never a natural-language brief, so the rule table
 * stays a pure deterministic function of the signal.
 */
export interface ToolHostSelectionSignals {
  readonly assetForm?: "vector" | "procedural-2d" | "component" | "3d";
  readonly requiresReactComponent?: boolean;
  /** Named out-of-process producer id. */
  readonly producer?: string;
  /** Named capability pack id (packs are not registry entries; FP36). */
  readonly capabilityPack?: string;
  /** A capability a provider must cover (registry coverage-based rule). */
  readonly requiresCapability?: string;
  readonly isPreview?: boolean;
}

/**
 * The canonical, content-addressed record of one selection: the selected entry
 * identity plus the rule version that produced it (node §6 item 3). It carries no
 * wall-clock field, so the same selection always hashes to the same CAS ref. The
 * selection echoes only the signal fields that were actually present, so the
 * canonical JSON is stable across repeated runs and process restart.
 */
export interface ToolHostSelectionRecord {
  readonly ruleVersion: string;
  readonly entryId: string;
  readonly entryKind: ToolHostEntryKind;
  readonly entryVersion: string;
  readonly effectClass: ToolHostEffectClass;
  readonly outOfProcess: boolean;
  readonly signals: ToolHostSelectionSignals;
}

/**
 * The deterministic selection result. On a match, `entryId`/`entryVersion` and the
 * `ruleVersion` describe the single covered entry; `provenanceRef` is the
 * `sha256:<hex>` CAS address of the selection record when it was persisted (null
 * on a pure selection). On a no-match or a tie, `matched` is `false`, the entry
 * fields are `null` and `diagnostics` carries the typed reason — there is no
 * fallback entry and no silent default.
 */
export interface ToolHostSelectionResult {
  readonly matched: boolean;
  readonly entryId: string | null;
  readonly entryKind: ToolHostEntryKind | null;
  readonly entryVersion: string | null;
  readonly effectClass: ToolHostEffectClass | null;
  readonly outOfProcess: boolean | null;
  readonly ruleVersion: string;
  /** `sha256:<hex>` of the persisted selection record, or `null` when not persisted. */
  readonly provenanceRef: string | null;
  readonly diagnostics: readonly ToolHostSelectionDiagnostic[];
}

/** A flat identity token: no separators/traversal, lowercase-ish, bounded length. */
export const TOOL_HOST_FLAT_TOKEN = /^[a-z0-9][a-z0-9._:@-]{0,199}$/i;

/** Stable error codes of the ToolHost registry (registration-time failures). */
export const TOOL_HOST_ERROR_CODES = [
  "TOOLHOST_INVALID_ENTRY",
  "TOOLHOST_ENTRY_KIND_FORBIDDEN",
  "TOOLHOST_UNDECLARED_SCHEMA",
  "TOOLHOST_DUPLICATE_ENTRY",
  "TOOLHOST_UNTRUSTED_REGISTRATION",
] as const;

/** One member of {@link TOOL_HOST_ERROR_CODES}. */
export type ToolHostErrorCode = (typeof TOOL_HOST_ERROR_CODES)[number];

/**
 * Raised when a registration is refused. The registry is closed and app-side:
 * every refusal is fail-closed, nothing is registered and no code/path/shell ever
 * crosses the boundary (I-1, I-2).
 */
export class ToolHostError extends Error {
  public readonly code: ToolHostErrorCode;

  public constructor(code: ToolHostErrorCode, message: string) {
    super(message);
    this.name = "ToolHostError";
    this.code = code;
  }
}
