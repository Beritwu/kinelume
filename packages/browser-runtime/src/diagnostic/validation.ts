// Runtime validation for the Diagnostic Envelope contract (N04-04).
//
// Satisfies the node §6.3 requirement for a predicate usable at the
// Core<->adapter boundary: an envelope crossing a boundary must be validated at
// runtime, not merely typed in TypeScript. Validation checks the shape of the
// known fields and deliberately ignores unknown extra properties (forward
// compatibility), so it never becomes a Renderer-specific schema.
import {
  DIAGNOSTIC_PHASES,
  DIAGNOSTIC_SEVERITIES,
  type DiagnosticEnvelope,
} from "./contract.js";

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * Runtime type guard for {@link DiagnosticEnvelope}.
 *
 * Returns `true` only for a non-null, non-array object whose `phase` and
 * `severity` are members of the frozen enums, whose `code` and `message` are
 * non-empty strings, and whose present optional fields have the right shapes
 * (`source` object with string `file` / non-negative integer `line`/`col`,
 * non-negative integer `frame`, string `stack`, object `rendererSpecific`).
 *
 * Unknown extra properties do not make validation fail; the escape hatch's
 * contents are intentionally not introspected (node §6.4).
 */
export function isValidDiagnosticEnvelope(
  value: unknown,
): value is DiagnosticEnvelope {
  if (!isPlainObject(value)) {
    return false;
  }

  const phase = value["phase"];
  if (
    typeof phase !== "string" ||
    !(DIAGNOSTIC_PHASES as readonly string[]).includes(phase)
  ) {
    return false;
  }

  const severity = value["severity"];
  if (
    typeof severity !== "string" ||
    !(DIAGNOSTIC_SEVERITIES as readonly string[]).includes(severity)
  ) {
    return false;
  }

  if (!isNonEmptyString(value["code"])) {
    return false;
  }

  if (!isNonEmptyString(value["message"])) {
    return false;
  }

  const source = value["source"];
  if (source !== undefined) {
    if (!isPlainObject(source)) {
      return false;
    }
    const file = source["file"];
    if (file !== undefined && typeof file !== "string") {
      return false;
    }
    const line = source["line"];
    if (line !== undefined && !isNonNegativeInteger(line)) {
      return false;
    }
    const col = source["col"];
    if (col !== undefined && !isNonNegativeInteger(col)) {
      return false;
    }
  }

  const frame = value["frame"];
  if (frame !== undefined && !isNonNegativeInteger(frame)) {
    return false;
  }

  const stack = value["stack"];
  if (stack !== undefined && typeof stack !== "string") {
    return false;
  }

  const rendererSpecific = value["rendererSpecific"];
  if (rendererSpecific !== undefined && !isPlainObject(rendererSpecific)) {
    return false;
  }

  return true;
}
