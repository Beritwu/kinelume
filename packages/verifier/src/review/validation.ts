// FP17-independent-review-channel — runtime validators for the Review Bundle and
// VisualFinding contracts (node §6 items 1-2 / §9).
//
// Pure: no filesystem, network or globals. The input is `unknown` on purpose:
// a bundle or finding may arrive from persisted review output and must never be
// trusted on the strength of a TypeScript annotation. Every issue is collected
// (not just the first) so a caller sees the whole rejection.

import {
  CHECK_CONFIDENCES,
  CHECK_GATES,
  CHECK_LAYER_TAGS,
  CHECK_MEASUREMENTS,
  type CheckConfidence,
  type CheckGate,
  type CheckLayerTag,
  type CheckMeasurement,
} from "../registry/contract.js";
import {
  REVIEW_BUNDLE_FIELDS,
  REVIEW_CAS_REF_PATTERN,
  VISUAL_FINDING_ADVICE_FIELDS,
  VISUAL_FINDING_FIELDS,
  type ReviewBaselineRevision,
  type ReviewBundleValidationResult,
  type ReviewContractIssue,
  type VisualFinding,
  type VisualFindingAdvice,
  type VisualFindingValidationResult,
} from "./contract.js";

const SOURCE_SET: ReadonlySet<string> = new Set(CHECK_MEASUREMENTS);
const LAYER_TAG_SET: ReadonlySet<string> = new Set(CHECK_LAYER_TAGS);
const GATE_SET: ReadonlySet<string> = new Set(CHECK_GATES);
const CONFIDENCE_SET: ReadonlySet<string> = new Set(CHECK_CONFIDENCES);
const BUNDLE_FIELD_SET: ReadonlySet<string> = new Set(REVIEW_BUNDLE_FIELDS);
const FINDING_FIELD_SET: ReadonlySet<string> = new Set(VISUAL_FINDING_FIELDS);
const ADVICE_FIELD_SET: ReadonlySet<string> = new Set(VISUAL_FINDING_ADVICE_FIELDS);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function enumList(values: readonly string[]): string {
  return values.map((value) => `"${value}"`).join(" | ");
}

function validateBaselineRevision(
  raw: unknown,
  base: string,
  issues: ReviewContractIssue[],
): ReviewBaselineRevision | undefined {
  if (!isPlainObject(raw)) {
    issues.push({ path: base, message: `${base} must be an object { project_id, revision_id }` });
    return undefined;
  }
  let bad = false;
  const projectId = raw["project_id"];
  if (!isNonEmptyString(projectId)) {
    issues.push({
      path: `${base}.project_id`,
      message: `${base}.project_id is required and must be a non-empty string`,
    });
    bad = true;
  }
  const revisionId = raw["revision_id"];
  if (!isNonEmptyString(revisionId) || !REVIEW_CAS_REF_PATTERN.test(revisionId)) {
    issues.push({
      path: `${base}.revision_id`,
      message: `${base}.revision_id must be an N02 AI-11 CAS-lite handle "sha256:<64 lowercase hex>", got ${JSON.stringify(revisionId)}`,
    });
    bad = true;
  }
  if (bad || !isNonEmptyString(projectId) || !isNonEmptyString(revisionId)) return undefined;
  return Object.freeze({ project_id: projectId, revision_id: revisionId });
}

function validateEvidenceRefs(
  raw: unknown,
  base: string,
  issues: ReviewContractIssue[],
): readonly string[] | undefined {
  if (!Array.isArray(raw)) {
    issues.push({ path: base, message: `${base} must be an array of CAS handles` });
    return undefined;
  }
  if (raw.length === 0) {
    issues.push({ path: base, message: `${base} must carry at least one evidence handle` });
    return undefined;
  }
  let bad = false;
  const seen = new Set<string>();
  for (const [index, ref] of raw.entries()) {
    if (!isNonEmptyString(ref) || !REVIEW_CAS_REF_PATTERN.test(ref)) {
      issues.push({
        path: `${base}[${index}]`,
        message: `${base}[${index}] must be a CAS handle "sha256:<64 lowercase hex>", got ${JSON.stringify(ref)}`,
      });
      bad = true;
      continue;
    }
    if (seen.has(ref)) {
      issues.push({
        path: `${base}[${index}]`,
        message: `${base}[${index}] duplicates ${JSON.stringify(ref)}`,
      });
      bad = true;
      continue;
    }
    seen.add(ref);
  }
  if (bad) return undefined;
  return Object.freeze([...(raw as readonly string[])]);
}

function rejectUnknownFields(
  raw: Record<string, unknown>,
  permitted: ReadonlySet<string>,
  base: string,
  issues: ReviewContractIssue[],
): void {
  for (const key of Object.keys(raw)) {
    if (!permitted.has(key)) {
      issues.push({
        path: `${base}.${key}`,
        message: `${base}.${key} is not a permitted field (only ${enumList([...permitted])} are allowed)`,
      });
    }
  }
}

function validateAdvice(
  raw: unknown,
  base: string,
  issues: ReviewContractIssue[],
): VisualFindingAdvice | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    issues.push({ path: base, message: `${base} must be an object when present` });
    return undefined;
  }
  rejectUnknownFields(raw, ADVICE_FIELD_SET, base, issues);
  let bad = false;

  const checkId = raw["checkId"];
  if (checkId !== undefined && !isNonEmptyString(checkId)) {
    issues.push({ path: `${base}.checkId`, message: `${base}.checkId must be a non-empty string` });
    bad = true;
  }
  const layerTag = raw["layerTag"];
  if (layerTag !== undefined && (!isNonEmptyString(layerTag) || !LAYER_TAG_SET.has(layerTag))) {
    issues.push({
      path: `${base}.layerTag`,
      message: `${base}.layerTag must be one of ${enumList(CHECK_LAYER_TAGS)}`,
    });
    bad = true;
  }
  const gate = raw["gate"];
  if (gate !== undefined && (!isNonEmptyString(gate) || !GATE_SET.has(gate))) {
    issues.push({ path: `${base}.gate`, message: `${base}.gate must be one of ${enumList(CHECK_GATES)}` });
    bad = true;
  }
  const confidence = raw["confidence"];
  if (
    confidence !== undefined &&
    (!isNonEmptyString(confidence) || !CONFIDENCE_SET.has(confidence))
  ) {
    issues.push({
      path: `${base}.confidence`,
      message: `${base}.confidence must be one of ${enumList(CHECK_CONFIDENCES)}`,
    });
    bad = true;
  }
  const summary = raw["summary"];
  if (summary !== undefined && typeof summary !== "string") {
    issues.push({ path: `${base}.summary`, message: `${base}.summary must be a string` });
    bad = true;
  }
  const paramPath = raw["paramPath"];
  if (paramPath !== undefined && !isNonEmptyString(paramPath)) {
    issues.push({ path: `${base}.paramPath`, message: `${base}.paramPath must be a non-empty string` });
    bad = true;
  }
  const paramFamily = raw["paramFamily"];
  if (paramFamily !== undefined && !isNonEmptyString(paramFamily)) {
    issues.push({
      path: `${base}.paramFamily`,
      message: `${base}.paramFamily must be a non-empty string`,
    });
    bad = true;
  }

  if (bad) return undefined;

  const advice: Record<string, unknown> = {};
  if (checkId !== undefined) advice["checkId"] = checkId;
  if (layerTag !== undefined) advice["layerTag"] = layerTag as CheckLayerTag;
  if (gate !== undefined) advice["gate"] = gate as CheckGate;
  if (confidence !== undefined) advice["confidence"] = confidence as CheckConfidence;
  if (summary !== undefined) advice["summary"] = summary;
  if (paramPath !== undefined) advice["paramPath"] = paramPath;
  if ("correctedValue" in raw) advice["correctedValue"] = raw["correctedValue"];
  if (paramFamily !== undefined) advice["paramFamily"] = paramFamily;
  return Object.freeze(advice as VisualFindingAdvice);
}

/** Validate a candidate Review Bundle. Collects every issue. */
export function validateReviewBundle(value: unknown): ReviewBundleValidationResult {
  if (!isPlainObject(value)) {
    return {
      valid: false,
      bundle: null,
      issues: Object.freeze([{ path: "bundle", message: "bundle must be a non-null object" }]),
    };
  }
  const issues: ReviewContractIssue[] = [];
  rejectUnknownFields(value, BUNDLE_FIELD_SET, "bundle", issues);

  const bundleRef = value["bundleRef"];
  if (!isNonEmptyString(bundleRef) || !REVIEW_CAS_REF_PATTERN.test(bundleRef)) {
    issues.push({
      path: "bundle.bundleRef",
      message: `bundle.bundleRef must be a CAS handle "sha256:<64 lowercase hex>"`,
    });
  }
  const evidenceRefs = validateEvidenceRefs(value["evidenceRefs"], "bundle.evidenceRefs", issues);
  const baselineRevision = validateBaselineRevision(
    value["baselineRevision"],
    "bundle.baselineRevision",
    issues,
  );
  const ruleVersion = value["ruleVersion"];
  if (!isNonEmptyString(ruleVersion)) {
    issues.push({
      path: "bundle.ruleVersion",
      message: "bundle.ruleVersion is required and must be a non-empty string",
    });
  }

  if (
    issues.length > 0 ||
    !isNonEmptyString(bundleRef) ||
    evidenceRefs === undefined ||
    baselineRevision === undefined ||
    !isNonEmptyString(ruleVersion)
  ) {
    return { valid: false, bundle: null, issues: Object.freeze(issues) };
  }

  return {
    valid: true,
    bundle: Object.freeze({
      bundleRef,
      evidenceRefs,
      baselineRevision,
      ruleVersion,
    }),
    issues: Object.freeze([]),
  };
}

/** Validate a candidate VisualFinding. Collects every issue. */
export function validateVisualFinding(value: unknown): VisualFindingValidationResult {
  if (!isPlainObject(value)) {
    return {
      valid: false,
      finding: null,
      issues: Object.freeze([{ path: "finding", message: "finding must be a non-null object" }]),
    };
  }
  const issues: ReviewContractIssue[] = [];
  rejectUnknownFields(value, FINDING_FIELD_SET, "finding", issues);

  const baselineRevision = validateBaselineRevision(
    value["baselineRevision"],
    "finding.baselineRevision",
    issues,
  );
  const evidenceRefs = validateEvidenceRefs(value["evidenceRefs"], "finding.evidenceRefs", issues);

  const checkSource = value["checkSource"];
  if (!isNonEmptyString(checkSource) || !SOURCE_SET.has(checkSource)) {
    issues.push({
      path: "finding.checkSource",
      message: `finding.checkSource must be one of ${enumList(CHECK_MEASUREMENTS)}, got ${JSON.stringify(checkSource)}`,
    });
  }
  const ruleVersion = value["ruleVersion"];
  if (!isNonEmptyString(ruleVersion)) {
    issues.push({
      path: "finding.ruleVersion",
      message: "finding.ruleVersion is required and must be a non-empty string",
    });
  }
  const advice = validateAdvice(value["advice"], "finding.advice", issues);

  if (
    issues.length > 0 ||
    baselineRevision === undefined ||
    evidenceRefs === undefined ||
    !isNonEmptyString(checkSource) ||
    !isNonEmptyString(ruleVersion)
  ) {
    return { valid: false, finding: null, issues: Object.freeze(issues) };
  }

  const finding: VisualFinding = {
    baselineRevision,
    evidenceRefs,
    checkSource: checkSource as CheckMeasurement,
    ruleVersion,
    ...(advice !== undefined ? { advice } : {}),
  };
  return { valid: true, finding: Object.freeze(finding), issues: Object.freeze([]) };
}
