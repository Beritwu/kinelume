// FP30-untrusted-ingest-isolation — closed-shape, size-capped deserialization
// for job params and the sandbox result manifest (I-12).
//
// Both sides of the process boundary are bounded: job params are JSON-data-only
// (no functions/undefined/symbols/bigint, no non-plain prototypes, no
// `__proto__`/`constructor` keys, depth- and byte-capped) and the helper's stdout
// manifest is line-parsed into a closed record under a byte cap. Nothing here
// uses `eval` or dynamic deserialization.
import { IsolationError } from "./errors.js";

/** Maximum serialized job-params size in UTF-8 bytes (I-12). */
export const DEFAULT_MAX_PARAMS_BYTES = 16 * 1024;
/** Maximum nesting depth for job params (I-12). */
export const DEFAULT_MAX_PARAMS_DEPTH = 12;
/** Maximum helper stdout bytes read (I-12). */
export const DEFAULT_MAX_MANIFEST_BYTES = 8 * 1024;

const PROTOTYPE_POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Recursively assert a value is plain JSON data (I-12). */
export function assertPlainData(
  value: unknown,
  path: string,
  depth: number,
  maxDepth: number,
): void {
  if (depth > maxDepth) {
    throw new IsolationError(
      "ISOLATION_INVALID_JOB",
      `job params nest deeper than ${maxDepth} levels at ${path}.`,
    );
  }
  if (value === null) return;
  if (typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new IsolationError("ISOLATION_INVALID_JOB", `non-finite number at ${path}.`);
    }
    return;
  }
  if (typeof value !== "object") {
    throw new IsolationError(
      "ISOLATION_INVALID_JOB",
      `unsupported ${typeof value} value at ${path}; job params must be JSON data only.`,
    );
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertPlainData(item, `${path}[${index}]`, depth + 1, maxDepth));
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new IsolationError("ISOLATION_INVALID_JOB", `non-plain object at ${path}.`);
  }
  for (const key of Object.keys(value)) {
    if (PROTOTYPE_POLLUTION_KEYS.has(key)) {
      throw new IsolationError("ISOLATION_INVALID_JOB", `forbidden key ${key} at ${path}.`);
    }
    assertPlainData((value as Record<string, unknown>)[key], `${path}.${key}`, depth + 1, maxDepth);
  }
}

/**
 * Validate a job's params: must be a plain JSON object, depth- and byte-capped,
 * then passed through the launcher's closed-shape `validateParams` (I-12).
 */
export function assertJobParams(
  params: unknown,
  validateParams: ((params: unknown) => void) | undefined,
  maxBytes: number = DEFAULT_MAX_PARAMS_BYTES,
  maxDepth: number = DEFAULT_MAX_PARAMS_DEPTH,
): void {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new IsolationError("ISOLATION_INVALID_JOB", "job params must be a plain object.");
  }
  assertPlainData(params, "$", 0, maxDepth);
  const bytes = Buffer.byteLength(JSON.stringify(params), "utf8");
  if (bytes > maxBytes) {
    throw new IsolationError(
      "ISOLATION_INVALID_JOB",
      `job params exceed ${maxBytes} bytes (${bytes}).`,
    );
  }
  if (validateParams !== undefined) {
    validateParams(params);
  } else if (Object.keys(params).length > 0) {
    throw new IsolationError(
      "ISOLATION_INVALID_JOB",
      "this launcher accepts no params; params must be `{}`.",
    );
  }
}

/** The closed, line-parsed result manifest the sandbox helper prints to stdout. */
export interface SandboxManifest {
  readonly acSid: string | null;
  readonly childPid: number | null;
  readonly childExit: number | null;
  readonly timedOut: boolean;
  readonly memoryLimit: boolean;
  readonly mechanismError: string | null;
  /**
   * FP30-FIX-02: true only when the helper's terminal `MANIFEST_END=1` sentinel was
   * seen as the last non-blank line. A closed, unforgeable manifest must carry it.
   */
  readonly complete: boolean;
  /** FP30-FIX-02: the job's peak committed memory in bytes (additive; `null` if absent). */
  readonly peakJobMemoryBytes: number | null;
  /** FP30-FIX-02: the peak per-process committed memory in bytes (`null` if absent). */
  readonly peakProcessMemoryBytes: number | null;
}

/** The helper's terminal manifest sentinel key (FP30-FIX-02 §6 item 2). */
export const MANIFEST_END_KEY = "MANIFEST_END";

/** Recognized manifest keys; the closed set the helper ownership prints. */
const RECOGNIZED_MANIFEST_KEYS = new Set<string>([
  "AC_SID",
  "CHILD_PID",
  "CHILD_EXIT",
  "TIMED_OUT",
  "MEMORY_LIMIT",
  "MECHANISM_ERROR",
  "PEAK_PROCESS_MEMORY",
  "PEAK_JOB_MEMORY",
  MANIFEST_END_KEY,
]);
const FLAG_MANIFEST_KEYS = new Set<string>(["TIMED_OUT", "MEMORY_LIMIT"]);
const INT_MANIFEST_KEYS = new Set<string>([
  "CHILD_PID",
  "CHILD_EXIT",
  "PEAK_PROCESS_MEMORY",
  "PEAK_JOB_MEMORY",
]);
const STRING_MANIFEST_KEYS = new Set<string>(["AC_SID", "MECHANISM_ERROR"]);

function manifestError(message: string): IsolationError {
  return new IsolationError("ISOLATION_MANIFEST_INVALID", message);
}

/**
 * Parse a canonical non-negative integer (no leading zeros except `0`). Returns
 * `null` for a non-canonical value.
 */
function parseCanonicalNonNegativeInt(value: string): number | null {
  if (value !== "0" && !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Parse the helper's stdout into a closed, unforgeable {@link SandboxManifest}
 * under a byte cap (FP30-FIX-02 §6 item 2).
 *
 * The helper prints `KEY=VALUE` lines and a terminal `MANIFEST_END=1` sentinel as
 * its LAST non-blank line. This parser fails closed with `ISOLATION_MANIFEST_INVALID`
 * on: a byte overrun; empty stdout; a duplicated recognized key (the audit's forged
 * `CHILD_EXIT=0` appended after an honest failing manifest); a `TIMED_OUT` or
 * `MEMORY_LIMIT` value other than `0`/`1`; a recognized key with a non-canonical
 * value; any non-`KEY=VALUE` line; any non-blank line after the sentinel; and a
 * missing sentinel. Unknown `KEY=VALUE` keys are ignored (forward compatibility).
 */
export function parseSandboxManifest(
  stdout: string,
  maxBytes: number = DEFAULT_MAX_MANIFEST_BYTES,
): SandboxManifest {
  if (Buffer.byteLength(stdout, "utf8") > maxBytes) {
    throw manifestError(`sandbox manifest exceeds ${maxBytes} bytes.`);
  }
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) {
    throw manifestError("sandbox manifest stdout is empty.");
  }

  const record: Record<string, string> = {};
  let sawSentinel = false;
  for (const line of lines) {
    if (sawSentinel) {
      throw manifestError(
        `non-blank line follows the ${MANIFEST_END_KEY} sentinel; the child may have written to stdout.`,
      );
    }
    const eq = line.indexOf("=");
    if (eq <= 0) {
      throw manifestError(`unrecognized manifest line ${JSON.stringify(line.slice(0, 64))}.`);
    }
    const key = line.slice(0, eq);
    const value = line.slice(eq + 1);
    if (!RECOGNIZED_MANIFEST_KEYS.has(key)) continue; // forward-compatible unknown key
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      throw manifestError(`duplicated manifest key ${JSON.stringify(key)}.`);
    }
    if (key === MANIFEST_END_KEY) {
      if (value !== "1")
        throw manifestError(`${MANIFEST_END_KEY} must be 1, got ${JSON.stringify(value)}.`);
      record[key] = value;
      sawSentinel = true;
      continue;
    }
    if (FLAG_MANIFEST_KEYS.has(key) && value !== "0" && value !== "1") {
      throw manifestError(`${key} must be 0 or 1, got ${JSON.stringify(value)}.`);
    }
    if (STRING_MANIFEST_KEYS.has(key) && value.length === 0) {
      throw manifestError(`${key} must be a non-empty string.`);
    }
    if (INT_MANIFEST_KEYS.has(key) && parseCanonicalNonNegativeInt(value) === null) {
      throw manifestError(
        `${key} must be a canonical non-negative integer, got ${JSON.stringify(value)}.`,
      );
    }
    record[key] = value;
  }
  if (!sawSentinel) {
    throw manifestError(`missing the terminal ${MANIFEST_END_KEY} sentinel.`);
  }

  return {
    acSid: record["AC_SID"] ?? null,
    childPid:
      record["CHILD_PID"] === undefined ? null : parseCanonicalNonNegativeInt(record["CHILD_PID"]),
    childExit:
      record["CHILD_EXIT"] === undefined
        ? null
        : parseCanonicalNonNegativeInt(record["CHILD_EXIT"]),
    timedOut: record["TIMED_OUT"] === "1",
    memoryLimit: record["MEMORY_LIMIT"] === "1",
    mechanismError: record["MECHANISM_ERROR"] ?? null,
    complete: sawSentinel,
    peakJobMemoryBytes:
      record["PEAK_JOB_MEMORY"] === undefined
        ? null
        : parseCanonicalNonNegativeInt(record["PEAK_JOB_MEMORY"]),
    peakProcessMemoryBytes:
      record["PEAK_PROCESS_MEMORY"] === undefined
        ? null
        : parseCanonicalNonNegativeInt(record["PEAK_PROCESS_MEMORY"]),
  };
}
