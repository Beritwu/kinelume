// S1 — the V1 compatibility reader.
//
// V1 packages are frozen bytes: the reader must decode them, preserve their exact
// V1 `computeLibraryPayloadDigest` semantics, and adapt them into a normalized
// internal view WITHOUT mutating the stored envelope or recomputing the old pin
// with V2 rules.
//
// Two honesty rules matter:
//   * a legacy `proof.passed: true` boolean is preserved as a legacy declaration.
//     It is never upgraded to an executed visual-QA pass; `visualQaVerified`
//     stays `false` until real evidence is validated (a later construction step).
//   * a V1 package whose capability is not registered in this build, or a
//     `static-asset` without explicit media metadata, is marked for review rather
//     than silently mapped to something it did not describe.

import {
  LIBRARY_MEDIA_KINDS,
  LibraryError,
  type AnyLibraryPublicationEnvelope,
  type LibraryDependencyRef,
  type LibraryItemKind,
  type LibraryItemPin,
  type LibraryMediaKind,
  type LibraryPackagePayload,
  type LibraryParameterSlot,
  type LibraryProvenance,
  type LibraryPublicationEnvelope,
  type LibraryRequires,
  type LibraryScope,
  type LibraryVisualQaProof,
  type MediaContent,
  type RecipeInstanceSpec,
} from "./contract.js";
import { computeLibraryPayloadDigest } from "./digest.js";
import { getComponentDescriptor } from "../frame-component/index.js";
import {
  isLibraryEnvelopeV1,
  isLibraryEnvelopeV2,
  validateLibraryEnvelopeV2,
  validateLibraryPayloadV1,
} from "./validation.js";

export interface LibraryVerificationAssessment {
  /**
   * `legacy-boolean` is a V1 boolean declaration with no bound render evidence.
   * `declared` is a V2 proof object that still has not been verified here.
   */
  readonly status: "unverified" | "legacy-boolean" | "declared";
  readonly declaredPassed: boolean;
  /** Always `false` in S1: no real visual-QA evidence has been validated. */
  readonly visualQaVerified: false;
  readonly reason: string;
}

/**
 * Assess a proof declaration without promoting it. A proof object is a claim;
 * only a later verifier that reads the referenced evidence may mark a visual QA
 * pass.
 */
export function assessLibraryProof(
  proof: LibraryVisualQaProof | undefined,
  schemaVersion: 1 | 2,
): LibraryVerificationAssessment {
  if (proof === undefined) {
    return Object.freeze({
      status: "unverified" as const,
      declaredPassed: false,
      visualQaVerified: false as const,
      reason: "no proof declaration was supplied",
    });
  }
  if (schemaVersion === 1) {
    return Object.freeze({
      status: "legacy-boolean" as const,
      declaredPassed: proof.passed,
      visualQaVerified: false as const,
      reason:
        "V1 boolean proof carries no bound render evidence; preserved as a legacy declaration, not upgraded to a visual-QA pass",
    });
  }
  return Object.freeze({
    status: "declared" as const,
    declaredPassed: proof.passed,
    visualQaVerified: false as const,
    reason:
      proof.evidenceRefs !== undefined && proof.evidenceRefs.length > 0
        ? "proof references evidence objects, but S1 does not validate those objects; not an executed visual-QA pass"
        : "proof is a declaration without evidence references; not an executed visual-QA pass",
  });
}

export type NormalizedV1Content =
  | { readonly kind: "recipe"; readonly instances: readonly RecipeInstanceSpec[] }
  | { readonly kind: "media"; readonly media: MediaContent }
  | { readonly kind: "needs-review"; readonly reason: string };

export interface NormalizedLibraryPackageV1 {
  readonly schemaVersion: 1;
  readonly pin: LibraryItemPin;
  readonly kind: LibraryItemKind;
  readonly scope: LibraryScope;
  readonly provenance: LibraryProvenance;
  readonly requires: LibraryRequires;
  readonly dependencies: readonly LibraryDependencyRef[];
  readonly parameters: readonly LibraryParameterSlot[];
  readonly capabilityId: string;
  readonly content: NormalizedV1Content;
  /** Recomputed with the frozen V1 canonicalization (must equal `pin.digest`). */
  readonly digest: string;
  readonly verification: LibraryVerificationAssessment;
  readonly needsReview: boolean;
  readonly reviewReason: string | null;
}

function metadataString(
  metadata: Readonly<Record<string, unknown>> | undefined,
  key: string,
): string | null {
  const value = metadata?.[key];
  return typeof value === "string" ? value : null;
}

function metadataPositiveInteger(
  metadata: Readonly<Record<string, unknown>> | undefined,
  key: string,
): number | null {
  const value = metadata?.[key];
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

function inferMediaKind(mediaType: string): LibraryMediaKind | null {
  if (/^image\//i.test(mediaType)) return "image";
  if (/^video\//i.test(mediaType)) return "video";
  if (/^audio\//i.test(mediaType)) return "audio";
  if (/^(?:font\/|application\/(?:font|x-font))/i.test(mediaType)) return "font";
  return null;
}

function staticAssetToMedia(payload: LibraryPackagePayload): MediaContent | null {
  const metadata = payload.metadata;
  const assetRef = metadataString(metadata, "assetRef");
  const mediaType = metadataString(metadata, "mediaType");
  if (assetRef === null || mediaType === null) return null;
  const declaredKind = metadataString(metadata, "mediaKind");
  const mediaKind =
    declaredKind !== null && (LIBRARY_MEDIA_KINDS as readonly string[]).includes(declaredKind)
      ? (declaredKind as LibraryMediaKind)
      : inferMediaKind(mediaType);
  if (mediaKind === null) return null;
  const byteSize = metadataPositiveInteger(metadata, "byteSize");
  const durationFrames = metadataPositiveInteger(metadata, "durationFrames");
  const width = metadataPositiveInteger(metadata, "width");
  const height = metadataPositiveInteger(metadata, "height");
  return Object.freeze({
    kind: "media" as const,
    mediaKind,
    assetRef,
    mediaType,
    ...(byteSize !== null ? { byteSize } : {}),
    ...(durationFrames !== null ? { durationFrames } : {}),
    ...(width !== null ? { width } : {}),
    ...(height !== null ? { height } : {}),
  });
}

/**
 * Adapt one typed V1 envelope into the normalized internal view. Pure: it never
 * mutates the envelope and never re-hashes with V2 rules.
 */
export function normalizeLibraryPackageV1(
  envelope: LibraryPublicationEnvelope,
): NormalizedLibraryPackageV1 {
  const payload = envelope.payload;
  const digest = computeLibraryPayloadDigest(payload);
  const verification = assessLibraryProof(envelope.proof, 1);
  const descriptor = getComponentDescriptor(payload.capabilityId);

  let content: NormalizedV1Content;
  let needsReview = descriptor === null;
  let reviewReason: string | null = needsReview
    ? `capability ${JSON.stringify(payload.capabilityId)} is not registered in this build; preserve the old bytes and review before materializing`
    : null;

  if (envelope.kind === "static-asset") {
    const media = staticAssetToMedia(payload);
    if (media === null) {
      content = Object.freeze({
        kind: "needs-review" as const,
        reason:
          "static-asset lacks explicit assetRef/mediaType metadata; it cannot be mapped to media without inventing facts",
      });
      needsReview = true;
      reviewReason = content.reason;
    } else {
      content = Object.freeze({ kind: "media" as const, media });
    }
  } else {
    const instance: RecipeInstanceSpec = Object.freeze({
      instanceId: "legacy-instance-0",
      capabilityId: payload.capabilityId,
      ...(descriptor !== null ? { componentVersion: descriptor.componentVersion } : {}),
      params: payload.defaultParams,
    });
    content = Object.freeze({ kind: "recipe" as const, instances: Object.freeze([instance]) });
  }

  return Object.freeze({
    schemaVersion: 1 as const,
    pin: envelope.pin,
    kind: envelope.kind,
    scope: envelope.scope,
    provenance: envelope.provenance,
    requires: envelope.requires,
    dependencies: payload.dependencies,
    parameters: Object.freeze([]),
    capabilityId: payload.capabilityId,
    content,
    digest,
    verification,
    needsReview,
    reviewReason,
  });
}

/**
 * Decode one untrusted V1 envelope. Throws a typed `LibraryError` when the
 * structure is invalid or the frozen V1 digest does not match, but never rewrites
 * the bytes or upgrades the proof.
 */
export function readLibraryPackageV1(value: unknown): NormalizedLibraryPackageV1 {
  if (!isLibraryEnvelopeV1(value)) {
    throw new LibraryError("LIBRARY_INVALID_INPUT", "not a V1 LibraryPublicationEnvelope");
  }
  const payloadIssues = validateLibraryPayloadV1(value.payload);
  if (!payloadIssues.valid) {
    throw new LibraryError(
      "LIBRARY_INVALID_INPUT",
      `invalid V1 payload: ${payloadIssues.issues.map((issue) => `${issue.path}: ${issue.message}`).join("; ")}`,
    );
  }
  const pin = (
    value as {
      readonly pin?: { readonly digest?: unknown };
    }
  ).pin;
  if (pin === undefined || typeof pin.digest !== "string") {
    throw new LibraryError("LIBRARY_INVALID_INPUT", "V1 envelope is missing a pin digest");
  }
  const computed = computeLibraryPayloadDigest(value.payload);
  if (pin.digest !== computed) {
    throw new LibraryError(
      "LIBRARY_DIGEST_MISMATCH",
      `V1 pin digest ${pin.digest} does not match the frozen payload digest ${computed}`,
    );
  }
  return normalizeLibraryPackageV1(value);
}

/**
 * Decode either schema version from untrusted JSON. V1 keeps its frozen digest
 * semantics; V2 is strictly validated. The returned envelope is the original
 * object (no bytes are rewritten).
 */
export function decodeLibraryEnvelope(value: unknown): AnyLibraryPublicationEnvelope {
  if (isLibraryEnvelopeV2(value)) {
    const result = validateLibraryEnvelopeV2(value);
    if (!result.valid) {
      throw new LibraryError(
        "LIBRARY_INVALID_INPUT",
        `invalid V2 envelope: ${result.issues
          .map((issue) => `${issue.path}: ${issue.message}`)
          .join("; ")}`,
      );
    }
    return value;
  }
  if (isLibraryEnvelopeV1(value)) {
    readLibraryPackageV1(value);
    return value;
  }
  throw new LibraryError("LIBRARY_INVALID_INPUT", "unknown library payload schemaVersion");
}
