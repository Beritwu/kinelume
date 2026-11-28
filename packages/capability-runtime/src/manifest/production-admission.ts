// FP07-capability-effect-seam — production assembly capability admission
// (ACR-FACTORY-FP07-001 §6 item 3; ACR-MF002-16 verification:
// "manifest status field + production assembly may refuse sample").
//
// The manifest is the honest, machine-checkable declaration of each capability
// family's implementation state. A production assembly decides, from that
// declaration, which families it is willing to admit: with `refuseSample` on,
// every `sample` family is refused (excluded and reported) so a sample can never
// be mistaken for a wired, production-meaningful capability.
//
// This module is pure and read-only: it performs no registration, no
// filesystem/environment/network access and no code interpretation. It is a
// production-assembly fact only and is never exposed through a model-visible
// tool or schema.
import type {
  CapabilityImplementationStatus,
  CapabilityManifest,
  CapabilityManifestEntry,
} from "./contract.js";

/** The production assembly policy over capability implementation status. */
export interface ProductionCapabilityPolicy {
  /**
   * When `true`, a family whose `implementationStatus` is `sample` is refused by
   * the assembly. When `false` (the v1 permissive default), every family is
   * admitted and only recorded.
   */
  readonly refuseSample: boolean;
}

/** One capability family the policy refused, with why. */
export interface RefusedCapability {
  readonly id: string;
  readonly implementationStatus: CapabilityImplementationStatus;
  readonly reason: string;
}

/** The outcome of applying a {@link ProductionCapabilityPolicy} to a manifest. */
export interface ProductionCapabilityAdmission {
  /** The families the assembly may use, in manifest order. */
  readonly admitted: readonly CapabilityManifestEntry[];
  /** The families the assembly refuses, with the reason, in manifest order. */
  readonly refused: readonly RefusedCapability[];
}

/**
 * Apply a production capability policy to a manifest.
 *
 * Fail-closed on the declared status: a `sample` family is refused (excluded
 * from `admitted` and reported in `refused`) when `refuseSample` is on, so a
 * production assembly can never silently accept a sample capability. `wired`
 * and `external` families are always admitted.
 */
export function admitProductionCapabilities(
  manifest: CapabilityManifest,
  policy: ProductionCapabilityPolicy,
): ProductionCapabilityAdmission {
  const admitted: CapabilityManifestEntry[] = [];
  const refused: RefusedCapability[] = [];

  for (const entry of manifest.entries) {
    if (policy.refuseSample && entry.implementationStatus === "sample") {
      refused.push({
        id: entry.id,
        implementationStatus: entry.implementationStatus,
        reason: `production policy refuses sample capability "${entry.id}"; it is a contract self-check sample, not a wired capability`,
      });
      continue;
    }
    admitted.push(entry);
  }

  return { admitted, refused };
}
