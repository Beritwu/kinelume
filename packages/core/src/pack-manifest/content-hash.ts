// FP36-pack-manifest — content addressing of a pack and its members
// (ACR-FACTORY-FP36-001 §6 item 1; approval condition 3: "the manifest carries a
// content hash of its members (not only id@version)").
//
// Both hashes reuse the frozen N02-04 canonicalizer
// (`canonicalizeCapabilityParams`, the deep lexicographic key ordering) and the
// frozen `sha256:` handle, so the same logical members always hash identically
// regardless of runtime key order. No second hashing scheme is introduced.
import { canonicalizeCapabilityParams, sha256Prefixed } from "@motion/project-store";

/** A shallow copy of `record` with `key` removed (nested objects are canonically ordered). */
function withoutKey(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(record)) {
    if (name !== key) {
      out[name] = value;
    }
  }
  return out;
}

/** The canonical JSON text of a member, excluding its own `contentHash`. */
export function canonicalPackMemberJson(member: unknown): string {
  if (typeof member !== "object" || member === null) {
    return canonicalizeCapabilityParams(member);
  }
  return canonicalizeCapabilityParams(withoutKey(member as Record<string, unknown>, "contentHash"));
}

/** `sha256:<hex>` content hash of a member, excluding its own `contentHash`. */
export function computeMemberContentHash(member: unknown): string {
  return sha256Prefixed(canonicalPackMemberJson(member));
}

/** The canonical JSON text of a manifest, excluding its own `contentHash`. */
export function canonicalPackManifestJson(manifest: unknown): string {
  if (typeof manifest !== "object" || manifest === null) {
    return canonicalizeCapabilityParams(manifest);
  }
  return canonicalizeCapabilityParams(withoutKey(manifest as Record<string, unknown>, "contentHash"));
}

/** `sha256:<hex>` content hash of a whole manifest, excluding its own `contentHash`. */
export function computePackContentHash(manifest: unknown): string {
  return sha256Prefixed(canonicalPackManifestJson(manifest));
}
