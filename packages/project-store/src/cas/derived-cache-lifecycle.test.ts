// N09-09 §10 closure regression — I-11 derived-cache / temp lifecycle (TTL sweep).
import { describe, expect, it } from "vitest";

import {
  DEFAULT_DERIVED_CACHE_TTL_MS,
  isDerivedCacheEntryExpired,
  selectExpiredDerivedCacheEntries,
  selectLiveDerivedCacheEntries,
  type DerivedCacheEntry,
} from "./derived-cache-lifecycle.js";

const HOUR = 60 * 60 * 1000;

function entry(key: string, createdAtMs: number): DerivedCacheEntry {
  return { key, createdAtMs };
}

describe("N09-09 I-11 derived-cache lifecycle (TTL)", () => {
  it("treats an entry as expired exactly at its TTL boundary", () => {
    const e = entry("sha256:" + "a".repeat(64), 1_000);
    expect(isDerivedCacheEntryExpired(e, 1_000 + DEFAULT_DERIVED_CACHE_TTL_MS - 1)).toBe(false);
    expect(isDerivedCacheEntryExpired(e, 1_000 + DEFAULT_DERIVED_CACHE_TTL_MS)).toBe(true);
  });

  it("sweeps only the expired entries, keeping live ones", () => {
    const entries = [entry("old", 0), entry("fresh", 10 * HOUR), entry("boundary", 5 * HOUR)];
    const now = 24 * HOUR;
    const expired = selectExpiredDerivedCacheEntries(entries, now, 24 * HOUR);
    expect(expired.map((e) => e.key)).toEqual(["old"]);
    expect(selectLiveDerivedCacheEntries(entries, now, 24 * HOUR).map((e) => e.key)).toEqual([
      "fresh",
      "boundary",
    ]);
  });

  it("leaves no entry older than the TTL after repeated render cycles", () => {
    // Simulate several render cycles producing derived-cache entries, then sweep.
    const entries: DerivedCacheEntry[] = [];
    for (let cycle = 0; cycle < 10; cycle += 1) {
      entries.push(entry(`cycle-${cycle}`, cycle * 10 * HOUR));
    }
    const now = 95 * HOUR;
    const survivors = selectLiveDerivedCacheEntries(entries, now, 24 * HOUR);
    expect(survivors.every((e) => now - e.createdAtMs < 24 * HOUR)).toBe(true);
    expect(selectExpiredDerivedCacheEntries(survivors, now, 24 * HOUR)).toEqual([]);
    expect(survivors.length).toBeGreaterThan(0);
  });

  it("rejects a non-positive or non-finite TTL and a bad clock", () => {
    const e = entry("k", 0);
    for (const ttl of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => isDerivedCacheEntryExpired(e, 1000, ttl)).toThrowError(TypeError);
    }
    expect(() => isDerivedCacheEntryExpired(e, -5)).toThrowError(TypeError);
    expect(() => selectExpiredDerivedCacheEntries([e], Number.NaN)).toThrowError(TypeError);
  });
});
