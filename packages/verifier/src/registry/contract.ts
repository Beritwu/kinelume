// N06-01-verifier-check-registry-schema — Check Registry entry contract.
//
// Frozen field set from docs/construction/ARCHITECTURE.md §2.4 AI-14:
//   `{id, layer-tag, measurement(program|vlm|human),
//     gate(fail-closed|advisory|none),
//     confidence(clean|check|suspect|n/a), evidence-ref}`
// and the structural rule `clean ≠ approval`.
//
// `layer-tag` carries the four check domains named by
// docs/research/motion-mcp-arch-review/13-verifier-evaluation.md §2.1 (with the
// §9-4 rename of the first layer to Delivery/Container QA). The tags are check
// domains, not runtime stage axes; this node declares the vocabulary only and
// implements no per-layer measurement (those belong to N06-02/N06-03).
//
// This module is pure data/type declarations. It contains no measurement logic.

/** `layer-tag` values — the four check domains (AI-14; `13` §2.1/§9-4). */
export const CHECK_LAYER_TAGS = ["delivery-container", "motion", "perceptual", "semantic"] as const;

export type CheckLayerTag = (typeof CHECK_LAYER_TAGS)[number];

/** `measurement` values — how the check is measured (AI-14; `13` §4). */
export const CHECK_MEASUREMENTS = ["program", "vlm", "human"] as const;

export type CheckMeasurement = (typeof CHECK_MEASUREMENTS)[number];

/**
 * `gate` values — the gate strength of a check (AI-14; `ARCHITECTURE.md` §2.4
 * AI-15).
 *
 * `fail-closed` means the check must be able to block the pipeline
 * synchronously; it is never available to `human` measurement (see
 * {@link CheckRegistryEntry}).
 */
export const CHECK_GATES = ["fail-closed", "advisory", "none"] as const;

export type CheckGate = (typeof CHECK_GATES)[number];

/** `confidence` values — the raw outcome of a check (AI-14). */
export const CHECK_CONFIDENCES = ["clean", "check", "suspect", "n/a"] as const;

export type CheckConfidence = (typeof CHECK_CONFIDENCES)[number];

/**
 * The frozen meaning of `confidence = "clean"`.
 *
 * AI-14 requires `clean ≠ approval`. `clean` states only that this one check
 * found no anomaly; it is NOT a release approval and MUST NOT be read as one.
 * The registry deliberately exposes the raw `confidence` value and no derived
 * `approved`/`passed` boolean, so every consumer must interpret the value in
 * its own business context (N06-01 §6/§8, `13` §4-5).
 */
export const CLEAN_CONFIDENCE_SEMANTICS =
  "confidence=clean means this check found no anomaly; it is NOT approval to ship. " +
  "The registry exposes the raw confidence value only and provides no approved/passed field.";

/**
 * Structured evidence reference (AI-14 `evidence-ref`; node §9).
 *
 * `casRef` is an N02 AI-11 CAS-lite content-addressed handle
 * (`sha256:<64 lowercase hex>`), pointing at a source asset / renderer native
 * document / capability-params object, or at an N05 content-addressed
 * provenance/export artifact. No new addressing scheme is invented here; no
 * inline binary is permitted (the reference is a handle, not a container).
 */
export interface CheckEvidenceRef {
  readonly casRef: string;
  readonly note?: string;
}

/**
 * One check-registry entry — the six frozen AI-14 fields.
 *
 * Field names are kebab-case exactly as frozen by AI-14 (`layer-tag`,
 * `evidence-ref`). The type intentionally declares no `approved`, `passed`, or
 * similar derived field: `clean ≠ approval`.
 */
export interface CheckRegistryEntry {
  /** Stable identifier (e.g. `D1`, `M9`, `P11`); its meaning never changes. */
  readonly id: string;
  readonly "layer-tag": CheckLayerTag;
  readonly measurement: CheckMeasurement;
  readonly gate: CheckGate;
  readonly confidence: CheckConfidence;
  readonly "evidence-ref": CheckEvidenceRef;
}

/** Query filter (node §9): each field is optional; filters combine with AND. */
export interface CheckRegistryQuery {
  readonly layerTag?: CheckLayerTag;
  readonly gate?: CheckGate;
  readonly confidence?: CheckConfidence;
}

/** A single validation/registration problem, located by `path`. */
export interface CheckRegistryIssue {
  readonly path: string;
  readonly message: string;
}

/** Result of validating one candidate entry. */
export interface CheckValidationResult {
  readonly valid: boolean;
  /** The frozen normalized entry, or `null` when invalid. */
  readonly entry: CheckRegistryEntry | null;
  readonly issues: readonly CheckRegistryIssue[];
}

/** Result of a fail-closed batch registration. */
export interface CheckRegistrationResult {
  readonly valid: boolean;
  readonly registered: readonly CheckRegistryEntry[];
  readonly issues: readonly CheckRegistryIssue[];
}

/** The exact set of permitted top-level fields (AI-14). */
export const CHECK_ENTRY_FIELDS = [
  "id",
  "layer-tag",
  "measurement",
  "gate",
  "confidence",
  "evidence-ref",
] as const;

/** The exact set of permitted `evidence-ref` fields (node §9). */
export const CHECK_EVIDENCE_REF_FIELDS = ["casRef", "note"] as const;
