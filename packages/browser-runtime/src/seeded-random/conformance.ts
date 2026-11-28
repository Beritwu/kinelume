// N04-02 Seeded Random Contract — conformance suite factory.
//
// Framework-agnostic: the suite runs checks against a supplied
// SeededRandomFactory and returns a structured report (and throws by default on
// failure), rather than registering tests against a specific test runner. This
// keeps `@motion/browser-runtime/seeded-random` free of a runtime test-framework
// dependency while still giving every adapter a single reusable conformance gate.
//
// The suite doubles as the runtime guard for the N04-02 §6.4
// 「禁止未播种随机」rule: a factory whose `next()` still delegates to the global
// `Math.random()` cannot satisfy the same-seed/same-sequence checks and therefore
// fails the suite.

import type { SeededRandom, SeededRandomFactory } from "./contract.js";

/** Outcome of one conformance check. */
export interface SeededRandomConformanceCheck {
  /** Stable, human-readable check identifier. */
  readonly name: string;
  /** Whether the check passed. */
  readonly passed: boolean;
  /** Human-readable evidence, including the first divergence where applicable. */
  readonly detail: string;
}

/** Structured result of a full conformance run. */
export interface SeededRandomConformanceReport {
  /** True only when every check passed. */
  readonly passed: boolean;
  /** All checks, in execution order. */
  readonly checks: readonly SeededRandomConformanceCheck[];
  /** The subset of {@link SeededRandomConformanceReport.checks} that failed. */
  readonly failures: readonly SeededRandomConformanceCheck[];
}

/** Tunable inputs for {@link runSeededRandomConformanceSuite}. */
export interface SeededRandomConformanceOptions {
  /** Seed used for the determinism / bounds checks. */
  readonly seedA?: string | number;
  /** A second seed expected to diverge from {@link seedA}. */
  readonly seedB?: string | number;
  /** Number of `next()` draws in the determinism / unit-interval checks. */
  readonly sequenceLength?: number;
  /** Number of leading `next()` draws compared for distinctness. */
  readonly distinctnessLength?: number;
  /** Inclusive lower bound for the `nextInt` bounds check. */
  readonly nextIntMin?: number;
  /** Inclusive upper bound for the `nextInt` bounds check. */
  readonly nextIntMax?: number;
  /** Number of `nextInt` draws in the bounds / determinism checks. */
  readonly nextIntIterations?: number;
  /** Throw a {@link SeededRandomConformanceError} on failure. Defaults to `true`. */
  readonly throwOnFailure?: boolean;
}

/** Thrown by {@link runSeededRandomConformanceSuite} when checks fail. */
export class SeededRandomConformanceError extends Error {
  /** The failing checks that caused this error. */
  readonly failures: readonly SeededRandomConformanceCheck[];

  constructor(failures: readonly SeededRandomConformanceCheck[]) {
    super(`SeededRandom conformance failed: ${failures.map((failure) => failure.name).join(", ")}`);
    this.name = "SeededRandomConformanceError";
    this.failures = failures;
  }
}

function draw(rng: SeededRandom, count: number, take: (rng: SeededRandom) => number): number[] {
  const values: number[] = [];
  for (let index = 0; index < count; index += 1) {
    values.push(take(rng));
  }
  return values;
}

function firstDivergenceIndex(a: readonly number[], b: readonly number[]): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    if (a[index] !== b[index]) {
      return index;
    }
  }
  return a.length === b.length ? -1 : length;
}

/**
 * Run the seeded-random conformance suite against `factory`.
 *
 * Checks performed:
 * 1. Same seed produces an identical `next()` sequence across two independent instances.
 * 2. Different seeds produce sequences that are not entirely identical.
 * 3. Every `next()` value lies in the half-open interval `[0, 1)`.
 * 4. Every `nextInt(min, max)` value is an integer in the closed interval `[min, max]`.
 * 5. Same seed produces an identical `nextInt` sequence across independent instances.
 *
 * @throws SeededRandomConformanceError when any check fails and `throwOnFailure` is not `false`.
 */
export function runSeededRandomConformanceSuite(
  factory: SeededRandomFactory,
  options: SeededRandomConformanceOptions = {},
): SeededRandomConformanceReport {
  const seedA = options.seedA ?? "seeded-random-conformance-a";
  const seedB = options.seedB ?? "seeded-random-conformance-b";
  const sequenceLength = options.sequenceLength ?? 100;
  const distinctnessLength = options.distinctnessLength ?? 10;
  const nextIntMin = options.nextIntMin ?? 0;
  const nextIntMax = options.nextIntMax ?? 10;
  const nextIntIterations = options.nextIntIterations ?? 1000;
  const throwOnFailure = options.throwOnFailure ?? true;

  const checks: SeededRandomConformanceCheck[] = [];

  const nextA = draw(factory(seedA), sequenceLength, (rng) => rng.next());
  const nextB = draw(factory(seedA), sequenceLength, (rng) => rng.next());
  const divergence = firstDivergenceIndex(nextA, nextB);
  checks.push({
    name: "same-seed-produces-identical-next-sequence",
    passed: divergence === -1,
    detail:
      divergence === -1
        ? `${sequenceLength} values identical across two independent instances (seed=${String(seedA)})`
        : `sequences diverge at index ${divergence} (seed=${String(seedA)})`,
  });

  const distinctA = nextA.slice(0, distinctnessLength);
  const distinctB = draw(factory(seedB), distinctnessLength, (rng) => rng.next());
  const distinct = firstDivergenceIndex(distinctA, distinctB) !== -1;
  checks.push({
    name: "different-seeds-produce-different-sequences",
    passed: distinct,
    detail: distinct
      ? `leading ${distinctnessLength} values differ between seed=${String(seedA)} and seed=${String(seedB)}`
      : `leading ${distinctnessLength} values are identical for distinct seeds`,
  });

  const unitInterval = nextA.every((value) => value >= 0 && value < 1);
  checks.push({
    name: "next-values-lie-in-unit-interval",
    passed: unitInterval,
    detail: unitInterval ? "all values in [0, 1)" : "at least one value outside [0, 1)",
  });

  const intValues = draw(factory(seedA), nextIntIterations, (rng) =>
    rng.nextInt(nextIntMin, nextIntMax),
  );
  const inBounds = intValues.every(
    (value) => Number.isInteger(value) && value >= nextIntMin && value <= nextIntMax,
  );
  checks.push({
    name: "nextInt-values-stay-in-inclusive-bounds",
    passed: inBounds,
    detail: inBounds
      ? `${nextIntIterations} integer values within [${nextIntMin}, ${nextIntMax}]`
      : `at least one value outside the inclusive interval [${nextIntMin}, ${nextIntMax}]`,
  });

  const intA = draw(factory(seedA), nextIntIterations, (rng) =>
    rng.nextInt(nextIntMin, nextIntMax),
  );
  const intB = draw(factory(seedA), nextIntIterations, (rng) =>
    rng.nextInt(nextIntMin, nextIntMax),
  );
  const intDivergence = firstDivergenceIndex(intA, intB);
  checks.push({
    name: "same-seed-produces-identical-nextInt-sequence",
    passed: intDivergence === -1,
    detail:
      intDivergence === -1
        ? `${nextIntIterations} nextInt values identical across two independent instances`
        : `nextInt sequences diverge at index ${intDivergence}`,
  });

  const failures = checks.filter((check) => !check.passed);
  const report: SeededRandomConformanceReport = {
    passed: failures.length === 0,
    checks,
    failures,
  };

  if (!report.passed && throwOnFailure) {
    throw new SeededRandomConformanceError(failures);
  }

  return report;
}
