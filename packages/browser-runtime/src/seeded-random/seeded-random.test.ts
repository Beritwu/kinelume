// N04-02 Seeded Random Contract — unit tests.
//
// Covers node document §10 (Tests Required) and the Given/When/Then acceptance
// criteria of §11. The reference implementation under test is `createSeededRandom`;
// the conformance suite is exercised against both the reference implementation
// (must pass) and a deliberately violating factory (must fail).
import { describe, expect, it } from "vitest";
import type { SeededRandom, SeededRandomFactory } from "./contract.js";
import { createSeededRandom } from "./impl.js";
import { runSeededRandomConformanceSuite, SeededRandomConformanceError } from "./conformance.js";

function collect(rng: SeededRandom, count: number, take: (rng: SeededRandom) => number): number[] {
  const values: number[] = [];
  for (let index = 0; index < count; index += 1) {
    values.push(take(rng));
  }
  return values;
}

describe("N04-02 seeded-random contract", () => {
  it("§11.1: same seed yields identical 100-value next() sequence across independent instances", () => {
    const first = collect(createSeededRandom("test-seed-42"), 100, (rng) => rng.next());
    const second = collect(createSeededRandom("test-seed-42"), 100, (rng) => rng.next());

    expect(second).toEqual(first);
  });

  it('§11.2: seed "a" and seed "b" differ within the first 10 next() values', () => {
    const sequenceA = collect(createSeededRandom("a"), 10, (rng) => rng.next());
    const sequenceB = collect(createSeededRandom("b"), 10, (rng) => rng.next());

    expect(sequenceA).not.toEqual(sequenceB);
  });

  it("§11.3: 1000 nextInt(0, 10) draws all stay within the inclusive interval", () => {
    const values = collect(createSeededRandom("bounds-seed"), 1000, (rng) => rng.nextInt(0, 10));

    expect(values).toHaveLength(1000);
    for (const value of values) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(10);
    }
  });

  it("§11.4: conformance suite fails a factory backed by global Math.random()", () => {
    const violatingFactory: SeededRandomFactory = (seed) => ({
      seed,
      next: () => Math.random(),
      nextInt: (min, max) => min + Math.floor(Math.random() * (max - min + 1)),
    });

    const report = runSeededRandomConformanceSuite(violatingFactory, { throwOnFailure: false });

    expect(report.passed).toBe(false);
    expect(report.failures.length).toBeGreaterThanOrEqual(1);
    expect(report.failures.map((failure) => failure.name)).toContain(
      "same-seed-produces-identical-next-sequence",
    );
    expect(() => runSeededRandomConformanceSuite(violatingFactory)).toThrow(
      SeededRandomConformanceError,
    );
  });

  it("nextInt boundary semantics are inclusive at both ends and reproducible", () => {
    const first = collect(createSeededRandom("boundary-seed"), 500, (rng) => rng.nextInt(3, 3));
    expect(first.every((value) => value === 3)).toBe(true);

    const oneShot = collect(createSeededRandom("z"), 50, (rng) => rng.nextInt(0, 1));
    const repeat = collect(createSeededRandom("z"), 50, (rng) => rng.nextInt(0, 1));
    expect(repeat).toEqual(oneShot);
    expect(oneShot.every((value) => value === 0 || value === 1)).toBe(true);
  });

  it("nextInt rejects non-integer and reversed bounds with RangeError", () => {
    const rng = createSeededRandom("reject-seed");

    expect(() => rng.nextInt(1.5, 3)).toThrow(RangeError);
    expect(() => rng.nextInt(5, 2)).toThrow(RangeError);
  });

  it("conformance suite passes for the reference implementation", () => {
    const report = runSeededRandomConformanceSuite(createSeededRandom);

    expect(report.passed).toBe(true);
    expect(report.failures).toEqual([]);
  });
});
