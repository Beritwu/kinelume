// N09-09 security invariant closure — derived-cache / temp lifecycle policy (I-11).
//
// ARCHITECTURE.md §3 I-11: temporary files (render intermediates, CAS derived
// caches) need a TTL or context-manager lifecycle, so a long-running process
// cannot accumulate disk without bound. N02-04 freezes the derived-cache KEY
// composition but deliberately stores nothing (hitting the cache is DEFER), and
// the transient temp dirs that do exist are context-managed (`finally` removal /
// session `close()`). This module is the pure TTL policy a future derived-cache
// store MUST apply: given entries and a clock it selects the expired ones for
// eviction. It performs no fs I/O.
/** Default retention for a derived-cache entry: 24 hours. */
export const DEFAULT_DERIVED_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** One derived-cache entry's identity and creation time. */
export interface DerivedCacheEntry {
  /** The `sha256:` derived-cache key (N02-04 `computeDerivedCacheKey`). */
  readonly key: string;
  /** Creation time, epoch milliseconds. */
  readonly createdAtMs: number;
}

function assertFiniteNonNegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new TypeError(`${label} must be a finite non-negative number, got ${String(value)}`);
  }
}

/**
 * Whether a single entry is past its TTL at `nowMs`.
 *
 * @throws {TypeError} when `nowMs`/`ttlMs` is not a finite non-negative number
 * (a non-positive TTL is a configuration error, not "evict everything").
 */
export function isDerivedCacheEntryExpired(
  entry: DerivedCacheEntry,
  nowMs: number,
  ttlMs: number = DEFAULT_DERIVED_CACHE_TTL_MS,
): boolean {
  assertFiniteNonNegative(nowMs, "nowMs");
  assertFiniteNonNegative(entry.createdAtMs, "entry.createdAtMs");
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new TypeError(`ttlMs must be a finite positive number, got ${String(ttlMs)}`);
  }
  return nowMs - entry.createdAtMs >= ttlMs;
}

/**
 * Select the entries a sweep must evict at `nowMs` (those at or beyond TTL).
 * Pure and deterministic; the caller owns the actual deletion.
 */
export function selectExpiredDerivedCacheEntries(
  entries: readonly DerivedCacheEntry[],
  nowMs: number,
  ttlMs: number = DEFAULT_DERIVED_CACHE_TTL_MS,
): DerivedCacheEntry[] {
  assertFiniteNonNegative(nowMs, "nowMs");
  return entries.filter((entry) => isDerivedCacheEntryExpired(entry, nowMs, ttlMs));
}

/**
 * Select the entries a sweep must keep: everything not yet past TTL. The
 * complement of {@link selectExpiredDerivedCacheEntries}, so a caller can assert
 * "no entry older than TTL survives a sweep".
 */
export function selectLiveDerivedCacheEntries(
  entries: readonly DerivedCacheEntry[],
  nowMs: number,
  ttlMs: number = DEFAULT_DERIVED_CACHE_TTL_MS,
): DerivedCacheEntry[] {
  assertFiniteNonNegative(nowMs, "nowMs");
  return entries.filter((entry) => !isDerivedCacheEntryExpired(entry, nowMs, ttlMs));
}
