// FP14-frame-materialization-resolver — the evidence binding contract.
//
// ACR-FACTORY-FP14-001 §6.1/§6.3 and node document FP14 §6 item 3 / §9: every
// evidence entry is bound to the Shot revision (`revisionId`, R), the frame
// index (`frameIndex`, N) and the executed document ref, plus an optional Shot
// id and a `view` label. This is the identity the resolver returns alongside the
// verified bytes, and the key of the rebuildable frame-index projection
// (project, revision, render, frame, view).
import type { EvidenceKind } from "./kinds.js";
import { isEvidenceKind } from "./kinds.js";
import { isCasHash } from "../cas/hash.js";

/** A flat token: no separators, no traversal, not empty (mirrors the CAS id policy). */
const FLAT_TOKEN_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,199}$/i;

/** The binding of one evidence entry (ACR §6.1/§6.3). */
export interface EvidenceBinding {
  /** The Shot revision this evidence was produced against (project_revisions FK). */
  readonly revisionId: string;
  /** The integer frame index within the render this evidence depicts. */
  readonly frameIndex: number;
  /** The executed document ref (FP03 identity) that produced the inspected render. */
  readonly executedDocumentRef: string;
  /** The Shot the frame belongs to, when known (used for the evidence→shot edge). */
  readonly shotId?: string;
  /** Frame-index view label; defaults to the evidence kind. */
  readonly view?: string;
}

/** The view label of a binding: its explicit `view`, else the evidence kind. */
export function bindingView(kind: EvidenceKind, binding: EvidenceBinding): string {
  return binding.view ?? kind;
}

function assertFlatToken(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !FLAT_TOKEN_PATTERN.test(value)) {
    throw new TypeError(
      `${label} must be a flat token (no "/", ".." or whitespace), got ${JSON.stringify(value)}.`,
    );
  }
}

/**
 * Validates a binding fail-closed (used by `putEvidence` before any byte is
 * written). Throws a plain `TypeError` for a shape violation; `putEvidence`
 * converts it to a structured `invalid-input` store error.
 */
export function assertEvidenceBinding(
  kind: EvidenceKind,
  binding: EvidenceBinding,
): void {
  if (!isEvidenceKind(kind)) {
    throw new TypeError(`kind must be a known evidence kind, got ${JSON.stringify(kind)}.`);
  }
  if (binding === null || typeof binding !== "object") {
    throw new TypeError("binding must be an object.");
  }
  assertFlatToken(binding.revisionId, "binding.revisionId");
  if (!Number.isInteger(binding.frameIndex) || binding.frameIndex < 0) {
    throw new TypeError(
      `binding.frameIndex must be a non-negative integer, got ${JSON.stringify(binding.frameIndex)}.`,
    );
  }
  if (!isCasHash(binding.executedDocumentRef)) {
    throw new TypeError(
      `binding.executedDocumentRef must be a "sha256:<64 lowercase hex>" content handle, ` +
        `got ${JSON.stringify(binding.executedDocumentRef)}.`,
    );
  }
  if (binding.shotId !== undefined) {
    assertFlatToken(binding.shotId, "binding.shotId");
  }
  if (binding.view !== undefined) {
    assertFlatToken(binding.view, "binding.view");
  }
}
