// N02-04 CAS-lite content addressing — FS path convention (node document §6.2),
// extended by FP02-document-cas-resolver-registry (ACR-FACTORY-FP02-001 §6.2).
//
// Bytes live in the FS, addressed by content hash; the DB stores only metadata
// and a relative path (AI-10). At the baseline this module froze the *path
// convention* and a pure computation function with no disk I/O; FP02 adds the
// ACR-mandated category-independent canonical path — exactly ONE physical object
// per content hash, independent of category. `computeCasPath(hash, category)` is
// kept only as a derived view/alias (category metadata never selects a physical
// location). The byte I/O itself lives in ./byte-store.ts.
import { CAS_HASH_PATTERN } from "./hash.js";

// FP14-frame-materialization-resolver (ACR-FACTORY-FP14-001 §6.1) extends this
// closed category list with `evidence`, the inspection-evidence CAS class. It is
// the SAME store and the SAME canonical path convention — category is metadata
// only and never selects a physical location (see computeCanonicalCasPath), so
// no second CAS or object store is introduced (AI-02, AI-11).
/** Frozen object categories used as a top path segment in the legacy view. */
export const CAS_CATEGORIES = {
  assets: "assets",
  rendererDocuments: "renderer-documents",
  capabilityParams: "capability-params",
  evidence: "evidence",
} as const;

export type CasCategory = (typeof CAS_CATEGORIES)[keyof typeof CAS_CATEGORIES];

/** A single flat path segment: no separators, no traversal, not empty. */
const CATEGORY_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;

/** Length of the git-object-style two-character bucket prefix. */
const BUCKET_LENGTH = 2;

/**
 * Maps a content hash to the canonical, category-independent relative path
 * `<digest[0..2]>/<digest[2..64]>` of the ONE physical object for that hash
 * (ACR-FACTORY-FP02-001 §6.2). Category and document kind are metadata,
 * membership or a view — never a second physical copy — so they must not appear
 * in this path. Pure and deterministic: the same hash always yields the same
 * path; the function performs no disk I/O.
 */
export function computeCanonicalCasPath(hash: string): string {
  if (!CAS_HASH_PATTERN.test(hash)) {
    throw new TypeError(
      `computeCanonicalCasPath expects a "sha256:<64 lowercase hex>" content hash, got ${JSON.stringify(hash)}.`,
    );
  }
  const digest = hash.slice("sha256:".length);
  const bucket = digest.slice(0, BUCKET_LENGTH);
  const remainder = digest.slice(BUCKET_LENGTH);
  return `${bucket}/${remainder}`;
}

/**
 * Derived view/alias of {@link computeCanonicalCasPath}: renders the legacy
 * `<category>/<digest[0..2]>/<digest[2..64]>` alias used by pre-FP02
 * metadata rows (`cas_assets.fs_relative_path`). It is NOT a physical location:
 * object bytes live only at the canonical path (ACR-FACTORY-FP02-001 §6.2), so
 * this function remains pure and deterministic for callers that need the alias.
 */
export function computeCasPath(hash: string, category: string): string {
  if (!CATEGORY_PATTERN.test(category)) {
    throw new TypeError(
      `computeCasPath expects a flat category segment (no "/" or ".."), got ${JSON.stringify(category)}.`,
    );
  }
  return `${category}/${computeCanonicalCasPath(hash)}`;
}
