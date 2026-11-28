// N02-04 CAS-lite content addressing — normalized capability invocation params.
//
// One of the four CAS-lite objects (node §6.1, AI-11): the normalized arguments
// of a capability call. The hash is taken over the *canonical* serialization of
// `params`, never over the raw request, which may carry a different key order or
// extra metadata (node §6.3).
import { canonicalizeOpenJson } from "./canonical-json.js";
import { sha256Prefixed } from "./hash.js";

/**
 * Canonical TEXT for a capability-invocation `params` object, produced with the
 * N02-03 normalizer re-entered through the frozen params path (see
 * ./canonical-json.ts). Two semantically-equal params objects whose runtime key
 * order differs canonicalize to the same string.
 */
export function canonicalizeCapabilityParams(params: unknown): string {
  return canonicalizeOpenJson(params);
}

/**
 * Content address of `params`: `sha256:<64 hex>` over
 * {@link canonicalizeCapabilityParams}. Stored in `cas_capability_params`
 * together with `capability_id` and the canonical JSON (node §6.1).
 */
export function computeCapabilityParamsHash(params: unknown): string {
  return sha256Prefixed(canonicalizeCapabilityParams(params));
}
