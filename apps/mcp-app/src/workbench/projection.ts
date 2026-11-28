// FP18-mcp-app-workbench-ui + ACR-MCP-APP-A4 — the read-only Workbench & Director projection.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP18-mcp-app-workbench-ui.md §6 and §9.
//   - docs/construction/architecture-changes/ACR-FACTORY-FP18-001.md §6 items 1–4.
//   - docs/construction/architecture-changes/ACR-MCP-APP-A4.md §6 item 3.
//   - docs/construction/ARCHITECTURE.md §2.1 `AI-02` and `AI-03`.
//
// Pure data + fail-closed guards: every field is a read-only snapshot derived from
// Core at read time; none is authoritative on the View side, and unknown or
// external-network fields are rejected (`AI-02`, `I-6`).

import { isExternalNetworkReference } from "../view/escape.js";

/** A read-only projection of the Core runtime status (never a Core write). */
export interface WorkbenchStatusProjection {
  readonly projectId: string;
  /** The canonical head revision the projection was read at (Core truth). */
  readonly headRevisionId: string;
  readonly revisionCount: number;
  readonly shotCount: number;
  /** Number of tool descriptors on the enforced model-visible surface (always 9). */
  readonly toolCount: number;
  readonly adapterCount: number;
  readonly previewAvailable: boolean;
}

/** Read-only snapshot of one capability invocation attached to a Shot. */
export interface WorkbenchShotCapabilityProjection {
  readonly capabilityId: string;
  readonly version: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** A read-only projection of one Shot (Core `listShots` output). */
export interface WorkbenchShotProjection {
  readonly id: string;
  /** UI display label. Untrusted: escaped before rendering. */
  readonly label: string;
  readonly order: number;
  readonly startFrame: number;
  readonly durationFrames: number;
  readonly rendererId: string;
  readonly capabilityCount: number;
  /** Optional capability summary for the Director Inspector (`ACR-MCP-APP-A4`). */
  readonly capabilities?: readonly WorkbenchShotCapabilityProjection[];
  /** Optional applied Style Pack id (`sp-*`) inferred or stamped in metadata. */
  readonly stylePackId?: string | null;
  /** Availability status of `stylePackId` (`"missing-pack"` triggers safe fallback badge). */
  readonly stylePackStatus?: "available" | "missing-pack" | null;
}

/** A read-only projection of one persisted evidence entry (FP14 `evidence_entries`). */
export interface WorkbenchEvidenceProjection {
  readonly ref: string;
  readonly kind: string;
  readonly referenceEligible: boolean;
  readonly revisionId: string;
  readonly shotId: string | null;
  readonly frameIndex: number;
  readonly createdAt: string;
}

/** A read-only projection of one Verifier check-registry finding (AI-14, advisory included). */
export interface WorkbenchFindingProjection {
  readonly id: string;
  readonly layerTag: string;
  readonly measurement: string;
  readonly gate: string;
  readonly confidence: string;
  /** Untrusted note/reference. Escaped before rendering. */
  readonly evidenceRef: string;
}

/** A read-only projection of the latest preview session frame (FP16), hash only (AI-18). */
export interface WorkbenchPreviewProjection {
  readonly sessionId: string;
  readonly revisionId: string;
  /** The first frame's content hash (`sha256:<hex>`); never raw frame bytes (AI-18). */
  readonly frameContentHash: string;
  readonly frameCount: number;
  readonly referenceEligible: false;
}

/** A bounded UI control descriptor surfaced from `@motion/core/style-pack`. */
export interface WorkbenchStylePackControlProjection {
  readonly id: string;
  readonly label: string;
  readonly kind: "slider" | "select" | "color" | "toggle" | "text";
  readonly capabilityId: string;
  readonly paramName: string;
  readonly defaultValue: number | string | boolean;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly string[];
}

/** Read-only summary of one certified Style Pack (`ACR-PACK-SCHEMA-002`). */
export interface WorkbenchStylePackProjection {
  readonly id: string;
  readonly version: string;
  readonly title: string;
  readonly summary: string;
  readonly tier: "community" | "pro";
  readonly tags: readonly string[];
  readonly palette: {
    readonly background: string;
    readonly surface: string;
    readonly primary: string;
    readonly secondary: string;
    readonly accent: string;
    readonly text: string;
  };
  readonly recommendedCapabilities: readonly string[];
  readonly controls: readonly WorkbenchStylePackControlProjection[];
  readonly previewFrames: readonly string[];
}

/** Read-only revision lineage entry for the Director Revision Switcher (`F6`). */
export interface WorkbenchRevisionSummary {
  readonly revisionId: string;
  readonly parentRevisionId: string | null;
  readonly createdAt: string;
}

/**
 * The complete read-only Workbench projection the View renders from. It is a
 * snapshot of Core, replaced wholesale on every refresh; it is never persisted,
 * versioned, or read by a Core/render/export path (`AI-02`).
 */
export interface WorkbenchProjection {
  /** The canonical revision this snapshot was read at (the freshness key). */
  readonly revision: string;
  readonly status: WorkbenchStatusProjection;
  readonly shots: readonly WorkbenchShotProjection[];
  readonly evidence: readonly WorkbenchEvidenceProjection[];
  readonly findings: readonly WorkbenchFindingProjection[];
  readonly preview?: WorkbenchPreviewProjection;
  /** Read-only catalog of certified Style Packs (`ACR-MCP-APP-A4`). */
  readonly stylePacks?: readonly WorkbenchStylePackProjection[];
  readonly brandKits?: readonly { readonly id: string; readonly name: string }[];
  readonly brandAssets?: readonly {
    readonly id: string;
    readonly label: string;
    readonly role: "logo" | "font";
  }[];
  /** Read-only revision lineage for CAS-guarded rollback (`ACR-MCP-APP-A4`). */
  readonly revisionHistory?: readonly WorkbenchRevisionSummary[];
}

/**
 * The field names a Workbench projection may carry. Any other field is rejected
 * fail-closed so the View can never smuggle authoritative state (`AI-02`).
 */
export const WORKBENCH_PROJECTION_FIELDS = [
  "revision",
  "status",
  "shots",
  "evidence",
  "findings",
  "preview",
  "stylePacks",
  "brandKits",
  "brandAssets",
  "revisionHistory",
] as const;

/** Raised when a value is not a truth-free Workbench projection. */
export class WorkbenchProjectionError extends Error {
  readonly code = "workbench-projection-invalid";

  constructor(message: string) {
    super(message);
    this.name = "WorkbenchProjectionError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Assert `value` is a Workbench projection carrying no field outside the allowed
 * set (`AI-02`).
 */
export function assertWorkbenchProjection(value: unknown): asserts value is WorkbenchProjection {
  if (!isRecord(value)) {
    throw new WorkbenchProjectionError("a Workbench projection must be an object");
  }
  const allowed = new Set<string>(WORKBENCH_PROJECTION_FIELDS);
  const leaked = Object.keys(value).filter((field) => !allowed.has(field));
  if (leaked.length > 0) {
    throw new WorkbenchProjectionError(
      `projection carries non-projection field(s): ${leaked.join(", ")} (AI-02)`,
    );
  }
  if (typeof value["revision"] !== "string") {
    throw new WorkbenchProjectionError("projection.revision must be a string");
  }
  if (!isRecord(value["status"]) || !Array.isArray(value["shots"])) {
    throw new WorkbenchProjectionError("projection.status/shots are malformed");
  }
  if (!Array.isArray(value["evidence"]) || !Array.isArray(value["findings"])) {
    throw new WorkbenchProjectionError("projection.evidence/findings are malformed");
  }
  if (value["stylePacks"] !== undefined && !Array.isArray(value["stylePacks"])) {
    throw new WorkbenchProjectionError("projection.stylePacks must be an array when present");
  }
  if (value["revisionHistory"] !== undefined && !Array.isArray(value["revisionHistory"])) {
    throw new WorkbenchProjectionError("projection.revisionHistory must be an array when present");
  }
  if (projectionHasExternalReference(value as unknown as WorkbenchProjection)) {
    throw new WorkbenchProjectionError(
      "projection embeds an external network reference (I-6); refusing to render it",
    );
  }
}

/**
 * True when a projection embeds any external network reference (`I-6`, SSRF defence).
 */
export function projectionHasExternalReference(projection: WorkbenchProjection): boolean {
  for (const evidence of projection.evidence) {
    if (isExternalNetworkReference(evidence.ref)) {
      return true;
    }
  }
  if (
    projection.preview !== undefined &&
    isExternalNetworkReference(projection.preview.frameContentHash)
  ) {
    return true;
  }
  if (projection.stylePacks !== undefined) {
    for (const pack of projection.stylePacks) {
      for (const frameRef of pack.previewFrames) {
        if (isExternalNetworkReference(frameRef)) {
          return true;
        }
      }
    }
  }
  return false;
}
