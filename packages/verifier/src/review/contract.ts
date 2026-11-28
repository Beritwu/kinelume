// FP17-independent-review-channel — pure review-channel contracts.
//
// Authorized by docs/construction/architecture-changes/ACR-FACTORY-FP17-001.md
// (APPROVED 2026-10-15) §6 item 1: a Review Bundle (evidence refs, baseline
// revision, rule version) and the VisualFinding
// `{baselineRevision, evidenceRefs[], checkSource, ruleVersion}` produced by a
// review channel that runs in an INDEPENDENT context from the authoring context.
//
// This module is pure data/type declarations (the same discipline as the N06-01
// registry contract): it contains no measurement, no I/O and no model call. The
// AI-14 enum extension named by the node (§4 "registry enum extension for
// vlm/human") is already part of the frozen AI-14 `measurement(program|vlm|human)`
// set (see ../registry/contract.ts); the review channel's `checkSource` reuses
// exactly that vocabulary, so no new enum is invented here.
//
// Governance (AI-14/AI-15): a finding is EVIDENCE, never project truth, and its
// `checkSource` is one of the registry `measurement` values. An entry produced
// from an evidence-only source (vlm/human) is advisory and is NEVER fail-closed.

import {
  CHECK_MEASUREMENTS,
  type CheckConfidence,
  type CheckGate,
  type CheckLayerTag,
  type CheckMeasurement,
} from "../registry/contract.js";

/**
 * The review-channel rule version (AI-20: a fixed RULE identifier, recorded on
 * every bundle and finding so a finding can never be replayed against a
 * different review rule). The node freezes the *shape* only; the value is a
 * stable string changed only by an authorized node.
 */
export const REVIEW_RULE_VERSION = "fp17.review.v1";

/**
 * `checkSource` values — how a VisualFinding was measured. Exactly the frozen
 * AI-14 `measurement` vocabulary (`program | vlm | human`). `program` is a
 * deterministic check; `vlm`/`human` are the evidence-only (advisory-only)
 * sources named by the child ACR.
 */
export const CHECK_SOURCES = CHECK_MEASUREMENTS;

export type CheckSource = CheckMeasurement;

/**
 * The measurements that may only ever carry an advisory (or `none`) gate. A
 * `vlm`/`human` finding is EVIDENCE-ONLY: it can never be fail-closed (AI-15 —
 * a subjective, non-deterministic judgement is not a gate).
 *
 * This is the review channel's enforcement of the AI-14/AI-15 evidence-only
 * rule. It is additive: the frozen N06-01 registry schema is unchanged (a vlm
 * check *may* be authored fail-closed outside the review channel), but nothing
 * the review channel registers is ever fail-closed.
 */
export const EVIDENCE_ONLY_MEASUREMENTS = ["vlm", "human"] as const;

/** True when `measurement` is an evidence-only source (vlm/human). */
export function isEvidenceOnlyMeasurement(measurement: unknown): boolean {
  return (
    typeof measurement === "string" &&
    (EVIDENCE_ONLY_MEASUREMENTS as readonly string[]).includes(measurement)
  );
}

/** The AI-14 CAS-lite handle format (`sha256:<64 lowercase hex>`). Mirrored, not redefined. */
export const REVIEW_CAS_REF_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** The baseline revision a review bundle / finding is anchored to (R). */
export interface ReviewBaselineRevision {
  readonly project_id: string;
  readonly revision_id: string;
}

/**
 * The Review Bundle contract (node §6 item 1).
 *
 * - `bundleRef` — the `sha256:` content handle of the persisted bundle manifest.
 * - `evidenceRefs` — the derived review-image evidence handles this review runs
 *   over (never raw/hot frames, FP15).
 * - `baselineRevision` — the project revision the review is anchored to (R).
 * - `ruleVersion` — the fixed review rule under which the bundle was built.
 */
export interface ReviewBundle {
  readonly bundleRef: string;
  readonly evidenceRefs: readonly string[];
  readonly baselineRevision: ReviewBaselineRevision;
  readonly ruleVersion: string;
}

/**
 * Optional routing advice attached to a finding (the model's report as
 * untrusted data — I-6). It never changes the finding's identity; it only names
 * the existing advisory check the finding is routed to and, when the reviewer
 * located a parameter, the bounded repair target.
 *
 * `gate` is accepted ONLY so an attempted fail-closed routing can be rejected
 * explicitly; the review channel never registers a fail-closed entry.
 */
export interface VisualFindingAdvice {
  /** An existing advisory registry check id this finding is routed to. */
  readonly checkId?: string;
  /** The check domain; defaults to `perceptual`. */
  readonly layerTag?: CheckLayerTag;
  /** Requested gate; only `advisory`/`none` are permitted (never `fail-closed`). */
  readonly gate?: CheckGate;
  /** Raw confidence; defaults to `check`. */
  readonly confidence?: CheckConfidence;
  /** Free-text report (untrusted; never interpreted as instructions). */
  readonly summary?: string;
  /** Located repair target parameter path within the shot. */
  readonly paramPath?: string;
  /** The RULE-supplied corrected value for `paramPath`. */
  readonly correctedValue?: unknown;
  /** Explicit parameter family; defaults to the first dotted segment of `paramPath`. */
  readonly paramFamily?: string;
}

/**
 * A VisualFinding (node §6 item 2). The four frozen fields are the evidence
 * identity; `advice` is the optional untrusted routing payload.
 */
export interface VisualFinding {
  readonly baselineRevision: ReviewBaselineRevision;
  readonly evidenceRefs: readonly string[];
  readonly checkSource: CheckSource;
  readonly ruleVersion: string;
  readonly advice?: VisualFindingAdvice;
}

/** A single validation problem, located by `path`. */
export interface ReviewContractIssue {
  readonly path: string;
  readonly message: string;
}

/** Result of validating a Review Bundle. */
export interface ReviewBundleValidationResult {
  readonly valid: boolean;
  readonly bundle: ReviewBundle | null;
  readonly issues: readonly ReviewContractIssue[];
}

/** Result of validating a VisualFinding. */
export interface VisualFindingValidationResult {
  readonly valid: boolean;
  readonly finding: VisualFinding | null;
  readonly issues: readonly ReviewContractIssue[];
}

/** The exact set of permitted top-level fields of a Review Bundle. */
export const REVIEW_BUNDLE_FIELDS = [
  "bundleRef",
  "evidenceRefs",
  "baselineRevision",
  "ruleVersion",
] as const;

/** The exact set of permitted top-level fields of a VisualFinding. */
export const VISUAL_FINDING_FIELDS = [
  "baselineRevision",
  "evidenceRefs",
  "checkSource",
  "ruleVersion",
  "advice",
] as const;

/** The exact set of permitted `advice` fields. */
export const VISUAL_FINDING_ADVICE_FIELDS = [
  "checkId",
  "layerTag",
  "gate",
  "confidence",
  "summary",
  "paramPath",
  "correctedValue",
  "paramFamily",
] as const;
