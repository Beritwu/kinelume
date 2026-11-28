// N02-04 CAS-lite content addressing — derived cache key (composition frozen).
//
// Freezes the *composition* of a derived-render cache key (ARCHITECTURE.md §2.3
// AI-11; node §6.4): rendered inputs + renderer id/version + toolchain version +
// params + seed. It computes a key string and nothing else: there is deliberately
// no "is there a cached artifact for this key?" / "skip rendering" branch —
// actually hitting the derived cache is ARCHITECTURE.md §8 DEFER and must not be
// pre-built here (node §8).
import { canonicalizeOpenValue } from "./canonical-json.js";
import { sha256Prefixed } from "./hash.js";

/** The rendered inputs a cache key must distinguish (node §6.4). */
export interface DerivedRenderedInputs {
  /** Source-asset content hashes participating in the render. */
  readonly assetHashes: readonly string[];
  /** Content hash of the Renderer's native document. */
  readonly rendererDocumentHash: string;
  /** The project revision this render is based on (N02-03 `revision_id`). */
  readonly projectRevisionHash: string;
  /** Normalized capability-params hashes participating in the render. */
  readonly capabilityParamsHashes: readonly string[];
}

/**
 * Frozen input shape of a derived cache key. All five AI-11 components are
 * present: {@link renderedInputs}, `rendererId`/`rendererVersion`,
 * `toolchainVersion`, `params`, `seed`.
 */
export interface DerivedCacheKeyInput {
  readonly renderedInputs: DerivedRenderedInputs;
  /**
   * The renderer that *actually* executed the render — including any fallback
   * that was taken — never the preferred candidate. Otherwise a fallback reroute
   * could collide in the cache (ARCHITECTURE.md §7-4).
   */
  readonly rendererId: string;
  /** Version of the actually-executed renderer (same rule as `rendererId`). */
  readonly rendererVersion: string;
  /** Toolchain version string (Node / Chromium / Puppeteer / FFmpeg). */
  readonly toolchainVersion: string;
  /** Render parameters: fps / dimensions / frame range / codec / quality. */
  readonly params: Record<string, unknown>;
  /** Seed used by the render. */
  readonly seed: number;
}

/**
 * Deterministic canonical JSON of a {@link DerivedCacheKeyInput}: every named
 * field is emitted in a fixed order, so two inputs with the same values but a
 * different runtime construction order serialize identically. The open `params`
 * object is canonicalized with the N02-03 rule; array inputs keep element order.
 */
export function canonicalizeDerivedCacheKey(input: DerivedCacheKeyInput): string {
  const { renderedInputs } = input;
  return JSON.stringify({
    renderedInputs: {
      assetHashes: [...renderedInputs.assetHashes],
      rendererDocumentHash: renderedInputs.rendererDocumentHash,
      projectRevisionHash: renderedInputs.projectRevisionHash,
      capabilityParamsHashes: [...renderedInputs.capabilityParamsHashes],
    },
    rendererId: input.rendererId,
    rendererVersion: input.rendererVersion,
    toolchainVersion: input.toolchainVersion,
    params: canonicalizeOpenValue(input.params),
    seed: input.seed,
  });
}

/**
 * `sha256:<64 hex>` over {@link canonicalizeDerivedCacheKey}. Computing the key
 * is the whole contract: how a caller uses it (looking up or storing a derived
 * artifact) is beyond this node (node §6.4, §8).
 */
export function computeDerivedCacheKey(input: DerivedCacheKeyInput): string {
  return sha256Prefixed(canonicalizeDerivedCacheKey(input));
}
