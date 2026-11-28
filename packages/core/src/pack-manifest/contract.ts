// FP36-pack-manifest — the Capability Pack manifest contract, its content
// addressing and its typed failure vocabulary (ACR-FACTORY-FP36-001 §6 item 1;
// node document §6 items 1 and 5, §9).
//
// A Capability Pack manifest is PURE DATA: it declares a pack's knowledge
// documents, tools, components, producers, assets and checks, plus a licence,
// and it references existing capabilities by `id@version`. It never carries
// executable code, a network reference or a path that escapes the pack root
// (I-1, I-2, I-3) — `./validation.ts` enforces all three fail-closed.
//
// Single status source (P1): a capability member's `implementationStatus` is
// drawn verbatim from the FP07 vocabulary (`@motion/capability-runtime/manifest`
// CAPABILITY_IMPLEMENTATION_STATUSES). This module defines NO second status
// vocabulary; it imports the FP07 one and only adds the derived predicate
// "implemented" = `wired | external` (ACR §6 item 2: a status that is not
// `wired`/`external` is not exposed for selection).
//
// The pack's executable capabilities are ToolHost entries — the two FP35 closed
// kinds: `components` (run inside the single Remotion host) and `producers`
// (run out of process). There is no third kind (FP35; MF-13 folded). The `tools`
// list is the pack's MODEL-VISIBLE tool declarations and MUST be empty in v1:
// the frozen 9-tool surface is unchanged (AI-04) and pack management is an
// internal/app-side operation (node §8). A non-empty `tools` list is refused.
//
// Content addressing (ACR approval condition 3): the manifest carries the
// content hash of its members, not only `id@version`. Every member carries its
// own `contentHash`; the manifest carries a `contentHash` over the whole member
// set. `./validation.ts` recomputes both and refuses a mismatch, so a changed
// member is detected even when `id@version` is unchanged.

import {
  CAPABILITY_IMPLEMENTATION_STATUSES,
  type CapabilityImplementationStatus,
} from "@motion/capability-runtime/manifest";

import type {
  ToolHostCaps,
  ToolHostEffectClass,
  ToolHostInputSchema,
  ToolHostEntryKind,
} from "../toolhost/index.js";

/**
 * The FP07 implementation-state vocabulary, re-exported so a pack manifest is
 * typed against the ONE status source (never a second one).
 */
export type PackImplementationStatus = CapabilityImplementationStatus;

/** The FP07 vocabulary as a runtime array (the single source of truth). */
export const PACK_IMPLEMENTATION_STATUSES: readonly PackImplementationStatus[] =
  CAPABILITY_IMPLEMENTATION_STATUSES;

/**
 * The statuses exposed for selection: `wired` and `external` (ACR §6 item 2).
 * A `sample` capability may be LISTED but is never exposed for selection.
 */
export const PACK_IMPLEMENTED_STATUSES: readonly PackImplementationStatus[] = ["wired", "external"];

/** True when `status` is an implemented (selectable) capability state. */
export function isImplementedStatus(status: PackImplementationStatus): boolean {
  return PACK_IMPLEMENTED_STATUSES.includes(status);
}

/** The manifest schema version (a short dotted string, like the IR convention). */
export const PACK_MANIFEST_SCHEMA_VERSION = "0.1";

/**
 * A declared licence for a pack. `name` is a declared licence string (e.g. an
 * SPDX id or a plain name) and `attribution` is the attribution text that must
 * travel with the pack. This is explicitly NOT a legal determination and is not
 * enforced here (the ACR scopes legal binding to FP29).
 */
export interface CapabilityPackLicence {
  readonly name: string;
  readonly attribution: string;
  /** Free note, e.g. the "not legal advice" disclaimer. */
  readonly note?: string;
}

/** A knowledge-document reference inside the pack root. */
export interface PackKnowledgeRef {
  readonly id: string;
  /** Pack-root-relative path; must stay within the pack root (I-3). */
  readonly ref: string;
  readonly contentHash: string;
}

/** An asset reference inside the pack root. */
export interface PackAssetRef {
  readonly id: string;
  /** Pack-root-relative path; must stay within the pack root (I-3). */
  readonly ref: string;
  readonly contentHash: string;
}

/**
 * A check reference: the repository-owned check that proves a member's claim.
 * `ref` is a REPOSITORY-relative path to the proving check (e.g. a test file),
 * never a pack-internal asset.
 */
export interface PackCheckRef {
  readonly id: string;
  readonly ref: string;
  readonly contentHash: string;
}

/** Fields shared by every capability member (component or producer). */
export interface PackCapabilityMemberBase {
  readonly id: string;
  readonly version: string;
  /** Honest state, drawn from the FP07 vocabulary (single source). */
  readonly implementationStatus: PackImplementationStatus;
  /** Check ids that must resolve in the manifest `checks` list. */
  readonly checks: readonly string[];
  /** Content hash of this member (not only `id@version`). */
  readonly contentHash: string;
  /** Required when `implementationStatus === "external"` (gateway reference). */
  readonly gatewayRef?: string;
  /** Required when `implementationStatus === "external"` (cost class). */
  readonly costClass?: string;
}

/** A `component` member: a ToolHost entry that runs inside the Remotion host. */
export interface PackComponentMember extends PackCapabilityMemberBase {
  readonly kind: "component";
  /** A registered frame-component id the entry materializes (repository-owned). */
  readonly hostBinding: string;
  readonly inputSchema: ToolHostInputSchema;
  readonly caps: ToolHostCaps;
  readonly effectClass: ToolHostEffectClass;
  readonly deterministic: boolean;
}

/** A `producer` member: a ToolHost entry that runs out of process. */
export interface PackProducerMember extends PackCapabilityMemberBase {
  readonly kind: "producer";
  readonly inputSchema: ToolHostInputSchema;
  readonly caps: ToolHostCaps;
  readonly effectClass: ToolHostEffectClass;
  readonly deterministic: boolean;
}

/**
 * A model-visible tool declaration. Forbidden in v1 (the frozen 9-tool surface
 * is unchanged, AI-04); the schema shape exists only for forward compatibility.
 */
export interface PackToolDeclaration {
  readonly name: string;
  readonly version: string;
}

/** A complete Capability Pack manifest (pure data). */
export interface CapabilityPackManifest {
  readonly schemaVersion: string;
  readonly packId: string;
  readonly version: string;
  /** The pack root: the directory all pack-internal refs must stay within. */
  readonly root: string;
  readonly licence: CapabilityPackLicence;
  /** Model-visible tool declarations; MUST be empty in v1 (AI-04). */
  readonly tools: readonly PackToolDeclaration[];
  readonly components: readonly PackComponentMember[];
  readonly producers: readonly PackProducerMember[];
  readonly knowledge: readonly PackKnowledgeRef[];
  readonly assets: readonly PackAssetRef[];
  readonly checks: readonly PackCheckRef[];
  /** Content hash over the whole manifest (recomputed and cross-checked). */
  readonly contentHash: string;
}

/** One fail-closed manifest-validation problem, addressed to a precise location. */
export interface PackManifestIssue {
  /** JSON-pointer-ish location, e.g. `components[1].checks`. */
  readonly path: string;
  readonly code: PackIssueCode;
  /** Human-readable, fail-closed diagnostic. */
  readonly message: string;
}

/**
 * Result of manifest validation. Fail-closed: if any issue is found, `valid` is
 * `false` and `manifest` is `null` — a pack never partially loads.
 */
export interface PackManifestValidationResult {
  readonly valid: boolean;
  readonly manifest: CapabilityPackManifest | null;
  readonly issues: readonly PackManifestIssue[];
}

/** Stable issue codes (validation-time failures). */
export const PACK_ISSUE_CODES = [
  "PACK_INVALID_MANIFEST",
  "PACK_UNKNOWN_FIELD",
  "PACK_CODE_FIELD_FORBIDDEN",
  "PACK_NETWORK_REFERENCE_FORBIDDEN",
  "PACK_PATH_ESCAPE",
  "PACK_INVALID_LICENCE",
  "PACK_INVALID_MEMBER",
  "PACK_UNKNOWN_STATUS",
  "PACK_IMPLEMENTED_WITHOUT_CHECK",
  "PACK_CHECK_NOT_FOUND",
  "PACK_MEMBER_HASH_MISMATCH",
  "PACK_CONTENT_HASH_MISMATCH",
  "PACK_DUPLICATE_MEMBER",
  "PACK_COMPONENT_NOT_REGISTERED",
  "PACK_TOOL_SURFACE_FORBIDDEN",
] as const;

/** One member of {@link PACK_ISSUE_CODES}. */
export type PackIssueCode = (typeof PACK_ISSUE_CODES)[number];

/**
 * Stable error codes of the pack host (install/uninstall-time failures). These
 * are INTERNAL / app-side facts: pack management adds no model-visible tool and
 * no tool-returnable error code (AI-04; node §8), so they do not appear in the
 * Master Handbook error page.
 */
export const PACK_HOST_ERROR_CODES = [
  "PACK_INVALID_MANIFEST",
  "PACK_ALREADY_INSTALLED",
  "PACK_NOT_INSTALLED",
  "PACK_INSTALL_CONFLICT",
  "PACK_NEW_PRODUCER_FORBIDDEN",
  "PACK_REFERENCED_BY_REVISION",
] as const;

/** One member of {@link PACK_HOST_ERROR_CODES}. */
export type PackHostErrorCode = (typeof PACK_HOST_ERROR_CODES)[number];

/**
 * Raised when a pack operation fails closed. The pack host is closed and
 * app-side: every refusal is typed, nothing is registered and no code/path/shell
 * ever crosses the boundary (I-1, I-2).
 */
export class CapabilityPackError extends Error {
  public readonly code: PackHostErrorCode;
  /** The validation issues when the failure is an invalid manifest. */
  public readonly issues: readonly PackManifestIssue[];

  public constructor(
    code: PackHostErrorCode,
    message: string,
    issues: readonly PackManifestIssue[] = [],
  ) {
    super(message);
    this.name = "CapabilityPackError";
    this.code = code;
    this.issues = issues;
  }
}

/** The two FP35 entry kinds a pack capability member may declare. */
export const PACK_MEMBER_KINDS: readonly ToolHostEntryKind[] = ["component", "producer"];
