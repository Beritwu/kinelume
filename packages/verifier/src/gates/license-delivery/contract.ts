// FP29-derivative-license-binding — the license/attribution delivery gate
// contracts (ACR-FACTORY-FP29-001 §6 item 4; node document §6/§10).
//
// Sources of truth:
//   - docs/construction/ARCHITECTURE.md §2.4 AI-14 (check-registry entry) and
//     AI-15 (only an unambiguous specification violation is fail-closed; a
//     judgement call is advisory).
//   - ACR-FACTORY-FP29-001 §6 item 4 (exact rule) and the approval condition:
//     the gate applies to EVERY bound asset.
//
// Two registry entries are produced:
//   * `delivery.license` — layer-tag `delivery-container`, measurement `program`,
//     gate `fail-closed`, evidence-ref the set of bound asset hashes. It fails
//     closed on the ONE unambiguous specification violation: an asset bound to
//     the delivered Shot has no non-empty trimmed `license` declaration, or its
//     declaration is a closed "unknown" sentinel (`unknown` / `none` / `n/a`,
//     case-insensitive). It proves a declaration exists; it does NOT prove the
//     declaration is true or legally sufficient.
//   * `delivery.license.use` — the same layer-tag/measurement, gate `advisory`
//     (AI-15): a present license whose suitability for the intended use cannot be
//     established (this gate interprets no license text and never infers
//     permissions) and a missing `attribution` are judgement matters, reported
//     with the asset hash, never blocking.
//
// The gate is PURE program logic: it classifies declared license/attribution
// strings; it never reads a file, spawns a process or infers a license from a
// filename (node §8 forbidden change).
import type { CheckEvidenceRef, CheckGate, CheckRegistryEntry } from "../../registry/index.js";

/** The two license check ids FP29 registers (ACR-FACTORY-FP29-001 §6 item 4). */
export const LICENSE_DELIVERY_CHECK_IDS = ["delivery.license", "delivery.license.use"] as const;
export type LicenseDeliveryCheckId = (typeof LICENSE_DELIVERY_CHECK_IDS)[number];

/** The `layer-tag` every license check carries (AI-14; `13` §9-4). */
export const LICENSE_LAYER_TAG = "delivery-container" as const;

/**
 * The closed "unknown" sentinel set (ACR §6 item 4). A trimmed,
 * case-insensitive match means "no usable declaration" and fails closed.
 */
export const UNKNOWN_LICENSE_SENTINELS = ["unknown", "none", "n/a"] as const;

/** One bound asset's read-only license view (the gate judges nothing else). */
export interface BoundAssetLicenseView {
  /** The `sha256:` content address of the asset bound to the delivered Shot. */
  readonly assetRef: string;
  /** The asset's declared license string, or `null` when none was declared. */
  readonly license: string | null;
  /** The asset's declared attribution string, or `null` when none was declared. */
  readonly attribution: string | null;
}

/** Input to the license delivery gate (ACR §6 item 4). */
export interface LicenseGateInput {
  /** Every asset bound to the delivered Shot(s) by this node. */
  readonly boundAssets: readonly BoundAssetLicenseView[];
}

/** A human-readable diagnostic returned alongside a license check outcome. */
export interface LicenseGateDiagnostic {
  readonly code: string;
  readonly message: string;
}

/** The raw outcome of one license check before it is shaped into a registry entry. */
export interface LicenseCheckOutcome {
  readonly verdict: "pass" | "fail" | "not-applicable";
  readonly confidence: "clean" | "check" | "suspect" | "n/a";
  readonly gate: CheckGate;
  readonly diagnostic: LicenseGateDiagnostic;
}

/** One license check result (mirrors the caption/delivery gate result shape). */
export interface LicenseGateResult {
  readonly checkId: LicenseDeliveryCheckId;
  readonly entry: CheckRegistryEntry;
  readonly verdict: LicenseCheckOutcome["verdict"];
  readonly confidence: LicenseCheckOutcome["confidence"];
  readonly diagnostic: LicenseGateDiagnostic;
}

/** The whole license gate run. `blockedBy` lists only fail-closed failures. */
export interface LicenseGateRun {
  readonly results: readonly LicenseGateResult[];
  readonly entries: readonly CheckRegistryEntry[];
  readonly verdict: "pass" | "fail";
  readonly blockedBy: readonly LicenseDeliveryCheckId[];
}

/** The evidence handle a gate entry points at (re-exported for callers). */
export type LicenseEvidenceRef = CheckEvidenceRef;
