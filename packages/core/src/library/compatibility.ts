// S1 — the real library compatibility evaluator.
//
// Current M3 only compared `requires.adapterId`/`requires.rigFamily` membership
// and silently ignored `requires.minAdapterBuild`. S1 makes every declared
// requirement executable and fail-closed:
//   * adapterId            — must be present in the host adapter list;
//   * minAdapterBuild      — real numeric/semver comparison against the host
//                            adapter build (missing host build fails closed);
//   * componentVersions    — exact version match for every named capability;
//   * rigFamily            — must be present in the host rig families;
//   * requiredFeatures     — every feature must be present in the host features.
//
// A requirement that cannot be compared is a refusal, never a silent pass.

import type { LibraryHostCompatibility, LibraryRequires, LibraryRequiresV2 } from "./contract.js";

export interface LibraryCompatibilityResult {
  readonly compatible: boolean;
  readonly reasons: readonly string[];
}

export interface NormalizedLibraryRequires {
  readonly adapterId?: string;
  readonly minAdapterBuild?: string;
  readonly componentVersions?: Readonly<Record<string, string>>;
  readonly rigFamily?: string;
  readonly requiredFeatures?: readonly string[];
  readonly schemaVersion?: number;
}

/** Normalize a V1 or V2 `requires` block into the comparable shape. */
export function normalizeLibraryRequires(
  requires: LibraryRequires | LibraryRequiresV2 | undefined,
): NormalizedLibraryRequires {
  if (requires === undefined) return Object.freeze({});
  const extended = requires as LibraryRequiresV2;
  return Object.freeze({
    ...(requires.adapterId !== undefined ? { adapterId: requires.adapterId } : {}),
    ...(requires.minAdapterBuild !== undefined
      ? { minAdapterBuild: requires.minAdapterBuild }
      : {}),
    ...(extended.componentVersions !== undefined
      ? { componentVersions: extended.componentVersions }
      : {}),
    ...(requires.rigFamily !== undefined ? { rigFamily: requires.rigFamily } : {}),
    ...(extended.requiredFeatures !== undefined
      ? { requiredFeatures: extended.requiredFeatures }
      : {}),
    ...(extended.schemaVersion !== undefined ? { schemaVersion: extended.schemaVersion } : {}),
  });
}

const BUILD_IDENTIFIER = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

interface ParsedBuild {
  readonly numbers: readonly number[];
  /** `null` means a final release (greater than any prerelease of the same core). */
  readonly prerelease: readonly string[] | null;
}

function parseBuild(value: string): ParsedBuild | null {
  const match = BUILD_IDENTIFIER.exec(value.trim());
  if (match === null) return null;
  const numbers = match[1]!
    .split(".")
    .map((part) => Number.parseInt(part, 10))
    .filter((part) => Number.isFinite(part));
  if (numbers.length === 0) return null;
  const prerelease = match[2] === undefined ? null : match[2].split(".");
  return { numbers, prerelease };
}

function compareNumbers(a: readonly number[], b: readonly number[]): number {
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

function comparePrerelease(a: readonly string[] | null, b: readonly string[] | null): number {
  if (a === null && b === null) return 0;
  // A final release sorts AFTER a prerelease (`1.0.0 > 1.0.0-rc.1`).
  if (a === null) return 1;
  if (b === null) return -1;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const left = a[index];
    const right = b[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) {
      const difference = Number(left) - Number(right);
      if (difference !== 0) return difference < 0 ? -1 : 1;
      continue;
    }
    // Numeric identifiers sort before alphanumeric identifiers (semver §11).
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

/**
 * Compare two build identifiers. Returns `-1`, `0`, `1`, or `null` when either
 * identifier is not a comparable numeric/semver build string (fail closed).
 */
export function compareBuildVersions(left: string, right: string): number | null {
  const a = parseBuild(left);
  const b = parseBuild(right);
  if (a === null || b === null) return null;
  const core = compareNumbers(a.numbers, b.numbers);
  if (core !== 0) return core;
  return comparePrerelease(a.prerelease, b.prerelease);
}

/** Evaluate every declared requirement against the real host capabilities. */
export function evaluateLibraryCompatibility(
  requires: LibraryRequires | LibraryRequiresV2 | undefined,
  host: LibraryHostCompatibility,
): LibraryCompatibilityResult {
  const normalized = normalizeLibraryRequires(requires);
  const reasons: string[] = [];

  if (normalized.adapterId !== undefined && !host.adapters.includes(normalized.adapterId)) {
    reasons.push(`host is missing required adapter ${JSON.stringify(normalized.adapterId)}`);
  }

  if (normalized.minAdapterBuild !== undefined) {
    if (host.adapterBuild === undefined) {
      reasons.push(
        `host does not declare an adapter build; cannot satisfy minAdapterBuild ${JSON.stringify(normalized.minAdapterBuild)}`,
      );
    } else {
      const comparison = compareBuildVersions(host.adapterBuild, normalized.minAdapterBuild);
      if (comparison === null) {
        reasons.push(
          `cannot compare host adapter build ${JSON.stringify(host.adapterBuild)} with minAdapterBuild ${JSON.stringify(normalized.minAdapterBuild)}`,
        );
      } else if (comparison < 0) {
        reasons.push(
          `host adapter build ${JSON.stringify(host.adapterBuild)} is older than required minAdapterBuild ${JSON.stringify(normalized.minAdapterBuild)}`,
        );
      }
    }
  }

  for (const [capabilityId, requiredVersion] of Object.entries(
    normalized.componentVersions ?? {},
  )) {
    const actualVersion = host.componentVersions?.[capabilityId];
    if (actualVersion === undefined) {
      reasons.push(
        `host does not declare component ${JSON.stringify(capabilityId)} version ${JSON.stringify(requiredVersion)}`,
      );
    } else if (actualVersion !== requiredVersion) {
      reasons.push(
        `host component ${JSON.stringify(capabilityId)} is version ${JSON.stringify(actualVersion)}, package requires ${JSON.stringify(requiredVersion)}`,
      );
    }
  }

  if (normalized.rigFamily !== undefined && !host.rigFamilies.includes(normalized.rigFamily)) {
    reasons.push(`host does not support rig family ${JSON.stringify(normalized.rigFamily)}`);
  }

  for (const feature of normalized.requiredFeatures ?? []) {
    if (!(host.features ?? []).includes(feature)) {
      reasons.push(`host does not provide required feature ${JSON.stringify(feature)}`);
    }
  }

  return Object.freeze({
    compatible: reasons.length === 0,
    reasons: Object.freeze(reasons),
  });
}
