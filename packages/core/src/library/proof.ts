// S3 (VM-REQ-RUNTIME-ASSET-SEPARATION-001) — real proof verification (RA-12).
//
// A proof is a CLAIM outside `pin.digest`. Schema/digest checks prove only that
// bytes were not corrupted; they NEVER prove a visual-QA pass. This verifier is
// the only place that may return `verified: true`, and it does so only when:
//
//   * the envelope declares a proof with `passed === true`;
//   * `proof.candidateDigest` equals the envelope pin digest (and the payload
//     still hashes to that pin digest);
//   * `proof.evidenceRefs` is non-empty; and
//   * EVERY referenced evidence object can be read back and its bytes re-hash
//     to the exact `sha256:<64hex>` ref.
//
// A legacy V1 boolean (no `evidenceRefs`) stays `legacy-boolean`; a V2 proof
// without evidence stays `declared`; missing evidence bytes or mismatched bytes
// are `invalid`. None of those is ever a pass.

import { createHash } from "node:crypto";

import {
  type AnyLibraryPublicationEnvelope,
  type LibraryLocalProof,
  type LibraryVerificationStatus,
  type LibraryVisualQaProof,
} from "./contract.js";
import { computeLibraryPayloadDigest } from "./digest.js";
import { isLibraryEnvelopeV2 } from "./validation.js";

const CAS_REF_PATTERN = /^sha256:[0-9a-f]{64}$/;

export interface LibraryProofVerificationOptions {
  /**
   * Reads immutable evidence bytes by their `sha256:<64hex>` ref. Return `null`
   * when the object is absent/unreadable. When omitted, evidence cannot be
   * checked and a proof with evidence refs stays `declared`.
   */
  readonly readObject?: (ref: string) => Uint8Array | null;
}

export interface LibraryProofVerificationResult extends LibraryLocalProof {
  readonly status: LibraryVerificationStatus;
}

function sha256OfBytes(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function proofOf(envelope: AnyLibraryPublicationEnvelope): LibraryVisualQaProof | undefined {
  return envelope.proof;
}

function result(
  verified: boolean,
  status: LibraryVerificationStatus,
  reason: string,
  proof: LibraryVisualQaProof | undefined,
): LibraryProofVerificationResult {
  const rawEvidenceRefs = proof?.evidenceRefs;
  const evidenceRefs = Array.isArray(rawEvidenceRefs) ? rawEvidenceRefs : undefined;
  const checks = proof !== undefined && Array.isArray(proof.checks) ? proof.checks : [];
  return Object.freeze({
    verified,
    status,
    reason,
    ...(evidenceRefs !== undefined ? { evidenceRefs: Object.freeze([...evidenceRefs]) } : {}),
    ...(proof !== undefined ? { checks: Object.freeze([...checks]) } : {}),
  });
}

/**
 * Verify one envelope's proof against real, readable evidence bytes. Never
 * throws for an invalid claim: the verdict is carried in the result.
 */
export function verifyLibraryProof(
  envelope: AnyLibraryPublicationEnvelope,
  options: LibraryProofVerificationOptions = {},
): LibraryProofVerificationResult {
  const proof = proofOf(envelope);
  if (proof === undefined) {
    return result(false, "unverified", "no proof declaration was supplied", undefined);
  }

  // The pin itself must still describe the immutable payload. This is a digest
  // check, not a visual check; failing it makes the proof meaningless.
  const computedDigest = computeLibraryPayloadDigest(envelope.payload);
  if (envelope.pin.digest !== computedDigest) {
    return result(
      false,
      "invalid",
      `pin digest ${envelope.pin.digest} does not match the immutable payload digest ${computedDigest}`,
      proof,
    );
  }

  if (proof.passed !== true) {
    return result(false, "invalid", "proof.passed is not true", proof);
  }
  if (proof.candidateDigest !== envelope.pin.digest) {
    return result(
      false,
      "invalid",
      `proof.candidateDigest ${proof.candidateDigest} is bound to a different digest than the envelope pin ${envelope.pin.digest}`,
      proof,
    );
  }

  const evidenceRefs = Array.isArray(proof.evidenceRefs) ? proof.evidenceRefs : undefined;
  if (evidenceRefs === undefined || evidenceRefs.length === 0) {
    // A boolean/check-list claim is not executed evidence. V1 booleans are
    // explicitly preserved as legacy declarations; V2 ones stay declared.
    return isLibraryEnvelopeV2(envelope)
      ? result(
          false,
          "declared",
          "proof has no evidenceRefs; a declaration alone is not an executed visual-QA pass",
          proof,
        )
      : result(
          false,
          "legacy-boolean",
          "V1 boolean proof carries no bound render evidence; preserved as a legacy declaration",
          proof,
        );
  }

  if (options.readObject === undefined) {
    return result(
      false,
      "declared",
      "proof references evidence objects, but no evidence reader was supplied; cannot verify bytes",
      proof,
    );
  }

  for (const ref of evidenceRefs) {
    if (!CAS_REF_PATTERN.test(ref)) {
      return result(
        false,
        "invalid",
        `evidence ref ${JSON.stringify(ref)} is not a sha256 content address`,
        proof,
      );
    }
    let bytes: Uint8Array | null;
    try {
      bytes = options.readObject(ref);
    } catch {
      bytes = null;
    }
    if (bytes === null || bytes.byteLength === 0) {
      return result(
        false,
        "invalid",
        `evidence object ${ref} is missing or empty; cannot verify the proof`,
        proof,
      );
    }
    const actual = sha256OfBytes(bytes);
    if (actual !== ref) {
      return result(
        false,
        "invalid",
        `evidence object ${ref} hashes to ${actual}; the referenced bytes were tampered with or belong to another object`,
        proof,
      );
    }
  }

  return result(
    true,
    "verified",
    `verified ${evidenceRefs.length} evidence object(s) against the declared candidate digest`,
    proof,
  );
}
