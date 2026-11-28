// Runtime validation for the Asset Reference Contract (N04-03).
//
// Satisfies ARCHITECTURE.md §2.2 AI-05 ("JSON Schema + 运行时校验"): the
// content-addressed reference must be validated at the Core<->adapter
// boundary, not merely typed in TypeScript.
import type { AssetReference } from "./contract.js";

// `sha256:<hex>` — the canonical reference form from ARCHITECTURE.md §2.3 AI-11.
const SHA256_REFERENCE_PATTERN = /^sha256:[0-9a-f]+$/i;

// Permissive `type/subtype` shape: rejects empty strings and values without a
// separator, without rejecting valid non-registry MIME types.
const MIME_TYPE_PATTERN = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

/**
 * Runtime type guard for {@link AssetReference}.
 *
 * Returns `true` only for an object with a `sha256:`-prefixed `contentHash`,
 * a non-empty `type/subtype` `mimeType`, a non-negative integer `sizeBytes`,
 * and (when present) a string `originalFilename`. Rejects missing prefixes,
 * negative or non-integer sizes, non-number sizes, and `null`/`undefined`.
 */
export function isValidAssetReference(
  value: unknown,
): value is AssetReference {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;

  const contentHash = candidate["contentHash"];
  if (
    typeof contentHash !== "string" ||
    !SHA256_REFERENCE_PATTERN.test(contentHash)
  ) {
    return false;
  }

  const mimeType = candidate["mimeType"];
  if (typeof mimeType !== "string" || !MIME_TYPE_PATTERN.test(mimeType)) {
    return false;
  }

  const sizeBytes = candidate["sizeBytes"];
  if (
    typeof sizeBytes !== "number" ||
    !Number.isInteger(sizeBytes) ||
    sizeBytes < 0
  ) {
    return false;
  }

  const originalFilename = candidate["originalFilename"];
  if (originalFilename !== undefined && typeof originalFilename !== "string") {
    return false;
  }

  return true;
}
