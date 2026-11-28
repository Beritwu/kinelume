// N06-04-intent-manifest-advisory-gating — manifest validation / normalization.
//
// The manifest may arrive from persisted B′ IR data, so it is validated as
// `unknown` rather than trusted on a TypeScript annotation. Validation is
// exhaustive (collects every issue) and fail-closed: a manifest with any issue is
// rejected whole, and `evaluateIntentGating` then emits no decisions (node
// §6/§11.4).
//
// Two rejections are semantic, not structural:
//   - `fail-closed-not-exemptible`: `exemptChecks` names a D1-D11/M8/M11 check.
//     No declaration may cover the N06-02 fail-closed subset (node §6/§8; AI-15).
//   - `unknown-exempt-check`: `exemptChecks` names something that is not a known
//     check id at all (a typo must not silently exempt nothing).
//
// This module is pure: no filesystem/process/network access.

import {
  FAIL_CLOSED_CHECK_IDS,
  KNOWN_ADVISORY_CHECK_IDS,
  type GatingError,
  type IntentAcceptedCheck,
  type IntentHandoff,
  type IntentHold,
  type IntentManifest,
  type IntentManifestValidationResult,
  type IntentTransition,
} from "./contract.js";

const MANIFEST_FIELDS = [
  "holds",
  "transitions",
  "handoffs",
  "stylistic",
  "exemptChecks",
  "acceptedChecks",
] as const;
const HOLD_FIELDS = ["startFrame", "endFrame", "reason"] as const;
const TRANSITION_FIELDS = ["startFrame", "endFrame", "kind"] as const;
const HANDOFF_FIELDS = ["frame", "fromShot", "toShot"] as const;
const ACCEPTED_CHECK_FIELDS = ["checkId", "reviewer", "reason"] as const;

const FAIL_CLOSED_SET: ReadonlySet<string> = new Set(FAIL_CLOSED_CHECK_IDS);
const KNOWN_ADVISORY_SET: ReadonlySet<string> = new Set(KNOWN_ADVISORY_CHECK_IDS);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function rejectUnknownKeys(
  raw: Record<string, unknown>,
  allowed: readonly string[],
  base: string,
  errors: GatingError[],
): void {
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) {
      errors.push({
        code: "manifest-invalid",
        path: `${base}.${key}`,
        message: `${base}.${key} is not a permitted manifest field (allowed: ${allowed.join(", ")})`,
      });
    }
  }
}

function readArray(
  raw: Record<string, unknown>,
  key: string,
  errors: GatingError[],
): unknown[] | null {
  const value = raw[key];
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    errors.push({
      code: "manifest-invalid",
      path: `manifest.${key}`,
      message: `manifest.${key} must be an array when present, got ${JSON.stringify(value)}`,
    });
    return null;
  }
  return value;
}

function validateHold(value: unknown, base: string, errors: GatingError[]): IntentHold | null {
  if (!isPlainObject(value)) {
    errors.push({
      code: "manifest-invalid",
      path: base,
      message: `${base} must be an object of shape { startFrame, endFrame, reason? }`,
    });
    return null;
  }
  rejectUnknownKeys(value, HOLD_FIELDS, base, errors);
  const startFrame = value["startFrame"];
  const endFrame = value["endFrame"];
  let bad = false;
  if (!isNonNegativeInteger(startFrame)) {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.startFrame`,
      message: `${base}.startFrame must be a non-negative integer, got ${JSON.stringify(startFrame)}`,
    });
    bad = true;
  }
  if (!isNonNegativeInteger(endFrame)) {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.endFrame`,
      message: `${base}.endFrame must be a non-negative integer, got ${JSON.stringify(endFrame)}`,
    });
    bad = true;
  }
  if (
    isNonNegativeInteger(startFrame) &&
    isNonNegativeInteger(endFrame) &&
    startFrame > endFrame
  ) {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.startFrame`,
      message: `${base}.startFrame (${startFrame}) must not exceed ${base}.endFrame (${endFrame})`,
    });
    bad = true;
  }
  const reason = value["reason"];
  if (reason !== undefined && typeof reason !== "string") {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.reason`,
      message: `${base}.reason must be a string when present, got ${JSON.stringify(reason)}`,
    });
    bad = true;
  }
  if (bad || !isNonNegativeInteger(startFrame) || !isNonNegativeInteger(endFrame)) {
    return null;
  }
  return reason === undefined
    ? Object.freeze({ startFrame, endFrame })
    : Object.freeze({ startFrame, endFrame, reason: reason as string });
}

function validateTransition(
  value: unknown,
  base: string,
  errors: GatingError[],
): IntentTransition | null {
  if (!isPlainObject(value)) {
    errors.push({
      code: "manifest-invalid",
      path: base,
      message: `${base} must be an object of shape { startFrame, endFrame, kind }`,
    });
    return null;
  }
  rejectUnknownKeys(value, TRANSITION_FIELDS, base, errors);
  const startFrame = value["startFrame"];
  const endFrame = value["endFrame"];
  const kind = value["kind"];
  let bad = false;
  if (!isNonNegativeInteger(startFrame)) {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.startFrame`,
      message: `${base}.startFrame must be a non-negative integer, got ${JSON.stringify(startFrame)}`,
    });
    bad = true;
  }
  if (!isNonNegativeInteger(endFrame)) {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.endFrame`,
      message: `${base}.endFrame must be a non-negative integer, got ${JSON.stringify(endFrame)}`,
    });
    bad = true;
  }
  if (isNonNegativeInteger(startFrame) && isNonNegativeInteger(endFrame) && startFrame > endFrame) {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.startFrame`,
      message: `${base}.startFrame (${startFrame}) must not exceed ${base}.endFrame (${endFrame})`,
    });
    bad = true;
  }
  if (!isNonEmptyString(kind)) {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.kind`,
      message: `${base}.kind must be a non-empty string, got ${JSON.stringify(kind)}`,
    });
    bad = true;
  }
  if (
    bad ||
    !isNonNegativeInteger(startFrame) ||
    !isNonNegativeInteger(endFrame) ||
    !isNonEmptyString(kind)
  ) {
    return null;
  }
  return Object.freeze({ startFrame, endFrame, kind });
}

function validateHandoff(
  value: unknown,
  base: string,
  errors: GatingError[],
): IntentHandoff | null {
  if (!isPlainObject(value)) {
    errors.push({
      code: "manifest-invalid",
      path: base,
      message: `${base} must be an object of shape { frame, fromShot, toShot }`,
    });
    return null;
  }
  rejectUnknownKeys(value, HANDOFF_FIELDS, base, errors);
  const frame = value["frame"];
  const fromShot = value["fromShot"];
  const toShot = value["toShot"];
  let bad = false;
  if (!isNonNegativeInteger(frame)) {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.frame`,
      message: `${base}.frame must be a non-negative integer, got ${JSON.stringify(frame)}`,
    });
    bad = true;
  }
  if (!isNonEmptyString(fromShot)) {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.fromShot`,
      message: `${base}.fromShot must be a non-empty string`,
    });
    bad = true;
  }
  if (!isNonEmptyString(toShot)) {
    errors.push({
      code: "manifest-invalid",
      path: `${base}.toShot`,
      message: `${base}.toShot must be a non-empty string`,
    });
    bad = true;
  }
  if (bad || !isNonNegativeInteger(frame) || !isNonEmptyString(fromShot) || !isNonEmptyString(toShot)) {
    return null;
  }
  return Object.freeze({ frame, fromShot, toShot });
}

function validateStylistic(raw: unknown[], errors: GatingError[]): readonly string[] | null {
  const tags: string[] = [];
  let bad = false;
  raw.forEach((value, index) => {
    if (!isNonEmptyString(value)) {
      errors.push({
        code: "manifest-invalid",
        path: `manifest.stylistic[${index}]`,
        message: `manifest.stylistic[${index}] must be a non-empty string, got ${JSON.stringify(value)}`,
      });
      bad = true;
      return;
    }
    tags.push(value);
  });
  return bad ? null : Object.freeze(tags);
}

/**
 * Validate `manifest.exemptChecks`: each id must be a known advisory check.
 *
 * Naming a fail-closed check (D1-D11/M8/M11) is the node §6/§11.4 rejection:
 * the whole request fails with `fail-closed-not-exemptible`, so a caller cannot
 * quietly widen a safety/spec gate by declaration.
 */
function validateExemptChecks(raw: unknown[], errors: GatingError[]): readonly string[] | null {
  const ids: string[] = [];
  let bad = false;
  raw.forEach((value, index) => {
    const base = `manifest.exemptChecks[${index}]`;
    if (!isNonEmptyString(value)) {
      errors.push({
        code: "manifest-invalid",
        path: base,
        message: `${base} must be a non-empty check id string, got ${JSON.stringify(value)}`,
      });
      bad = true;
      return;
    }
    if (FAIL_CLOSED_SET.has(value)) {
      errors.push({
        code: "fail-closed-not-exemptible",
        path: base,
        message: `${value} is a fail-closed check (D1-D11/M8/M11) and can never be whitelisted; no declaration may cover the N06-02 fail-closed subset`,
      });
      bad = true;
      return;
    }
    if (!KNOWN_ADVISORY_SET.has(value)) {
      errors.push({
        code: "unknown-exempt-check",
        path: base,
        message: `${value} is not a known advisory check id and cannot be whitelisted`,
      });
      bad = true;
      return;
    }
    ids.push(value);
  });
  return bad ? null : Object.freeze(ids);
}

/**
 * Validate `manifest.acceptedChecks`: each entry names a known advisory check
 * and carries a non-empty reviewer and reason (FP12).
 *
 * Naming a fail-closed check (D1-D11/M8/M11) is the same rejection as
 * `exemptChecks`: no declaration may cover the N06-02 fail-closed subset
 * (node §6/§8; AI-15), so a caller cannot widen a safety/spec gate by declaring
 * it "intentionally accepted".
 */
function validateAcceptedChecks(
  raw: unknown[],
  errors: GatingError[],
): readonly IntentAcceptedCheck[] | null {
  const accepted: IntentAcceptedCheck[] = [];
  let bad = false;
  raw.forEach((value, index) => {
    const base = `manifest.acceptedChecks[${index}]`;
    if (!isPlainObject(value)) {
      errors.push({
        code: "manifest-invalid",
        path: base,
        message: `${base} must be an object of shape { checkId, reviewer, reason }`,
      });
      bad = true;
      return;
    }
    rejectUnknownKeys(value, ACCEPTED_CHECK_FIELDS, base, errors);
    const checkId = value["checkId"];
    const reviewer = value["reviewer"];
    const reason = value["reason"];
    if (!isNonEmptyString(checkId)) {
      errors.push({
        code: "manifest-invalid",
        path: `${base}.checkId`,
        message: `${base}.checkId must be a non-empty check id string, got ${JSON.stringify(checkId)}`,
      });
      bad = true;
    } else if (FAIL_CLOSED_SET.has(checkId)) {
      errors.push({
        code: "fail-closed-not-exemptible",
        path: `${base}.checkId`,
        message: `${checkId} is a fail-closed check (D1-D11/M8/M11) and can never be intentionally accepted; no declaration may cover the N06-02 fail-closed subset`,
      });
      bad = true;
    } else if (!KNOWN_ADVISORY_SET.has(checkId)) {
      errors.push({
        code: "unknown-exempt-check",
        path: `${base}.checkId`,
        message: `${checkId} is not a known advisory check id and cannot be intentionally accepted`,
      });
      bad = true;
    }
    if (!isNonEmptyString(reviewer)) {
      errors.push({
        code: "manifest-invalid",
        path: `${base}.reviewer`,
        message: `${base}.reviewer must be a non-empty string, got ${JSON.stringify(reviewer)}`,
      });
      bad = true;
    }
    if (!isNonEmptyString(reason)) {
      errors.push({
        code: "manifest-invalid",
        path: `${base}.reason`,
        message: `${base}.reason must be a non-empty string, got ${JSON.stringify(reason)}`,
      });
      bad = true;
    }
    if (bad) {
      return;
    }
    accepted.push({
      checkId: checkId as string,
      reviewer: reviewer as string,
      reason: reason as string,
    });
  });
  return bad ? null : Object.freeze(accepted);
}

const EMPTY_MANIFEST: IntentManifest = Object.freeze({
  holds: Object.freeze([]),
  transitions: Object.freeze([]),
  handoffs: Object.freeze([]),
  stylistic: Object.freeze([]),
});

/** The canonical empty manifest used when a caller supplies `null`. */
export function emptyIntentManifest(): IntentManifest {
  return EMPTY_MANIFEST;
}

/**
 * Validate and normalize a candidate intent manifest.
 *
 * Collects every issue; returns a frozen normalized manifest only when there are
 * zero issues. An absent `holds`/`transitions`/`handoffs`/`stylistic` array
 * defaults to `[]` (a partially-specified declaration is still valid), but a
 * present non-array value is an error.
 */
export function validateIntentManifest(value: unknown): IntentManifestValidationResult {
  if (!isPlainObject(value)) {
    return {
      valid: false,
      manifest: null,
      errors: Object.freeze([
        {
          code: "manifest-invalid",
          path: "manifest",
          message: "manifest must be a non-null object",
        },
      ]),
    };
  }

  const errors: GatingError[] = [];
  rejectUnknownKeys(value, MANIFEST_FIELDS, "manifest", errors);

  const holdsRaw = readArray(value, "holds", errors);
  const transitionsRaw = readArray(value, "transitions", errors);
  const handoffsRaw = readArray(value, "handoffs", errors);
  const stylisticRaw = readArray(value, "stylistic", errors);
  const exemptRaw = readArray(value, "exemptChecks", errors);
  const acceptedRaw = readArray(value, "acceptedChecks", errors);

  const holds = holdsRaw
    ? holdsRaw
        .map((item, index) => validateHold(item, `manifest.holds[${index}]`, errors))
        .filter((item): item is IntentHold => item !== null)
    : [];
  const transitions = transitionsRaw
    ? transitionsRaw
        .map((item, index) => validateTransition(item, `manifest.transitions[${index}]`, errors))
        .filter((item): item is IntentTransition => item !== null)
    : [];
  const handoffs = handoffsRaw
    ? handoffsRaw
        .map((item, index) => validateHandoff(item, `manifest.handoffs[${index}]`, errors))
        .filter((item): item is IntentHandoff => item !== null)
    : [];
  const stylistic = stylisticRaw ? validateStylistic(stylisticRaw, errors) : [];
  const exemptChecks = exemptRaw ? validateExemptChecks(exemptRaw, errors) : [];
  const acceptedChecks = acceptedRaw ? validateAcceptedChecks(acceptedRaw, errors) : [];

  if (errors.length > 0) {
    return { valid: false, manifest: null, errors: Object.freeze(errors) };
  }

  const normalized: IntentManifest = Object.freeze({
    holds: Object.freeze(holds),
    transitions: Object.freeze(transitions),
    handoffs: Object.freeze(handoffs),
    stylistic: stylistic ?? Object.freeze([]),
    ...(exemptChecks === null || exemptChecks === undefined || exemptChecks.length === 0
      ? {}
      : { exemptChecks }),
    ...(acceptedChecks === null || acceptedChecks === undefined || acceptedChecks.length === 0
      ? {}
      : { acceptedChecks: Object.freeze(acceptedChecks) }),
  });

  return { valid: true, manifest: normalized, errors: Object.freeze([]) };
}
