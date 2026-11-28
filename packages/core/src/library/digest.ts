// S1 — canonical payload hashing shared by the V1 reader, the V2 validator and
// the local library store.
//
// The canonicalization is the frozen M3 implementation: keys are lexicographically
// sorted, arrays keep their order, and primitives are JSON-encoded. Moving it
// here does NOT change any V1 digest: `computeLibraryPayloadDigest` still hashes
// exactly the same canonical text for a V1 payload.
//
// `proof` and mutable install state are never part of the payload, so they never
// participate in `pin.digest` (no self-referential proof digest).

import { createHash } from "node:crypto";

/** Deterministic canonical JSON text (lexicographic object keys, ordered arrays). */
export function canonicalLibraryJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalLibraryJson(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalLibraryJson(obj[k])}`).join(",")}}`;
}

/**
 * Deterministic `sha256:<64hex>` digest of an immutable package payload.
 *
 * Accepts both V1 and V2 payloads (and untrusted candidates during validation).
 * V1 semantics are unchanged from M3; V2 callers include the full immutable
 * payload (including provenance and declared scope).
 */
export function computeLibraryPayloadDigest(payload: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalLibraryJson(payload)).digest("hex")}`;
}

/** Stable `id@version@digest` key used by catalogs and installed maps. */
export function formatLibraryPinKey(pin: {
  readonly id: string;
  readonly version: string;
  readonly digest: string;
}): string {
  return `${pin.id}@${pin.version}@${pin.digest}`;
}
