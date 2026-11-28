// Primitive call validation (N03-02-primitive-registry).
//
// Given the actual argument object of one call, check it against a registered
// Primitive definition's `parameters` contract (type / enum domain / unit) and
// return a structured, fail-closed result for N03-04's resolution flow.
//
// Pure and side-effect free. It inspects only the value it is handed: no
// filesystem access, no dynamic loading, and no code interpretation, so it
// introduces no code-execution channel (`ARCHITECTURE.md` §3 I-1, §4 I-9).
// Parameter values are never treated as expressions.

import type {
  PrimitiveCallIssue,
  PrimitiveCallValidationResult,
  PrimitiveParameter,
} from "./contract.js";
import { getPrimitive } from "./registry.js";

/**
 * Frame-domain boundary policy.
 *
 * Consistent with the frozen IR `CapabilityInvocation.time.durationInFrames`
 * (`type: integer`, `minimum: 1`, `packages/protocol/schema/capability-invocation.schema.json`)
 * and JS numeric safety: a `frames`-unit value must be a safe integer >= 1.
 * Negative, zero, fractional, non-finite, and unsafe-large (beyond
 * `Number.MAX_SAFE_INTEGER`) inputs are all rejected deterministically.
 */
export const FRAME_UNIT_MINIMUM = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return String(value);
  if (value === null) return "null";
  return typeof value;
}

function checkParameter(
  parameter: PrimitiveParameter,
  value: unknown,
  issues: PrimitiveCallIssue[],
): void {
  const path = `args.${parameter.name}`;

  switch (parameter.type) {
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        issues.push({
          path,
          message: `${path} must be a finite number, got ${describe(value)}`,
        });
        return;
      }
      if (parameter.unit === "frames") {
        if (
          !Number.isSafeInteger(value) ||
          value < FRAME_UNIT_MINIMUM
        ) {
          issues.push({
            path,
            message:
              `${path} must be a safe integer >= ${FRAME_UNIT_MINIMUM} for unit "frames" ` +
              `(IR CapabilityInvocation.time.durationInFrames: integer minimum 1), got ${value}`,
          });
        }
      }
      // Closed numeric range (ACR-FACTORY-FP08-001 §6 item 4): inclusive bounds.
      if (typeof parameter.minimum === "number" && value < parameter.minimum) {
        issues.push({
          path,
          message: `${path} must be >= ${parameter.minimum}, got ${value}`,
        });
      }
      if (typeof parameter.maximum === "number" && value > parameter.maximum) {
        issues.push({
          path,
          message: `${path} must be <= ${parameter.maximum}, got ${value}`,
        });
      }
      return;
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        issues.push({
          path,
          message: `${path} must be a boolean, got ${describe(value)}`,
        });
      }
      return;
    }
    case "string": {
      if (typeof value !== "string") {
        issues.push({
          path,
          message: `${path} must be a string, got ${describe(value)}`,
        });
      }
      return;
    }
    case "enum": {
      const allowed = parameter.enumValues ?? [];
      if (typeof value !== "string" || !allowed.includes(value)) {
        issues.push({
          path,
          message: `${path} must be one of ${allowed.map((v) => JSON.stringify(v)).join(" | ")}, got ${describe(value)}`,
        });
      }
      return;
    }
  }
}

/**
 * Validate one call's arguments against the registered definition for `id`.
 *
 * Returns `{ valid: true, issues: [] }` only when every declared parameter is
 * present with a conforming value and no undeclared argument is supplied.
 * Unknown ids, missing parameters, illegal enum values, wrong scalar types and
 * out-of-domain frame counts each produce an issue naming the offending path.
 */
export function validatePrimitiveCall(
  id: string,
  args: Record<string, unknown>,
): PrimitiveCallValidationResult {
  const issues: PrimitiveCallIssue[] = [];

  const definition = getPrimitive(id);
  if (definition === undefined) {
    return {
      valid: false,
      issues: [
        { path: "id", message: `primitive "${id}" is not registered` },
      ],
    };
  }

  if (!isRecord(args)) {
    return {
      valid: false,
      issues: [{ path: "args", message: "args must be a plain object" }],
    };
  }

  for (const parameter of definition.parameters) {
    const value = args[parameter.name];
    if (value === undefined) {
      // An optional parameter (ACR-FACTORY-FP08-001 §6 item 4) may be omitted;
      // its declared `default` (when present) is applied by the consumer, not
      // here — this validator only checks the arguments as supplied.
      if (parameter.optional === true) {
        continue;
      }
      issues.push({
        path: `args.${parameter.name}`,
        message: `args.${parameter.name} is required and is missing`,
      });
      continue;
    }
    checkParameter(parameter, value, issues);
  }

  const declared = new Set(definition.parameters.map((p) => p.name));
  for (const key of Object.keys(args)) {
    if (!declared.has(key)) {
      issues.push({
        path: `args.${key}`,
        message: `args.${key} is not a declared parameter of primitive "${id}"`,
      });
    }
  }

  if (issues.length > 0) {
    return { valid: false, issues: Object.freeze(issues) };
  }
  return { valid: true, issues: Object.freeze([]) };
}
