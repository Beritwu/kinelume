// FP17-independent-review-channel — default derived-image materializer.
//
// A minimal, deterministic materializer over the FP14 evidence store: it
// resolves each evidence handle through the review path (so only
// `reference_eligible` derived images are admitted) and probes the image MIME
// from magic bytes (PNG/JPEG/WebP). It is the seam the production wiring
// replaces with the FP15 transport (count/size/dimension/quality caps); the
// default applies no cap beyond the FP14 byte ceiling, so over-limit handling is
// exercised through the FP15 transport in the app integration suite.
import type { EvidenceStore } from "@motion/project-store";

import type {
  ReviewImageMaterializeRequest,
  ReviewImageMaterializer,
  ReviewImagePayload,
} from "./contract.js";
import { ReviewChannelError } from "./errors.js";

/** Detect a reviewable image MIME from magic bytes, or `null`. */
export function detectReviewImageMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

/**
 * The default materializer: FP14 `purpose:"review"` resolution (derived-only)
 * plus a magic-byte MIME probe. A non-image or non-derived handle fails closed.
 */
export function createEvidenceImageMaterializer(store: EvidenceStore): ReviewImageMaterializer {
  return {
    async materialize(request: ReviewImageMaterializeRequest): Promise<readonly ReviewImagePayload[]> {
      const payloads: ReviewImagePayload[] = [];
      for (const ref of request.refs) {
        const resolved = store.resolveEvidence({
          projectId: request.projectId,
          ref,
          purpose: "review",
        });
        const mime = detectReviewImageMime(resolved.bytes);
        if (mime === null) {
          throw new ReviewChannelError(
            "evidence-ineligible",
            `${JSON.stringify(ref)} is not a supported review image (png/jpeg/webp)`,
          );
        }
        payloads.push(
          Object.freeze({
            evidenceRef: resolved.ref,
            sha256: resolved.ref,
            mime,
            bytes: resolved.bytes,
            binding: resolved.binding,
          }),
        );
      }
      return Object.freeze(payloads);
    },
  };
}
