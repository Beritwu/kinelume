// FP35-toolhost-component-registry — the reduced, closed ToolHost registry
// (ACR-FACTORY-FP35-001 §6 items 1, 2, 4; node document §6, §9).
//
// Registration is APP-SIDE and STATIC: entries are minted only by
// `defineToolHostEntry`, which brands and freezes them. `registerEntry` accepts
// nothing else, so a plain object — e.g. a payload decoded from a model or tool
// request — is refused with `TOOLHOST_UNTRUSTED_REGISTRATION` (I-1, I-2). The model
// cannot register, edit, or pass code/paths/shell to any entry.
//
// The registry is closed: duplicate ids are refused, an entry that does not
// declare an input schema is refused, and there is NO renderer entry kind
// (`defineToolHostEntry` refuses `kind: "renderer"`).
import {
  TOOL_HOST_EFFECT_CLASSES,
  TOOL_HOST_ENTRY_KINDS,
  TOOL_HOST_FLAT_TOKEN,
  TOOL_HOST_INPUT_FIELD_TYPES,
  ToolHostError,
  type ToolHostEntry,
  type ToolHostEntryDefinition,
  type ToolHostEntryKind,
  type ToolHostErrorCode,
  type ToolHostInputField,
  type ToolHostSelectionResult,
  type ToolHostSelectionSignals,
} from "./contract.js";
import {
  TOOL_HOST_RULE_VERSION,
  selectEntry as selectToolHostEntry,
  type ToolHostSelectionOptions,
} from "./selection.js";

/** Module-private brand: only `defineToolHostEntry` can mint a valid entry. */
const TOOL_HOST_ENTRY_BRAND: unique symbol = Symbol("motion.toolhost.entry");

const MINTED_ENTRIES = new WeakSet<object>();

/**
 * A closed, immutable-by-convention registry of app-side ToolHost entries.
 *
 * `registerEntry` takes `unknown` on purpose: a caller (including a model-originated
 * payload) may pass anything, and anything not minted by `defineToolHostEntry` is
 * refused. `selectEntry` runs the deterministic rule table of `./selection.ts`.
 */
export interface ToolHostRegistry {
  /** Register an app-side entry; refuses anything not minted by `defineToolHostEntry`. */
  registerEntry(entry: unknown): void;
  /** The registered entries in insertion order. */
  list(): readonly ToolHostEntry[];
  /** Look up an entry by id. */
  get(id: string): ToolHostEntry | undefined;
  /** True when an entry with `id` is registered. */
  has(id: string): boolean;
  /** The entry kinds present (a subset of the two closed kinds). */
  kinds(): readonly ToolHostEntryKind[];
  /** The selection rule-table version recorded with every selection. */
  readonly ruleVersion: string;
  /** Deterministic, registry-backed selection (node §9). */
  selectEntry(
    signals: ToolHostSelectionSignals,
    options?: ToolHostSelectionOptions,
  ): ToolHostSelectionResult;
}

function fail(code: ToolHostErrorCode, message: string): never {
  throw new ToolHostError(code, message);
}

function assertFlatToken(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !TOOL_HOST_FLAT_TOKEN.test(value)) {
    fail(
      "TOOLHOST_INVALID_ENTRY",
      `${label} must be a flat token matching ${String(TOOL_HOST_FLAT_TOKEN)}; got ${JSON.stringify(value)}.`,
    );
  }
}

function assertInputSchema(schema: ToolHostEntryDefinition["inputSchema"]): void {
  if (typeof schema !== "object" || schema === null || !Array.isArray(schema.fields)) {
    fail(
      "TOOLHOST_UNDECLARED_SCHEMA",
      "an entry must DECLARE a typed input schema (`{ fields: [...] }`); declaring " +
        "`{ fields: [] }` says 'no inputs', omitting the schema is refused.",
    );
  }
  for (const field of schema.fields as readonly ToolHostInputField[]) {
    if (typeof field !== "object" || field === null) {
      fail("TOOLHOST_INVALID_ENTRY", "every input field must be an object.");
    }
    assertFlatToken(field.name, `input field name`);
    if (!(TOOL_HOST_INPUT_FIELD_TYPES as readonly string[]).includes(field.type)) {
      fail(
        "TOOLHOST_INVALID_ENTRY",
        `input field ${field.name} has type ${JSON.stringify(field.type)}; must be one of ${JSON.stringify(TOOL_HOST_INPUT_FIELD_TYPES)}.`,
      );
    }
    if (field.type === "enum") {
      if (!Array.isArray(field.enumValues) || field.enumValues.length === 0) {
        fail(
          "TOOLHOST_INVALID_ENTRY",
          `input field ${field.name} is an enum and must declare a non-empty enumValues.`,
        );
      }
    }
  }
}

function assertCaps(caps: ToolHostEntryDefinition["caps"]): void {
  if (typeof caps !== "object" || caps === null) {
    fail("TOOLHOST_INVALID_ENTRY", "an entry must declare caps.");
  }
  for (const [label, value] of [
    ["caps.maxBytes", caps.maxBytes],
    ["caps.maxWallClockMs", caps.maxWallClockMs],
  ] as const) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      fail("TOOLHOST_INVALID_ENTRY", `${label} must be a positive safe integer (I-4).`);
    }
  }
  if (!Array.isArray(caps.capabilities)) {
    fail("TOOLHOST_INVALID_ENTRY", "caps.capabilities must be an array of capability tokens.");
  }
  for (const capability of caps.capabilities) {
    assertFlatToken(capability, "capability token");
  }
}

/**
 * Mint a frozen, branded ToolHost entry from an app-side definition.
 *
 * Fail-closed refusals: an unknown or `renderer` kind
 * (`TOOLHOST_ENTRY_KIND_FORBIDDEN`), an undeclared input schema
 * (`TOOLHOST_UNDECLARED_SCHEMA`), an out-of-scope effect class, a non-positive cap
 * or an inconsistent out-of-process flag (`TOOLHOST_INVALID_ENTRY`).
 */
export function defineToolHostEntry(definition: ToolHostEntryDefinition): ToolHostEntry {
  const kind = definition.kind as string;
  if (kind === "renderer") {
    fail(
      "TOOLHOST_ENTRY_KIND_FORBIDDEN",
      "there is no renderer entry kind (single Remotion host; MF-13 folded). " +
        `Use one of ${JSON.stringify(TOOL_HOST_ENTRY_KINDS)}.`,
    );
  }
  if (!(TOOL_HOST_ENTRY_KINDS as readonly string[]).includes(kind)) {
    fail(
      "TOOLHOST_ENTRY_KIND_FORBIDDEN",
      `entry kind ${JSON.stringify(kind)} is not one of ${JSON.stringify(TOOL_HOST_ENTRY_KINDS)}.`,
    );
  }
  assertFlatToken(definition.id, "entry id");
  assertFlatToken(definition.version, "entry version");
  assertInputSchema(definition.inputSchema);
  assertCaps(definition.caps);
  if (!(TOOL_HOST_EFFECT_CLASSES as readonly string[]).includes(definition.effectClass)) {
    fail(
      "TOOLHOST_INVALID_ENTRY",
      `effect class ${JSON.stringify(definition.effectClass)} is not in the closed set ${JSON.stringify(TOOL_HOST_EFFECT_CLASSES)}.`,
    );
  }
  if (typeof definition.deterministic !== "boolean") {
    fail("TOOLHOST_INVALID_ENTRY", "an entry must declare `deterministic: boolean`.");
  }
  if (definition.kind === "component" && definition.outOfProcess !== false) {
    fail(
      "TOOLHOST_INVALID_ENTRY",
      "a component runs INSIDE the Remotion host; its outOfProcess flag must be false.",
    );
  }
  if (definition.kind === "producer" && definition.outOfProcess !== true) {
    fail(
      "TOOLHOST_INVALID_ENTRY",
      "a producer runs OUT OF PROCESS; its outOfProcess flag must be true (FP30 gate).",
    );
  }
  if (definition.hostBinding !== undefined) {
    assertFlatToken(definition.hostBinding, "hostBinding");
  }

  const entry = {
    [TOOL_HOST_ENTRY_BRAND]: true,
    id: definition.id,
    kind: definition.kind,
    version: definition.version,
    inputSchema: Object.freeze({
      fields: Object.freeze(
        definition.inputSchema.fields.map((field) =>
          Object.freeze({
            ...field,
            ...(field.enumValues !== undefined ? { enumValues: Object.freeze([...field.enumValues]) } : {}),
          }),
        ),
      ),
    }),
    caps: Object.freeze({
      maxBytes: definition.caps.maxBytes,
      maxWallClockMs: definition.caps.maxWallClockMs,
      capabilities: Object.freeze([...definition.caps.capabilities]),
    }),
    effectClass: definition.effectClass,
    outOfProcess: definition.outOfProcess,
    deterministic: definition.deterministic,
    ...(definition.hostBinding !== undefined ? { hostBinding: definition.hostBinding } : {}),
  } as unknown as ToolHostEntry;

  Object.freeze(entry);
  MINTED_ENTRIES.add(entry);
  return entry;
}

/** True when `value` is a genuine entry minted by {@link defineToolHostEntry}. */
export function isToolHostEntry(value: unknown): value is ToolHostEntry {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  if (!(TOOL_HOST_ENTRY_BRAND in value)) {
    return false;
  }
  return MINTED_ENTRIES.has(value);
}

/**
 * Build an empty, closed ToolHost registry. The registry never exposes a
 * renderer-kind entry and never persists anything by itself (AI-02: it holds no
 * Project truth; entries are static code).
 */
export function createToolHostRegistry(): ToolHostRegistry {
  const entries: ToolHostEntry[] = [];
  const byId = new Map<string, ToolHostEntry>();
  const registry: ToolHostRegistry = {
    registerEntry(candidate: unknown): void {
      if (!isToolHostEntry(candidate)) {
        fail(
          "TOOLHOST_UNTRUSTED_REGISTRATION",
          "only app-side entries minted by defineToolHostEntry may be registered; a " +
            "model-originated or hand-built payload is refused (I-1, I-2).",
        );
      }
      if (byId.has(candidate.id)) {
        fail("TOOLHOST_DUPLICATE_ENTRY", `an entry with id ${JSON.stringify(candidate.id)} is already registered.`);
      }
      entries.push(candidate);
      byId.set(candidate.id, candidate);
    },
    list(): readonly ToolHostEntry[] {
      return Object.freeze([...entries]);
    },
    get(id: string): ToolHostEntry | undefined {
      return byId.get(id);
    },
    has(id: string): boolean {
      return byId.has(id);
    },
    kinds(): readonly ToolHostEntryKind[] {
      return Object.freeze([...new Set(entries.map((entry) => entry.kind))]);
    },
    ruleVersion: TOOL_HOST_RULE_VERSION,
    selectEntry(
      signals: ToolHostSelectionSignals,
      options?: ToolHostSelectionOptions,
    ): ToolHostSelectionResult {
      return selectToolHostEntry(registry, signals, options);
    },
  };
  return registry;
}
