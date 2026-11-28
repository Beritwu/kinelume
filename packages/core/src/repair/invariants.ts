// N07-01-repair-invariant-contract — the six unconditional Repair invariants.
//
// Sources of truth:
//   - docs/construction/ARCHITECTURE.md §2.4 AI-16: "Repair 六条无条件不变量：
//     base revision / predicted diff / rollback / bounded / max iterations /
//     shot-local；默认 proposal，仅 Deterministic 层驱动窄自动快车道。"
//   - docs/research/motion-mcp-arch-review/14-repair-safety.md §2.1~§2.7
//     (per-mechanism definitions) and §5 R1/R3/R4/R5/R6/R7 (the frozen
//     invariants). §2.8 summarizes which of the seven mechanisms are
//     unconditional: §2.6 human acceptance is explicitly conditional ("否"),
//     so it is NOT one of the six declared here.
//   - docs/construction/N07-repair/N07-01-repair-invariant-contract.md §6/§9.
//
// This module is PURE DECLARATIONS. It contains no proposal generation, no
// execution, no rollback and no loop logic (those are N07-02/N07-03/N07-04).
// It fixes only the shared type/constant vocabulary. The runtime enforcement
// lives in ./validation.ts; the language-neutral JSON Schema mirror lives in
// ./schema.ts (ARCHITECTURE.md §2.2 AI-05).

/**
 * The six unconditional Repair invariants (AI-16), keyed by their contract
 * field names and listed in AI-16's order. This is the frozen identifier set
 * carried by {@link import("./validation.js").RepairInvariantViolationError}.
 */
export const REPAIR_INVARIANT_KEYS = [
  "base_revision",
  "predicted_diff",
  "rollback_point",
  "bounded",
  "iteration_policy",
  "shot_scope",
] as const;

/** One member of {@link REPAIR_INVARIANT_KEYS}. */
export type RepairInvariantKey = (typeof REPAIR_INVARIANT_KEYS)[number];

/** Runtime membership test for {@link RepairInvariantKey}. */
export function isRepairInvariantKey(value: unknown): value is RepairInvariantKey {
  return typeof value === "string" && (REPAIR_INVARIANT_KEYS as readonly string[]).includes(value);
}

/**
 * `base_revision` — the exact project revision a repair is applied on top of
 * (14 §2.1 / R1). The handle is deliberately NOT a full N02-03 `RevisionRecord`
 * (that carries the whole snapshot); it is the lightweight `(project, revision)`
 * reference, where `revision_id` is N02-03's content-addressed
 * `RevisionRecord.revisionId`.
 *
 * Invariant (R1): a repair MUST declare its `base_revision`; Core compares it
 * against the current revision with compare-and-swap semantics and rejects a
 * stale base with an explicit error rather than silently overwriting it.
 */
export interface BaseRevisionRef {
  readonly project_id: string;
  /** N02-03 `RevisionRecord.revisionId`, i.e. `sha256:<64 lowercase hex>`. */
  readonly revision_id: string;
}

/**
 * `confidence` values accepted in a {@link PredictedVerifierDelta}, mirrored
 * verbatim from N06-01's AI-14 check-registry `confidence` domain
 * (`clean | check | suspect | n/a`; `packages/verifier/src/registry/contract.ts`
 * `CHECK_CONFIDENCES`). No new vocabulary is invented; `clean ≠ approval` still
 * holds (AI-14).
 */
export const REPAIR_CONFIDENCES = ["clean", "check", "suspect", "n/a"] as const;

/** One member of {@link REPAIR_CONFIDENCES}. */
export type RepairConfidence = (typeof REPAIR_CONFIDENCES)[number];

/**
 * The predicted effect of one repair step on one N06 AI-14 registry check.
 *
 * `check_id` references `CheckRegistryEntry.id`; `expected_confidence_after`
 * is the confidence the author predicts for that check once the repair lands.
 * This is the AI-14 shape quoted by node §6.1, not a new schema.
 */
export interface PredictedVerifierDelta {
  /** N06 AI-14 check-registry id (e.g. `D1`, `M9`). */
  readonly check_id: string;
  readonly expected_confidence_after: RepairConfidence;
}

/**
 * `predicted_diff` — one structured, parameter-level change in a proposal
 * (14 §2.2 / R7). `old_value`/`new_value` are opaque JSON values: this node
 * declares the diff envelope only and implements no diff computation and no
 * `eval`/`exec` of any value (node §8, I-9).
 */
export interface PredictedDiffEntry {
  readonly shot_id: string;
  /** Dotted parameter path within the shot, e.g. `time.durationInFrames`. */
  readonly param_path: string;
  readonly old_value: unknown;
  readonly new_value: unknown;
  readonly predicted_verifier_delta?: PredictedVerifierDelta;
}

/**
 * `rollback` — the solid rollback point frozen before a repair is applied
 * (14 §2.3 / R3).
 *
 * Invariant (R3): the project pointer MUST remain on the old revision when a
 * repair is rejected or fails. `revision_handle` therefore names the OLD
 * revision the project returns to, and `created_at` is an ISO-8601 timestamp.
 */
export interface RollbackPoint {
  readonly revision_handle: BaseRevisionRef;
  /** ISO-8601 date-time, e.g. `2026-10-06T00:00:00.000Z`. */
  readonly created_at: string;
}

/**
 * `bounded` — the explicit upper bound on what one repair may touch
 * (14 §2.4 / R4): allowed shot ids, parameter families and writable files.
 *
 * Invariant (R4): an actual diff that leaves this whitelist is refused or
 * escalated to a proposal; it is never applied silently.
 */
export interface BoundedWhitelist {
  readonly shot_ids: readonly string[];
  readonly param_families: readonly string[];
  readonly writable_files: readonly string[];
}

/**
 * The fixed default for `max_iterations` (14 §5-R6, §2.5).
 *
 * `2` is explicitly an `UNVERIFIED-ESTIMATE` in `14-repair-safety.md` §2.5/§5
 * ("建议初值 `max_iterations = 2`... UNVERIFIED-ESTIMATE，待 POC 标定"). It is a
 * frozen RULE here (AI-20): this node MUST NOT raise or lower it without a
 * comment; POC calibration is a later, separately-authorized change.
 */
export const REPAIR_MAX_ITERATIONS_DEFAULT = 2;

/**
 * The fixed hard ceiling for `max_iterations` (AI-20, node §8).
 *
 * Node §8 forbids making `max_iterations` a runtime-overridable knob: the
 * default AND the upper bound must be fixed RULE values. Because
 * {@link REPAIR_MAX_ITERATIONS_DEFAULT} is still `UNVERIFIED-ESTIMATE`, the
 * ceiling is frozen to that same value: a caller may request fewer iterations
 * but may not raise the loop bound until POC calibration. Validation rejects
 * any value above this ceiling.
 */
export const REPAIR_MAX_ITERATIONS_CEILING = 2;

/**
 * `max_iterations` — the repair-loop bound plus no-progress detection
 * (14 §2.5 / R6). `no_progress_detection` is fixed to `true`: R6 makes early
 * termination on `diff` overlap / non-improving metrics part of the invariant,
 * not an optional extra.
 */
export interface MaxIterationsPolicy {
  readonly max_iterations: number;
  readonly no_progress_detection: boolean;
}

/**
 * The frozen default iteration policy (`max_iterations = 2`, detection on).
 * Downstream nodes (N07-04 in particular) MUST take their loop bound from
 * {@link MaxIterationsPolicy} rather than hardcoding a number (node §9).
 */
export const DEFAULT_REPAIR_ITERATION_POLICY: MaxIterationsPolicy = Object.freeze({
  max_iterations: REPAIR_MAX_ITERATIONS_DEFAULT,
  no_progress_detection: true,
});

/**
 * `shot-local` — the default repair scope (14 §2.7 / R5).
 *
 * `"single-shot"` is the mandatory default. `"cross-shot"` is a recognised
 * value but MUST carry an explicit upgrade path
 * ({@link CrossShotUpgradePath}); without one, validation fails with the
 * distinguishable identifier `"cross-shot-without-upgrade"`.
 */
export const SHOT_SCOPES = ["single-shot", "cross-shot"] as const;

/** One member of {@link SHOT_SCOPES}. */
export type ShotScope = (typeof SHOT_SCOPES)[number];

/** The mandatory default repair scope (R5): a single shot. */
export const DEFAULT_SHOT_SCOPE: ShotScope = "single-shot";

/**
 * The explicit upgrade path a `"cross-shot"` scope must declare (14 §2.7,
 * with the human-acceptance trigger of §2.6 / R9(a) and the escalation rule of
 * §2.4/R4).
 *
 * It is intentionally a marker, not an algorithm: this node declares that a
 * cross-shot repair has left the default bounded/shot-local envelope and needs
 * a human decision; it implements no propagation and no acceptance flow
 * (node §8; those are N07-03/N08).
 */
export interface CrossShotUpgradePath {
  /** Why the repair must cross the single-shot default boundary. */
  readonly reason: string;
  /** R9(a): crossing the default envelope forces human acceptance. */
  readonly human_acceptance_required: true;
}

/**
 * The aggregate shared contract (node §9), the single input/output base type
 * for N07-02/N07-03/N07-04.
 *
 * The six required fields are the six AI-16 invariants. `cross_shot_upgrade` is
 * NOT a seventh invariant: it is the escalation marker belonging to the
 * `shot_scope` (shot-local) invariant and is required iff `shot_scope` is
 * `"cross-shot"`.
 */
export interface RepairInvariantContract {
  readonly base_revision: BaseRevisionRef;
  readonly predicted_diff: readonly PredictedDiffEntry[];
  readonly rollback_point: RollbackPoint;
  readonly bounded: BoundedWhitelist;
  readonly iteration_policy: MaxIterationsPolicy;
  readonly shot_scope: ShotScope;
  /** Required iff `shot_scope === "cross-shot"` (R5 upgrade path). */
  readonly cross_shot_upgrade?: CrossShotUpgradePath;
}
