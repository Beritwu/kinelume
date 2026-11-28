// Pattern Registry (N03-03-pattern-registry-composition).
//
// A static, in-memory registry of DECLARATIVE Pattern composition data. Every
// definition MUST be admitted through the N03-01 Capability Manifest validation
// (`kind: "pattern"`); this module never bypasses the manifest and never
// hard-codes a composition into effect (node doc §6).
//
// There is no dynamic code generation here (`ARCHITECTURE.md` §3 I-1, §4 I-9;
// node doc §8): definitions are typed data, `definitionRef` is an opaque
// `capability:pattern/<id>` string, and no eval / exec / new Function / dynamic
// import / arbitrary-composition enumerator exists. Pattern correctness is
// decided only by `validatePatternComposition` (the single deterministic
// checker in `./validation.js`), which is used both at registration and at call
// time.

import type { CapabilityManifest } from "../manifest/index.js";
import { defaultImplementationStatus, validateManifestAtStartup } from "../manifest/index.js";
import { getPrimitive } from "../primitives/index.js";
import type {
  PatternDefinition,
  PatternRegistrationIssue,
  PatternRegistrationResult,
  PatternStep,
  PatternTiming,
  PatternValidationResult,
} from "./contract.js";
import { validatePatternComposition } from "./validation.js";

// The single in-memory registry. Keys are Pattern ids; values are frozen, fully
// validated definitions.
const registry = new Map<string, PatternDefinition>();

// Pattern id: lowercase dot-separated segments (same family-id grammar used by
// the IR `CapabilityInvocation.capabilityId`).
const PATTERN_ID_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;

// An override point key: "<stepIndex>.<paramName>".
const OVERRIDE_POINT_PATTERN = /^\d+\.[A-Za-z_][A-Za-z0-9_]*$/;

const PATTERN_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "id",
  "version",
  "steps",
  "overridePoints",
]);
const STEP_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "primitiveId",
  "order",
  "timing",
  "defaultParams",
]);
const TIMING_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "startFrame",
  "durationInFrames",
]);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

/** Reject any top-level field that is not part of the Pattern data contract. */
function checkAllowedKeys(
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  base: string,
  issues: PatternRegistrationIssue[],
): boolean {
  let ok = true;
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      issues.push({
        path: `${base}.${key}`,
        message:
          `${base}.${key} is not a declared Pattern field; Pattern definitions are declarative data with no ` +
          `executable payload (ARCHITECTURE.md §3 I-1 / I-9)`,
      });
      ok = false;
    }
  }
  return ok;
}

/** Structurally validate and normalize one raw timing object. */
function normalizeTiming(
  raw: unknown,
  base: string,
  issues: PatternRegistrationIssue[],
): PatternTiming | undefined {
  if (!isRecord(raw)) {
    issues.push({ path: base, message: `${base} must be a non-null object` });
    return undefined;
  }
  let bad = false;
  if (!checkAllowedKeys(raw, TIMING_ALLOWED_KEYS, base, issues)) {
    bad = true;
  }
  const startFrame = raw["startFrame"];
  if (!isSafeInteger(startFrame) || startFrame < 0) {
    issues.push({
      path: `${base}.startFrame`,
      message: `${base}.startFrame is required and must be a safe integer >= 0 (frames)`,
    });
    bad = true;
  }
  const durationInFrames = raw["durationInFrames"];
  if (!isSafeInteger(durationInFrames) || durationInFrames < 1) {
    issues.push({
      path: `${base}.durationInFrames`,
      message: `${base}.durationInFrames is required and must be a safe integer >= 1 (frames)`,
    });
    bad = true;
  }
  if (bad || !isSafeInteger(startFrame) || !isSafeInteger(durationInFrames)) {
    return undefined;
  }
  return Object.freeze({ startFrame, durationInFrames });
}

/** Structurally validate and normalize one raw step. */
function normalizeStep(
  raw: unknown,
  base: string,
  issues: PatternRegistrationIssue[],
): PatternStep | undefined {
  if (!isRecord(raw)) {
    issues.push({ path: base, message: `${base} must be a non-null object` });
    return undefined;
  }
  let bad = false;
  if (!checkAllowedKeys(raw, STEP_ALLOWED_KEYS, base, issues)) {
    bad = true;
  }

  const primitiveId = raw["primitiveId"];
  if (!isNonEmptyString(primitiveId)) {
    issues.push({
      path: `${base}.primitiveId`,
      message: `${base}.primitiveId is required and must be a non-empty string`,
    });
    bad = true;
  }

  const order = raw["order"];
  if (!isSafeInteger(order) || order < 0) {
    issues.push({
      path: `${base}.order`,
      message: `${base}.order is required and must be a safe integer >= 0`,
    });
    bad = true;
  }

  const timing = normalizeTiming(raw["timing"], `${base}.timing`, issues);
  if (timing === undefined) {
    bad = true;
  }

  const defaultParams = raw["defaultParams"];
  if (!isRecord(defaultParams)) {
    issues.push({
      path: `${base}.defaultParams`,
      message: `${base}.defaultParams is required and must be a plain object`,
    });
    bad = true;
  }

  if (
    bad ||
    !isNonEmptyString(primitiveId) ||
    !isSafeInteger(order) ||
    timing === undefined ||
    !isRecord(defaultParams)
  ) {
    return undefined;
  }

  return Object.freeze({
    primitiveId,
    order,
    timing,
    defaultParams: Object.freeze({ ...defaultParams }),
  });
}

/**
 * Structurally validate and normalize one raw Pattern definition.
 *
 * This is shape/type validation only. Referential and composition-semantic
 * checks (primitive existence, order uniqueness, whitelist overrides, merged
 * argument contracts) are all performed by the single deterministic
 * `validatePatternComposition` checker after a definition is structurally sound.
 */
function normalizeDefinition(
  raw: unknown,
  index: number,
  issues: PatternRegistrationIssue[],
): PatternDefinition | undefined {
  const base = `defs[${index}]`;
  if (!isRecord(raw)) {
    issues.push({ path: base, message: `${base} must be a non-null object` });
    return undefined;
  }

  // A definition is registered as `kind: "pattern"` by construction. A raw input
  // that declares a different kind is refused rather than silently overridden.
  if (raw["kind"] !== undefined && raw["kind"] !== "pattern") {
    issues.push({
      path: `${base}.kind`,
      message: `${base}.kind must be "pattern" for the Pattern registry, got ${JSON.stringify(raw["kind"])}`,
    });
    return undefined;
  }

  let bad = false;
  if (!checkAllowedKeys(raw, PATTERN_ALLOWED_KEYS, base, issues)) {
    bad = true;
  }

  const id = raw["id"];
  if (!isNonEmptyString(id)) {
    issues.push({
      path: `${base}.id`,
      message: `${base}.id is required and must be a non-empty string`,
    });
    bad = true;
  } else if (!PATTERN_ID_PATTERN.test(id)) {
    issues.push({
      path: `${base}.id`,
      message: `${base}.id must be a lowercase dot-separated pattern id (e.g. "camera.push-transition"), got ${JSON.stringify(id)}`,
    });
    bad = true;
  }

  const version = raw["version"];
  if (!isNonEmptyString(version)) {
    issues.push({
      path: `${base}.version`,
      message: `${base}.version is required and must be a non-empty string`,
    });
    bad = true;
  }

  const rawSteps = raw["steps"];
  const normalizedSteps: PatternStep[] = [];
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    issues.push({
      path: `${base}.steps`,
      message: `${base}.steps is required and must be a non-empty array`,
    });
    bad = true;
  } else {
    rawSteps.forEach((rawStep: unknown, i: number) => {
      const step = normalizeStep(rawStep, `${base}.steps[${i}]`, issues);
      if (step === undefined) {
        bad = true;
        return;
      }
      normalizedSteps.push(step);
    });
  }

  const rawOverridePoints = raw["overridePoints"];
  const normalizedOverridePoints: string[] = [];
  if (!Array.isArray(rawOverridePoints)) {
    issues.push({
      path: `${base}.overridePoints`,
      message: `${base}.overridePoints is required and must be an array of "<stepIndex>.<paramName>" strings`,
    });
    bad = true;
  } else {
    const seen = new Set<string>();
    rawOverridePoints.forEach((rawPoint: unknown, i: number) => {
      const pointBase = `${base}.overridePoints[${i}]`;
      if (!isNonEmptyString(rawPoint)) {
        issues.push({
          path: pointBase,
          message: `${pointBase} must be a non-empty string`,
        });
        bad = true;
        return;
      }
      if (!OVERRIDE_POINT_PATTERN.test(rawPoint)) {
        issues.push({
          path: pointBase,
          message: `${pointBase} must be keyed "<stepIndex>.<paramName>", got ${JSON.stringify(rawPoint)}`,
        });
        bad = true;
        return;
      }
      const stepIndex = Number(rawPoint.slice(0, rawPoint.indexOf(".")));
      if (stepIndex >= normalizedSteps.length) {
        issues.push({
          path: pointBase,
          message: `${pointBase} refers to step ${stepIndex}, which does not exist (pattern has ${normalizedSteps.length} step(s))`,
        });
        bad = true;
        return;
      }
      if (seen.has(rawPoint)) {
        issues.push({
          path: pointBase,
          message: `${pointBase} duplicates override point ${JSON.stringify(rawPoint)}`,
        });
        bad = true;
        return;
      }
      seen.add(rawPoint);
      normalizedOverridePoints.push(rawPoint);
    });
  }

  if (
    bad ||
    !isNonEmptyString(id) ||
    !isNonEmptyString(version) ||
    normalizedSteps.length === 0
  ) {
    return undefined;
  }

  return Object.freeze({
    id,
    version,
    steps: Object.freeze(normalizedSteps),
    overridePoints: Object.freeze(normalizedOverridePoints),
  });
}

/**
 * Build the static manifest used to gate registration.
 *
 * Each Pattern becomes exactly one `CapabilityManifestEntry` with
 * `kind: "pattern"` and an opaque, non-executable `definitionRef`
 * (`capability:pattern/<id>`). This is the only path by which the registry
 * admits definitions (node doc §6.1: Pattern 条目经 N03-01 manifest 注册).
 */
export function buildPatternManifest(
  defs: readonly PatternDefinition[],
): CapabilityManifest {
  return {
    schemaVersion: "0.1",
    entries: defs.map((def) =>
      Object.freeze({
        id: def.id,
        kind: "pattern" as const,
        version: def.version,
        definitionRef: `capability:pattern/${def.id}`,
        implementationStatus: defaultImplementationStatus(def.id),
      }),
    ),
  };
}

/**
 * Register Pattern definitions.
 *
 * Admission is fail-closed and runs in four stages:
 *   1. structural validation / normalization of each definition (id grammar,
 *      steps shape, frame-domain timing, the `kind` guard, and rejection of any
 *      undeclared field such as an executable `code` payload);
 *   2. composition validation by the single deterministic checker
 *      (`validatePatternComposition` with no overrides): every referenced
 *      `primitiveId` must be registered, orders unique, timing consistent, and
 *      every step's default arguments must pass N03-02 `validatePrimitiveCall`;
 *   3. id checks: no duplicate within the batch, no clash with an existing
 *      Pattern id, and no clash with a registered Primitive id (Pattern and
 *      Primitive share the capability id namespace);
 *   4. N03-01 manifest validation of the `kind: "pattern"` entries built from
 *      the batch, so no entry takes effect without passing the manifest.
 *
 * If any issue is found, nothing is written and `valid` is `false`.
 */
export function registerPatterns(
  defs: readonly PatternDefinition[],
): PatternRegistrationResult {
  const issues: PatternRegistrationIssue[] = [];

  if (!Array.isArray(defs)) {
    return {
      valid: false,
      registered: Object.freeze([]),
      issues: Object.freeze([
        {
          path: "defs",
          message: "registerPatterns expects an array of PatternDefinition",
        },
      ]),
    };
  }

  const normalized: { def: PatternDefinition; index: number }[] = [];
  defs.forEach((def, index) => {
    const validated = normalizeDefinition(def, index, issues);
    if (validated !== undefined) {
      normalized.push({ def: validated, index });
    }
  });

  // Composition gate: the single deterministic checker, no overrides.
  normalized.forEach(({ def, index }) => {
    const result = validatePatternComposition(def);
    if (!result.valid) {
      for (const issue of result.issues) {
        issues.push({
          path: `defs[${index}].${issue.path}`,
          message: issue.message,
        });
      }
    }
  });

  // id checks: duplicate in batch, clash with existing Pattern, clash with a
  // registered Primitive id (shared capability id namespace).
  const accepted = new Set<string>();
  normalized.forEach(({ def, index }) => {
    const base = `defs[${index}]`;
    if (registry.has(def.id)) {
      issues.push({
        path: `${base}.id`,
        message: `${base}.id "${def.id}" is already registered`,
      });
      return;
    }
    if (accepted.has(def.id)) {
      issues.push({
        path: `${base}.id`,
        message: `${base}.id "${def.id}" is duplicated within this registration batch`,
      });
      return;
    }
    if (getPrimitive(def.id) !== undefined) {
      issues.push({
        path: `${base}.id`,
        message: `${base}.id "${def.id}" conflicts with a registered Primitive id; Pattern and Primitive share the capability id namespace`,
      });
      return;
    }
    accepted.add(def.id);
  });

  // Route the whole batch through the N03-01 manifest gate.
  const batch = normalized.map((n) => n.def);
  if (batch.length > 0) {
    const manifest = buildPatternManifest(batch);
    const manifestResult = validateManifestAtStartup(manifest);
    if (!manifestResult.valid) {
      for (const issue of manifestResult.issues) {
        let localIndex = 0;
        let suffix = "";
        if (issue.path.startsWith("entries[")) {
          const close = issue.path.indexOf("]");
          if (close !== -1) {
            localIndex = Number(issue.path.slice("entries[".length, close));
            suffix = issue.path.slice(close + 1);
          }
        }
        const sourceIndex = normalized[localIndex]?.index ?? localIndex;
        issues.push({
          path: `defs[${sourceIndex}]${suffix}`,
          message: `manifest validation failed: ${issue.message}`,
        });
      }
    }
  }

  if (issues.length > 0 || accepted.size !== batch.length) {
    return {
      valid: false,
      registered: Object.freeze([]),
      issues: Object.freeze(issues),
    };
  }

  const registered = batch.map((def) => {
    registry.set(def.id, def);
    return def;
  });

  return {
    valid: true,
    registered: Object.freeze(registered),
    issues: Object.freeze([]),
  };
}

/** Look up a registered Pattern definition by id. */
export function getPattern(id: string): PatternDefinition | undefined {
  return registry.get(id);
}

/** List every registered Pattern id, in registration order. */
export function listPatternIds(): string[] {
  return [...registry.keys()];
}

/**
 * Validate a registered Pattern composition, optionally applying overrides.
 *
 * This is the call-time entry to the single deterministic checker: it looks up
 * the Pattern and delegates to `validatePatternComposition`. `overrides` keys
 * are `"<stepIndex>.<paramName>"`, restricted to the Pattern's `overridePoints`
 * WHITELIST (node doc §9/§11).
 */
export function validatePattern(
  id: string,
  overrides?: Readonly<Record<string, unknown>>,
): PatternValidationResult {
  const definition = getPattern(id);
  if (definition === undefined) {
    return {
      valid: false,
      issues: Object.freeze([
        { path: "id", message: `pattern "${id}" is not registered` },
      ]),
    };
  }
  return validatePatternComposition(definition, overrides);
}

/**
 * Clear the registry.
 *
 * Test/setup utility only: production startup registers the built-in set once
 * and never clears it.
 */
export function resetPatternRegistry(): void {
  registry.clear();
}
