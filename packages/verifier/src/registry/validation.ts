// N06-01-verifier-check-registry-schema — runtime validator for a check entry.
//
// Enforces the AI-14 frozen shape at runtime. The parameter is `unknown` on
// purpose: registration may receive persisted/build-time data, which must not be
// trusted on the strength of a TypeScript annotation.
//
// Two structural guarantees:
//   1. `gate=fail-closed` with `measurement=human` is rejected — human
//      adjudication is asynchronous and cannot synchronously block a release
//      pipeline (N06-01 §6); that semantic belongs to the N07 Repair proposal
//      flow, not a Verifier gate.
//   2. No `approved`/`passed` field can be expressed. The top level accepts
//      exactly the six AI-14 fields (`additionalProperties: false` mirrored),
//      so a derived approval boolean is a validation failure, not a silent
//      extra. `confidence` is returned raw; `clean ≠ approval`.
//
// This validator is pure: it touches no filesystem, network or globals.

import {
  CHECK_CONFIDENCES,
  CHECK_ENTRY_FIELDS,
  CHECK_EVIDENCE_REF_FIELDS,
  CHECK_GATES,
  CHECK_LAYER_TAGS,
  CHECK_MEASUREMENTS,
} from "./contract.js";
import type {
  CheckConfidence,
  CheckEvidenceRef,
  CheckGate,
  CheckLayerTag,
  CheckMeasurement,
  CheckRegistryIssue,
  CheckValidationResult,
} from "./contract.js";

/**
 * N02 AI-11 CAS-lite handle format, mirrored verbatim from
 * `packages/project-store/src/cas/hash.ts` (`CAS_HASH_PATTERN`). No new
 * addressing scheme is invented; the format is frozen by N02-04.
 */
export const CAS_REF_PATTERN = /^sha256:[0-9a-f]{64}$/;

const LAYER_TAG_SET: ReadonlySet<string> = new Set(CHECK_LAYER_TAGS);
const MEASUREMENT_SET: ReadonlySet<string> = new Set(CHECK_MEASUREMENTS);
const GATE_SET: ReadonlySet<string> = new Set(CHECK_GATES);
const CONFIDENCE_SET: ReadonlySet<string> = new Set(CHECK_CONFIDENCES);
const ENTRY_FIELD_SET: ReadonlySet<string> = new Set(CHECK_ENTRY_FIELDS);
const EVIDENCE_FIELD_SET: ReadonlySet<string> = new Set(CHECK_EVIDENCE_REF_FIELDS);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function enumList(values: readonly string[]): string {
  return values.map((value) => `"${value}"`).join(" | ");
}

/** Validate the structured `evidence-ref` object under `base`. */
function validateEvidenceRef(
  raw: unknown,
  base: string,
  issues: CheckRegistryIssue[],
): CheckEvidenceRef | undefined {
  if (!isPlainObject(raw)) {
    issues.push({
      path: base,
      message: `${base} must be a non-null object of shape { casRef, note? }`,
    });
    return undefined;
  }

  let bad = false;

  for (const key of Object.keys(raw)) {
    if (!EVIDENCE_FIELD_SET.has(key)) {
      issues.push({
        path: `${base}.${key}`,
        message: `${base}.${key} is not a permitted evidence-ref field (only ${enumList(CHECK_EVIDENCE_REF_FIELDS)} are allowed)`,
      });
      bad = true;
    }
  }

  const casRef = raw["casRef"];
  if (!isNonEmptyString(casRef) || !CAS_REF_PATTERN.test(casRef)) {
    issues.push({
      path: `${base}.casRef`,
      message: `${base}.casRef must be an N02 AI-11 CAS-lite handle matching "sha256:<64 lowercase hex>", got ${JSON.stringify(casRef)}`,
    });
    bad = true;
  }

  const note = raw["note"];
  if (note !== undefined && typeof note !== "string") {
    issues.push({
      path: `${base}.note`,
      message: `${base}.note must be a string when present, got ${JSON.stringify(note)}`,
    });
    bad = true;
  }

  if (bad || !isNonEmptyString(casRef)) {
    return undefined;
  }

  return note === undefined
    ? Object.freeze({ casRef })
    : Object.freeze({ casRef, note: note as string });
}

/**
 * Validate one candidate check entry.
 *
 * Collects every issue (not just the first). Returns a frozen normalized entry
 * only when there are zero issues; otherwise `{ valid: false, entry: null }`.
 */
export function validateCheckRegistryEntry(value: unknown): CheckValidationResult {
  if (!isPlainObject(value)) {
    return {
      valid: false,
      entry: null,
      issues: Object.freeze([{ path: "entry", message: "entry must be a non-null object" }]),
    };
  }

  const issues: CheckRegistryIssue[] = [];

  // Strict field set — this is what makes `clean ≠ approval` structural: an
  // `approved`/`passed` key is rejected rather than carried along.
  for (const key of Object.keys(value)) {
    if (!ENTRY_FIELD_SET.has(key)) {
      issues.push({
        path: `entry.${key}`,
        message: `entry.${key} is not a permitted field; the AI-14 entry has exactly ${enumList(CHECK_ENTRY_FIELDS)} and no derived approved/passed field`,
      });
    }
  }

  const id = value["id"];
  if (!isNonEmptyString(id)) {
    issues.push({
      path: "entry.id",
      message: "entry.id is required and must be a non-empty string",
    });
  }

  const layerTag = value["layer-tag"];
  if (!isNonEmptyString(layerTag) || !LAYER_TAG_SET.has(layerTag)) {
    issues.push({
      path: "entry.layer-tag",
      message: `entry.layer-tag must be one of ${enumList(CHECK_LAYER_TAGS)}, got ${JSON.stringify(layerTag)}`,
    });
  }

  const measurement = value["measurement"];
  if (!isNonEmptyString(measurement) || !MEASUREMENT_SET.has(measurement)) {
    issues.push({
      path: "entry.measurement",
      message: `entry.measurement must be one of ${enumList(CHECK_MEASUREMENTS)}, got ${JSON.stringify(measurement)}`,
    });
  }

  const gate = value["gate"];
  if (!isNonEmptyString(gate) || !GATE_SET.has(gate)) {
    issues.push({
      path: "entry.gate",
      message: `entry.gate must be one of ${enumList(CHECK_GATES)}, got ${JSON.stringify(gate)}`,
    });
  }

  const confidence = value["confidence"];
  if (!isNonEmptyString(confidence) || !CONFIDENCE_SET.has(confidence)) {
    issues.push({
      path: "entry.confidence",
      message: `entry.confidence must be one of ${enumList(CHECK_CONFIDENCES)}, got ${JSON.stringify(confidence)}`,
    });
  }

  const evidenceRef = validateEvidenceRef(value["evidence-ref"], "entry.evidence-ref", issues);

  // Illegal combination: human adjudication cannot synchronously block the
  // pipeline, so it must not be fail-closed (N06-01 §6).
  if (gate === "fail-closed" && measurement === "human") {
    issues.push({
      path: "entry.gate",
      message:
        'entry.gate must not be "fail-closed" when entry.measurement is "human": human adjudication is asynchronous and cannot synchronously block the release pipeline; such a semantic belongs to the N07 Repair proposal flow, not a Verifier gate',
    });
  }

  if (
    issues.length > 0 ||
    !isNonEmptyString(id) ||
    !isNonEmptyString(layerTag) ||
    !isNonEmptyString(measurement) ||
    !isNonEmptyString(gate) ||
    !isNonEmptyString(confidence) ||
    evidenceRef === undefined
  ) {
    return { valid: false, entry: null, issues: Object.freeze(issues) };
  }

  return {
    valid: true,
    entry: Object.freeze({
      id,
      "layer-tag": layerTag as CheckLayerTag,
      measurement: measurement as CheckMeasurement,
      gate: gate as CheckGate,
      confidence: confidence as CheckConfidence,
      "evidence-ref": evidenceRef,
    }),
    issues: Object.freeze([]),
  };
}
