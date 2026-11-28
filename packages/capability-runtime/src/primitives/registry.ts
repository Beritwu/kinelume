// Primitive Registry (N03-02-primitive-registry).
//
// A static, in-memory registry of renderer-independent Primitive interface
// contracts. Every definition MUST be admitted through the N03-01 Capability
// Manifest validation (`kind: "primitive"`); this module never bypasses the
// manifest and never hard-codes a family into effect (node doc §6/§4).
//
// No code-execution channel exists here (`ARCHITECTURE.md` §3 I-1, §4 I-9):
// definitions are typed data, `definitionRef` is an opaque `capability:`
// string, and there is no dynamic import, eval, exec or new Function.

import type { CapabilityManifest } from "../manifest/index.js";
import { defaultImplementationStatus, validateManifestAtStartup } from "../manifest/index.js";
import type {
  PrimitiveDefinition,
  PrimitiveParameter,
  PrimitiveParameterType,
  PrimitiveRegistrationIssue,
  RegistrationResult,
} from "./contract.js";
import {
  PRIMITIVE_PARAMETER_TYPES,
  PRIMITIVE_UNITS,
} from "./contract.js";

// The single in-memory registry. Keys are Primitive family ids; values are
// frozen, fully validated definitions.
const registry = new Map<string, PrimitiveDefinition>();

const ALLOWED_UNITS: ReadonlySet<string> = new Set(PRIMITIVE_UNITS);
const ALLOWED_PARAMETER_TYPES: ReadonlySet<string> = new Set(
  PRIMITIVE_PARAMETER_TYPES,
);

// A capability family id: dot-separated lowercase segments. Single-segment ids
// such as `transition` are allowed (`CapabilityInvocation.capabilityId`
// examples are `camera.move` / `transition`). A hyphen inside a segment is
// treated as a family/action boundary by `domainOf`, not as a distinct domain,
// so the dotless spelling of an action variant (`camera-push`) cannot bypass
// the family-convergence gate (N03-02-FIX-01).
const FAMILY_ID_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * The convergence domain of a family id.
 *
 * The domain is the leading token before the first `.` or `-`: a hyphen is the
 * dotless spelling of the same family/action boundary (`camera-push` ≡
 * `camera.push`), so both spellings resolve to domain `camera`. This keeps a
 * plain single-segment family root such as `transition` intact (it has neither
 * separator and is its own domain) while ensuring a variant written without a
 * dot cannot slip into a second "domain" and bypass the gate.
 *
 * Used to enforce `AI-08` / `05` §1.1 应对 1: a domain is one capability family
 * with typed enum parameters, not one top-level entry per action variant.
 */
function domainOf(id: string): string {
  const dot = id.indexOf(".");
  const head = dot === -1 ? id : id.slice(0, dot);
  const hyphen = head.indexOf("-");
  return hyphen === -1 ? head : head.slice(0, hyphen);
}

/**
 * Build the static manifest used to gate registration.
 *
 * Each definition becomes exactly one `CapabilityManifestEntry` with
 * `kind: "primitive"` and an opaque, non-executable `definitionRef`
 * (`capability:primitive/<id>`). This is the only path by which the registry
 * admits definitions.
 */
export function buildPrimitiveManifest(
  defs: readonly PrimitiveDefinition[],
): CapabilityManifest {
  return {
    schemaVersion: "0.1",
    entries: defs.map((def) =>
      Object.freeze({
        id: def.id,
        kind: "primitive" as const,
        version: def.version,
        definitionRef: `capability:primitive/${def.id}`,
        implementationStatus: defaultImplementationStatus(def.id),
      }),
    ),
  };
}

/** Validate one raw parameter, collecting issues under `base`. */
function validateParameter(
  raw: unknown,
  base: string,
  issues: PrimitiveRegistrationIssue[],
): PrimitiveParameter | undefined {
  if (typeof raw !== "object" || raw === null) {
    issues.push({ path: base, message: `${base} must be a non-null object` });
    return undefined;
  }
  const p = raw as Record<string, unknown>;
  let bad = false;

  const name = p["name"];
  if (!isNonEmptyString(name)) {
    issues.push({
      path: `${base}.name`,
      message: `${base}.name is required and must be a non-empty string`,
    });
    bad = true;
  }

  const type = p["type"];
  if (!isNonEmptyString(type) || !ALLOWED_PARAMETER_TYPES.has(type)) {
    issues.push({
      path: `${base}.type`,
      message: `${base}.type must be one of ${PRIMITIVE_PARAMETER_TYPES.map((t) => `"${t}"`).join(" | ")}, got ${JSON.stringify(type)}`,
    });
    bad = true;
  }

  const enumValues = p["enumValues"];
  if (type === "enum") {
    if (!Array.isArray(enumValues) || enumValues.length === 0) {
      issues.push({
        path: `${base}.enumValues`,
        message: `${base}.enumValues is required and must be a non-empty array when type is "enum"`,
      });
      bad = true;
    } else {
      const seen = new Set<string>();
      enumValues.forEach((value: unknown, i: number) => {
        if (!isNonEmptyString(value)) {
          issues.push({
            path: `${base}.enumValues[${i}]`,
            message: `${base}.enumValues[${i}] must be a non-empty string`,
          });
          bad = true;
        } else if (seen.has(value)) {
          issues.push({
            path: `${base}.enumValues[${i}]`,
            message: `${base}.enumValues[${i}] duplicates enum value ${JSON.stringify(value)}`,
          });
          bad = true;
        } else {
          seen.add(value);
        }
      });
    }
  } else if (enumValues !== undefined) {
    issues.push({
      path: `${base}.enumValues`,
      message: `${base}.enumValues is only allowed when type is "enum"`,
    });
    bad = true;
  }

  const unit = p["unit"];
  if (unit !== undefined) {
    if (type !== "number") {
      issues.push({
        path: `${base}.unit`,
        message: `${base}.unit is only allowed on a "number" parameter`,
      });
      bad = true;
    } else if (!isNonEmptyString(unit) || !ALLOWED_UNITS.has(unit)) {
      issues.push({
        path: `${base}.unit`,
        message:
          `${base}.unit must be one of ${PRIMITIVE_UNITS.map((u) => `"${u}"`).join(" | ")} ` +
          `(time is frame-domain only per ARCHITECTURE.md §2.2 AI-06; wall-clock units such as "seconds" are not allowed), got ${JSON.stringify(unit)}`,
      });
      bad = true;
    }
  }

  // Parameter-domain extension (ACR-FACTORY-FP08-001 §6 item 4, MF002-14):
  // optional/default plus a closed numeric range. No object/assetRef/documentRef
  // type is admitted (still a closed scalar set; I-9).
  const optional = p["optional"];
  if (optional !== undefined && typeof optional !== "boolean") {
    issues.push({
      path: `${base}.optional`,
      message: `${base}.optional must be a boolean when present, got ${JSON.stringify(optional)}`,
    });
    bad = true;
  }
  const isOptional = optional === true;

  const defaultValue = p["default"];
  if (defaultValue !== undefined) {
    if (!isOptional) {
      issues.push({
        path: `${base}.default`,
        message: `${base}.default is only allowed when ${base}.optional is true`,
      });
      bad = true;
    } else if (type === "number") {
      if (typeof defaultValue !== "number" || !Number.isFinite(defaultValue)) {
        issues.push({
          path: `${base}.default`,
          message: `${base}.default must be a finite number for a "number" parameter`,
        });
        bad = true;
      }
    } else if (type === "string") {
      if (!isNonEmptyString(defaultValue)) {
        issues.push({
          path: `${base}.default`,
          message: `${base}.default must be a non-empty string for a "string" parameter`,
        });
        bad = true;
      }
    } else if (type === "boolean") {
      if (typeof defaultValue !== "boolean") {
        issues.push({
          path: `${base}.default`,
          message: `${base}.default must be a boolean for a "boolean" parameter`,
        });
        bad = true;
      }
    } else if (type === "enum") {
      if (
        !isNonEmptyString(defaultValue) ||
        !(Array.isArray(enumValues) && enumValues.includes(defaultValue))
      ) {
        issues.push({
          path: `${base}.default`,
          message: `${base}.default must be one of ${base}.enumValues`,
        });
        bad = true;
      }
    }
  }

  const minimum = p["minimum"];
  const maximum = p["maximum"];
  if (minimum !== undefined || maximum !== undefined) {
    if (type !== "number") {
      issues.push({
        path: `${base}.minimum`,
        message: `${base}.minimum/${base}.maximum are only allowed on a "number" parameter`,
      });
      bad = true;
    } else {
      if (minimum !== undefined && (typeof minimum !== "number" || !Number.isFinite(minimum))) {
        issues.push({
          path: `${base}.minimum`,
          message: `${base}.minimum must be a finite number when present`,
        });
        bad = true;
      }
      if (maximum !== undefined && (typeof maximum !== "number" || !Number.isFinite(maximum))) {
        issues.push({
          path: `${base}.maximum`,
          message: `${base}.maximum must be a finite number when present`,
        });
        bad = true;
      }
      if (
        typeof minimum === "number" &&
        typeof maximum === "number" &&
        Number.isFinite(minimum) &&
        Number.isFinite(maximum) &&
        minimum > maximum
      ) {
        issues.push({
          path: `${base}.minimum`,
          message: `${base}.minimum must not exceed ${base}.maximum`,
        });
        bad = true;
      }
    }
  }

  if (bad || !isNonEmptyString(name) || !isNonEmptyString(type)) {
    return undefined;
  }

  const parameter: {
    name: string;
    type: PrimitiveParameterType;
    enumValues?: readonly string[];
    unit?: string;
    optional?: boolean;
    default?: number | string | boolean;
    minimum?: number;
    maximum?: number;
  } = { name, type: type as PrimitiveParameterType };
  if (Array.isArray(enumValues)) {
    parameter.enumValues = Object.freeze(
      enumValues.map((value) => value as string),
    );
  }
  if (isNonEmptyString(unit)) {
    parameter.unit = unit;
  }
  if (isOptional) {
    parameter.optional = true;
  }
  if (defaultValue !== undefined) {
    parameter.default = defaultValue as number | string | boolean;
  }
  if (typeof minimum === "number" && Number.isFinite(minimum)) {
    parameter.minimum = minimum;
  }
  if (typeof maximum === "number" && Number.isFinite(maximum)) {
    parameter.maximum = maximum;
  }
  return Object.freeze(parameter);
}

/**
 * Validate one raw Primitive definition, returning a frozen normalized
 * definition on success.
 */
function validateDefinition(
  raw: unknown,
  index: number,
  issues: PrimitiveRegistrationIssue[],
): PrimitiveDefinition | undefined {
  const base = `defs[${index}]`;
  if (typeof raw !== "object" || raw === null) {
    issues.push({ path: base, message: `${base} must be a non-null object` });
    return undefined;
  }
  const d = raw as Record<string, unknown>;

  // A definition is registered as `kind: "primitive"` by construction (see
  // buildPrimitiveManifest). If the raw input tries to declare a different
  // kind, registration is refused rather than silently overriding it.
  if (d["kind"] !== undefined && d["kind"] !== "primitive") {
    issues.push({
      path: `${base}.kind`,
      message: `${base}.kind must be "primitive" for the Primitive registry, got ${JSON.stringify(d["kind"])}`,
    });
    return undefined;
  }

  const id = d["id"];
  const version = d["version"];
  const parameters = d["parameters"];
  let bad = false;

  if (!isNonEmptyString(id)) {
    issues.push({
      path: `${base}.id`,
      message: `${base}.id is required and must be a non-empty string`,
    });
    bad = true;
  } else if (!FAMILY_ID_PATTERN.test(id)) {
    issues.push({
      path: `${base}.id`,
      message: `${base}.id must be a lowercase dot-separated capability family id (e.g. "camera.move"), got ${JSON.stringify(id)}`,
    });
    bad = true;
  }

  if (!isNonEmptyString(version)) {
    issues.push({
      path: `${base}.version`,
      message: `${base}.version is required and must be a non-empty string`,
    });
    bad = true;
  }

  const normalizedParameters: PrimitiveParameter[] = [];
  if (!Array.isArray(parameters)) {
    issues.push({
      path: `${base}.parameters`,
      message: `${base}.parameters must be an array`,
    });
    bad = true;
  } else {
    const seenNames = new Set<string>();
    parameters.forEach((rawParameter: unknown, i: number) => {
      const pBase = `${base}.parameters[${i}]`;
      const parameter = validateParameter(rawParameter, pBase, issues);
      if (parameter === undefined) {
        bad = true;
        return;
      }
      if (seenNames.has(parameter.name)) {
        issues.push({
          path: `${pBase}.name`,
          message: `${pBase}.name duplicates parameter name ${JSON.stringify(parameter.name)}`,
        });
        bad = true;
        return;
      }
      seenNames.add(parameter.name);
      normalizedParameters.push(parameter);
    });
  }

  if (bad || !isNonEmptyString(id) || !isNonEmptyString(version)) {
    return undefined;
  }

  return Object.freeze({
    id,
    version,
    parameters: Object.freeze(normalizedParameters),
  });
}

/**
 * Register Primitive definitions.
 *
 * Admission is fail-closed and runs in three stages:
 *   1. structural validation of each definition (id grammar, parameter types /
 *      enum domains / units, the `kind` guard);
 *   2. family-convergence and duplicate-id checks against the current registry
 *      and within the batch (`AI-08` / `05` §1.1 应对 1);
 *   3. N03-01 manifest validation of the `kind: "primitive"` entries built from
 *      the batch (SemVer + id uniqueness), so no entry takes effect without
 *      passing the manifest.
 *
 * If any issue is found, nothing is written and `valid` is `false`.
 */
export function registerPrimitives(
  defs: readonly PrimitiveDefinition[],
): RegistrationResult {
  const issues: PrimitiveRegistrationIssue[] = [];

  if (!Array.isArray(defs)) {
    return {
      valid: false,
      registered: Object.freeze([]),
      issues: Object.freeze([
        {
          path: "defs",
          message: "registerPrimitives expects an array of PrimitiveDefinition",
        },
      ]),
    };
  }

  const normalized: { def: PrimitiveDefinition; index: number }[] = [];
  defs.forEach((def, index) => {
    const validated = validateDefinition(def, index, issues);
    if (validated !== undefined) {
      normalized.push({ def: validated, index });
    }
  });

  // Family convergence: one family per domain. A second, differently named
  // family in the same domain is exactly the "one entry per action variant"
  // anti-pattern that AI-08 forbids; variants must be enum values.
  const domainOwner = new Map<string, string>();
  for (const existingId of registry.keys()) {
    domainOwner.set(domainOf(existingId), existingId);
  }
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
    const domain = domainOf(def.id);
    const owner = domainOwner.get(domain);
    if (owner !== undefined && owner !== def.id) {
      issues.push({
        path: `${base}.id`,
        message:
          `${base}.id "${def.id}" declares a second capability family in domain "${domain}" already claimed by "${owner}". ` +
          `Per ARCHITECTURE.md §2.2 AI-08 and 05-capability-runtime-evaluation.md §1.1 应对1, action variants must be enumerated as parameters of one family, not registered as one entry per variant`,
      });
      return;
    }
    domainOwner.set(domain, def.id);
    accepted.add(def.id);
  });

  // Route the whole batch through the N03-01 manifest gate.
  const batch = normalized.map((n) => n.def);
  if (batch.length > 0) {
    const manifest = buildPrimitiveManifest(batch);
    const manifestResult = validateManifestAtStartup(manifest);
    if (!manifestResult.valid) {
      for (const issue of manifestResult.issues) {
        // Paths look like `entries[2].version`; remap the batch-local index back
        // to the caller's `defs[i]` index. Parsed with string operations only —
        // the registry deliberately contains no RegExp.exec / code-execution
        // surface (see the regression test).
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

/** Look up a registered Primitive definition by id. */
export function getPrimitive(id: string): PrimitiveDefinition | undefined {
  return registry.get(id);
}

/** List every registered Primitive id, in registration order. */
export function listPrimitiveIds(): string[] {
  return [...registry.keys()];
}

/**
 * Clear the registry.
 *
 * Test/setup utility only: production startup registers the built-in set once
 * and never clears it. Exposed so per-test isolation does not require module
 * cache manipulation.
 */
export function resetPrimitiveRegistry(): void {
  registry.clear();
}
