// M7-02 / CLOSURE-S1 — strict closed-schema adapter for external V2 packages.
//
// `video-master-assets` V2 packages carry a richer envelope than the canonical
// `LibraryPublicationEnvelopeV2`: top-level `license`, `slots`, `selectionMeta`
// and an honest `lifecycle` block sit BESIDE the immutable `payload`. This
// adapter turns either shape into the canonical envelope WITHOUT rewriting the
// payload bytes, so `pin.digest` keeps covering exactly the fetched payload.
//
// Fail-closed rules:
//   * unknown keys at any envelope level are rejected;
//   * every fact duplicated at the top level and inside `payload` must match
//     exactly (kind, scope, license, provenance, requires, selectionMeta,
//     slots/parameters) — a mismatch throws a typed `LibraryError`;
//   * `computeLibraryPayloadDigest(payload)` must equal `pin.digest`;
//   * `lifecycle.verified === true` is only accepted when a real render proof
//     with frame hashes is bound to this exact payload digest. `compiled` is
//     never promoted to `verified`.

import {
  LibraryError,
  type LibraryDeprecatedInfo,
  type LibraryItemPin,
  type LibraryPayloadV2,
  type LibraryPublicationEnvelopeV2,
  type LibraryVisualQaProof,
} from "./contract.js";
import { canonicalLibraryJson, computeLibraryPayloadDigest } from "./digest.js";
import { validateLibraryEnvelopeV2, validateLibraryPayloadV2 } from "./validation.js";

/** The honest lifecycle facts an external package declares. */
export interface AdaptedV2Lifecycle {
  readonly lifecycleStage: "compiled" | "verified";
  readonly verificationStatus: "verified" | "unverified";
  readonly verified: boolean;
  readonly renderProof: AdaptedV2RenderProof | null;
  readonly evidenceRefs: readonly string[];
  readonly downgradedPassedClaim: boolean;
  readonly note?: string;
  readonly stagedAt?: string;
}

/** A real render proof: frame hashes bound to the immutable payload digest. */
export interface AdaptedV2RenderProof {
  readonly payloadDigest: string;
  readonly frameHashes: readonly string[];
  readonly frameCount: number;
  readonly renderer?: string;
  readonly verifiedAt?: string | null;
}

/** The successful adaptation result (failures throw `LibraryError`). */
export interface AdaptedV2PackageResult {
  readonly envelope: LibraryPublicationEnvelopeV2;
  readonly payload: LibraryPayloadV2;
  readonly lifecycle: AdaptedV2Lifecycle;
  /** `external` = `video-master-assets` shape; `canonical` = already canonical. */
  readonly source: "canonical" | "external";
}

const EXTERNAL_ENVELOPE_KEYS = [
  "pin",
  "kind",
  "title",
  "description",
  "tags",
  "license",
  "scope",
  "provenance",
  "requires",
  "slots",
  "parameters",
  "selectionMeta",
  "payload",
  "proof",
  "deprecated",
  "lifecycle",
] as const;

const LIFECYCLE_KEYS = [
  "lifecycleStage",
  "verificationStatus",
  "verified",
  "renderProof",
  "evidenceRefs",
  "downgradedPassedClaim",
  "note",
  "stagedAt",
] as const;

const RENDER_PROOF_KEYS = [
  "payloadDigest",
  "frameHashes",
  "frameCount",
  "renderer",
  "verifiedAt",
] as const;

const CAS_ADDRESS = /^sha256:[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new LibraryError("LIBRARY_INVALID_INPUT", message);
}

function mismatch(path: string): never {
  throw new LibraryError(
    "LIBRARY_INVALID_INPUT",
    `LIBRARY_MISMATCHED_FIELD: ${path} disagrees between the envelope and payload`,
  );
}

function checkExactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) {
      invalid(
        `LIBRARY_UNKNOWN_FIELD: ${path.length === 0 ? key : `${path}.${key}`} is not allowed`,
      );
    }
  }
}

function sameValue(left: unknown, right: unknown): boolean {
  return canonicalLibraryJson(left) === canonicalLibraryJson(right);
}

function readPin(value: unknown): LibraryItemPin {
  if (!isRecord(value)) invalid("LIBRARY_INVALID_ENVELOPE: pin must be an object");
  checkExactKeys(value, ["id", "version", "digest"], "pin");
  const { id, version, digest } = value;
  if (typeof id !== "string" || typeof version !== "string" || typeof digest !== "string") {
    invalid("LIBRARY_INVALID_ENVELOPE: pin must carry string id/version/digest");
  }
  if (!CAS_ADDRESS.test(digest)) {
    invalid(`LIBRARY_INVALID_ENVELOPE: pin.digest must be a sha256 digest; got ${digest}`);
  }
  return { id, version, digest };
}

/**
 * Adapt one external (or already canonical) V2 package.
 *
 * @throws {LibraryError} `LIBRARY_DIGEST_MISMATCH`, `LIBRARY_PROOF_INVALID` or
 *   `LIBRARY_INVALID_INPUT` for any closed-schema/consistency violation.
 */
export function adaptExternalV2Package(raw: unknown): AdaptedV2PackageResult {
  if (!isRecord(raw)) invalid("LIBRARY_INVALID_ENVELOPE: package must be a JSON object");
  const payloadValue = raw["payload"];
  if (!isRecord(payloadValue) || payloadValue["schemaVersion"] !== 2) {
    invalid("LIBRARY_INVALID_ENVELOPE: package.payload.schemaVersion must be 2");
  }
  checkExactKeys(raw, EXTERNAL_ENVELOPE_KEYS, "");

  const pin = readPin(raw["pin"]);

  const payloadResult = validateLibraryPayloadV2(payloadValue);
  if (!payloadResult.valid) {
    invalid(
      `LIBRARY_INVALID_PAYLOAD: ${payloadResult.issues
        .map(
          (issue) =>
            `${issue.path.length === 0 ? "<root>" : issue.path} (${issue.code}): ${issue.message}`,
        )
        .join("; ")}`,
    );
  }
  const payload = payloadValue as unknown as LibraryPayloadV2;

  // The payload bytes fetched from the index are immutable: their canonical
  // digest MUST equal the pinned digest. The adapter never rewrites the payload.
  const computedDigest = computeLibraryPayloadDigest(payload);
  if (computedDigest !== pin.digest) {
    throw new LibraryError(
      "LIBRARY_DIGEST_MISMATCH",
      `package self-digest mismatch (pin ${pin.digest}, computed ${computedDigest})`,
    );
  }

  if (typeof raw["kind"] !== "string" || raw["kind"] !== payload.kind) {
    mismatch("kind");
  }
  if (!sameValue(raw["scope"] ?? payload.declaredScope, payload.declaredScope)) {
    mismatch("scope");
  }
  if (raw["provenance"] !== undefined && !sameValue(raw["provenance"], payload.provenance)) {
    mismatch("provenance");
  }
  if (raw["requires"] !== undefined && !sameValue(raw["requires"], payload.requires)) {
    mismatch("requires");
  }
  if (raw["selectionMeta"] !== undefined) {
    if (!sameValue(raw["selectionMeta"], payload.selectionMeta)) mismatch("selectionMeta");
  }
  if (raw["slots"] !== undefined && !sameValue(raw["slots"], payload.parameters)) {
    mismatch("slots");
  }
  if (raw["parameters"] !== undefined && !sameValue(raw["parameters"], payload.parameters)) {
    mismatch("parameters");
  }
  if (raw["license"] !== undefined && raw["license"] !== payload.provenance.license) {
    mismatch("license");
  }
  if (
    isRecord(raw["provenance"]) &&
    raw["provenance"]["license"] !== undefined &&
    raw["provenance"]["license"] !== payload.provenance.license
  ) {
    mismatch("provenance.license");
  }

  // Duplicated content facts must match the envelope title/description.
  if (payload.content.kind === "skill") {
    if (payload.content.title !== raw["title"]) mismatch("payload.content.title");
    if (payload.content.summary !== raw["description"]) mismatch("payload.content.summary");
  }

  const title = raw["title"];
  if (typeof title !== "string" || title.length === 0) {
    invalid("LIBRARY_INVALID_ENVELOPE: title must be a non-empty string");
  }
  const description = raw["description"];
  if (typeof description !== "string") {
    invalid("LIBRARY_INVALID_ENVELOPE: description must be a string");
  }
  const tags = raw["tags"];
  if (!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string")) {
    invalid("LIBRARY_INVALID_ENVELOPE: tags must be a string array");
  }

  const hasLifecycle = raw["lifecycle"] !== undefined;
  const lifecycle = hasLifecycle
    ? adaptLifecycle(raw["lifecycle"], pin, raw["proof"])
    : deriveCanonicalLifecycle(raw["proof"], pin);

  const proof = lifecycle.verified
    ? lifecycleProof(lifecycle)
    : raw["proof"] !== undefined
      ? (raw["proof"] as LibraryVisualQaProof)
      : undefined;

  const deprecated = raw["deprecated"];
  if (deprecated !== undefined && !isRecord(deprecated)) {
    invalid("LIBRARY_INVALID_ENVELOPE: deprecated must be an object");
  }

  const envelope: LibraryPublicationEnvelopeV2 = {
    pin,
    kind: payload.kind,
    title,
    description,
    tags: Object.freeze([...(tags as readonly string[])]),
    scope: payload.declaredScope,
    provenance: payload.provenance,
    requires: payload.requires,
    payload,
    ...(proof !== undefined ? { proof } : {}),
    ...(deprecated !== undefined
      ? { deprecated: deprecated as unknown as LibraryDeprecatedInfo }
      : {}),
  };

  const envelopeResult = validateLibraryEnvelopeV2(envelope);
  if (!envelopeResult.valid) {
    invalid(
      `LIBRARY_INVALID_ENVELOPE: ${envelopeResult.issues
        .map(
          (issue) =>
            `${issue.path.length === 0 ? "<root>" : issue.path} (${issue.code}): ${issue.message}`,
        )
        .join("; ")}`,
    );
  }

  return Object.freeze({
    envelope,
    payload,
    lifecycle,
    source: hasLifecycle ? "external" : "canonical",
  });
}

function readFrameHashes(value: unknown, path: string): readonly string[] {
  if (!Array.isArray(value)) invalid(`LIBRARY_INVALID_PROOF: ${path} must be an array`);
  return Object.freeze(
    value.map((entry, index) => {
      if (typeof entry !== "string" || !CAS_ADDRESS.test(entry)) {
        invalid(`LIBRARY_INVALID_PROOF: ${path}[${index}] must be a sha256 frame hash`);
      }
      return entry;
    }),
  );
}

function adaptLifecycle(
  value: unknown,
  pin: LibraryItemPin,
  rawProof: unknown,
): AdaptedV2Lifecycle {
  if (!isRecord(value)) invalid("LIBRARY_INVALID_ENVELOPE: lifecycle must be an object");
  checkExactKeys(value, LIFECYCLE_KEYS, "lifecycle");

  const lifecycleStage = value["lifecycleStage"];
  if (lifecycleStage !== "compiled" && lifecycleStage !== "verified") {
    invalid("LIBRARY_INVALID_ENVELOPE: lifecycle.lifecycleStage must be compiled or verified");
  }
  const verificationStatus = value["verificationStatus"];
  if (verificationStatus !== "verified" && verificationStatus !== "unverified") {
    invalid(
      "LIBRARY_INVALID_ENVELOPE: lifecycle.verificationStatus must be verified or unverified",
    );
  }
  const verified = value["verified"];
  if (typeof verified !== "boolean") {
    invalid("LIBRARY_INVALID_ENVELOPE: lifecycle.verified must be boolean");
  }
  const evidenceRefs = readFrameHashes(value["evidenceRefs"], "lifecycle.evidenceRefs");
  const downgradedPassedClaim = value["downgradedPassedClaim"];
  if (typeof downgradedPassedClaim !== "boolean") {
    invalid("LIBRARY_INVALID_ENVELOPE: lifecycle.downgradedPassedClaim must be boolean");
  }
  const note = value["note"];
  if (note !== undefined && typeof note !== "string") {
    invalid("LIBRARY_INVALID_ENVELOPE: lifecycle.note must be a string");
  }
  const stagedAt = value["stagedAt"];
  if (stagedAt !== undefined && typeof stagedAt !== "string") {
    invalid("LIBRARY_INVALID_ENVELOPE: lifecycle.stagedAt must be a string");
  }

  if (
    rawProof !== undefined &&
    isRecord(rawProof) &&
    rawProof["passed"] === true &&
    verified !== true
  ) {
    // Contradictory facts: a bare passed:true beside an unverified lifecycle.
    throw new LibraryError(
      "LIBRARY_PROOF_INVALID",
      "package declares proof.passed=true while its lifecycle is unverified",
    );
  }

  if (!verified) {
    // Fail closed on an internally contradictory lifecycle: a package claiming
    // `lifecycleStage: "verified"` without `verified: true` (or without a
    // digest-bound render proof) is never silently coerced to `compiled`.
    if (lifecycleStage === "verified") {
      throw new LibraryError(
        "LIBRARY_PROOF_INVALID",
        "lifecycle.lifecycleStage=verified requires lifecycle.verified=true with a digest-bound render proof",
      );
    }
    if (verificationStatus !== "unverified") {
      throw new LibraryError(
        "LIBRARY_PROOF_INVALID",
        "lifecycle.verificationStatus=verified requires lifecycle.verified=true",
      );
    }
    if (value["renderProof"] !== null && value["renderProof"] !== undefined) {
      throw new LibraryError(
        "LIBRARY_PROOF_INVALID",
        "an unverified lifecycle must not carry a render proof",
      );
    }
    return Object.freeze({
      lifecycleStage: "compiled",
      verificationStatus: "unverified",
      verified: false,
      renderProof: null,
      evidenceRefs,
      downgradedPassedClaim,
      ...(note !== undefined ? { note } : {}),
      ...(stagedAt !== undefined ? { stagedAt } : {}),
    });
  }

  // `verified: true` is only honest with frame hashes bound to this exact digest.
  if (lifecycleStage !== "verified" || verificationStatus !== "verified") {
    throw new LibraryError(
      "LIBRARY_PROOF_INVALID",
      "lifecycle.verified=true requires lifecycleStage=verified and verificationStatus=verified",
    );
  }
  const renderProof = value["renderProof"];
  if (!isRecord(renderProof)) {
    throw new LibraryError(
      "LIBRARY_PROOF_INVALID",
      "lifecycle.verified=true requires a renderProof with frame hashes",
    );
  }
  checkExactKeys(renderProof, RENDER_PROOF_KEYS, "lifecycle.renderProof");
  if (renderProof["payloadDigest"] !== pin.digest) {
    throw new LibraryError(
      "LIBRARY_PROOF_INVALID",
      `lifecycle.renderProof.payloadDigest ${JSON.stringify(renderProof["payloadDigest"])} is not bound to pin.digest ${pin.digest}`,
    );
  }
  const frameHashes = readFrameHashes(
    renderProof["frameHashes"],
    "lifecycle.renderProof.frameHashes",
  );
  if (frameHashes.length === 0) {
    throw new LibraryError(
      "LIBRARY_PROOF_INVALID",
      "lifecycle.verified=true requires at least one real frame hash",
    );
  }
  if (evidenceRefs.length > 0 && !sameValue(evidenceRefs, frameHashes)) {
    throw new LibraryError(
      "LIBRARY_PROOF_INVALID",
      "lifecycle.evidenceRefs must equal lifecycle.renderProof.frameHashes",
    );
  }
  const frameCount = renderProof["frameCount"];
  if (frameCount !== undefined && frameCount !== frameHashes.length) {
    throw new LibraryError(
      "LIBRARY_PROOF_INVALID",
      "lifecycle.renderProof.frameCount must equal the number of frame hashes",
    );
  }
  const renderer = renderProof["renderer"];
  if (renderer !== undefined && typeof renderer !== "string") {
    invalid("LIBRARY_INVALID_ENVELOPE: lifecycle.renderProof.renderer must be a string");
  }
  const proofVerifiedAt = renderProof["verifiedAt"];
  if (
    proofVerifiedAt !== undefined &&
    proofVerifiedAt !== null &&
    typeof proofVerifiedAt !== "string"
  ) {
    invalid("LIBRARY_INVALID_ENVELOPE: lifecycle.renderProof.verifiedAt must be a string");
  }
  const verifiedAt =
    typeof proofVerifiedAt === "string" ? proofVerifiedAt : (stagedAt ?? undefined);
  if (verifiedAt === undefined || Number.isNaN(Date.parse(verifiedAt))) {
    throw new LibraryError(
      "LIBRARY_PROOF_INVALID",
      "a verified lifecycle requires a parseable verifiedAt/stagedAt timestamp",
    );
  }

  return Object.freeze({
    lifecycleStage: "verified",
    verificationStatus: "verified",
    verified: true,
    renderProof: Object.freeze({
      payloadDigest: pin.digest,
      frameHashes,
      frameCount: frameHashes.length,
      ...(renderer !== undefined ? { renderer } : {}),
      ...(verifiedAt !== undefined ? { verifiedAt } : {}),
    }),
    evidenceRefs: frameHashes,
    downgradedPassedClaim,
    ...(note !== undefined ? { note } : {}),
    ...(stagedAt !== undefined ? { stagedAt } : {}),
  });
}

/**
 * For an already-canonical envelope (no lifecycle block), derive an honest
 * lifecycle from the optional declaration proof. A bare `passed: true` without
 * evidence is a declaration only — never `verified`.
 */
function deriveCanonicalLifecycle(rawProof: unknown, pin: LibraryItemPin): AdaptedV2Lifecycle {
  if (rawProof === undefined) {
    return Object.freeze({
      lifecycleStage: "compiled",
      verificationStatus: "unverified",
      verified: false,
      renderProof: null,
      evidenceRefs: Object.freeze([]),
      downgradedPassedClaim: false,
    });
  }
  if (!isRecord(rawProof)) invalid("LIBRARY_INVALID_PROOF: proof must be an object");
  const passed = rawProof["passed"] === true;
  const evidenceRefs = Array.isArray(rawProof["evidenceRefs"])
    ? readFrameHashes(rawProof["evidenceRefs"], "proof.evidenceRefs")
    : Object.freeze([]);
  const verified = passed && evidenceRefs.length > 0;
  return Object.freeze({
    lifecycleStage: verified ? "verified" : "compiled",
    verificationStatus: verified ? "verified" : "unverified",
    verified,
    renderProof: verified
      ? Object.freeze({
          payloadDigest: pin.digest,
          frameHashes: evidenceRefs,
          frameCount: evidenceRefs.length,
        })
      : null,
    evidenceRefs,
    downgradedPassedClaim: passed && !verified,
  });
}

function lifecycleProof(lifecycle: AdaptedV2Lifecycle): LibraryVisualQaProof {
  const renderProof = lifecycle.renderProof;
  if (renderProof === null) {
    throw new LibraryError(
      "LIBRARY_PROOF_INVALID",
      "verified lifecycle is missing its render proof",
    );
  }
  return Object.freeze({
    candidateDigest: renderProof.payloadDigest,
    passed: true,
    checks: Object.freeze(["frame-hash-bound-to-payload-digest"]),
    verifiedAt: renderProof.verifiedAt ?? new Date(0).toISOString(),
    evidenceRefs: renderProof.frameHashes,
  });
}
