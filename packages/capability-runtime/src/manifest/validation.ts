// Startup validation for the Capability Manifest (N03-01-capability-manifest-schema).
//
// Satisfies docs/construction/ARCHITECTURE.md §2.2 AI-08 (Capability 接口契约)
// and docs/research/motion-mcp-arch-review/05-capability-runtime-evaluation.md
// §4.2: the static manifest is validated at startup and a failure refuses
// startup (fail-closed, no partial load).
//
// This validator is pure: it inspects only the value it is handed. It performs
// no filesystem access, no dynamic loading, and no code interpretation, so it
// introduces no code-execution channel (ARCHITECTURE.md §3 I-1, §4 I-9).

import type {
  CapabilityImplementationStatus,
  CapabilityKind,
  CapabilityManifest,
  CapabilityManifestEntry,
  ManifestValidationIssue,
  ManifestValidationResult,
} from "./contract.js";
import { CAPABILITY_IMPLEMENTATION_STATUSES, CAPABILITY_KINDS } from "./contract.js";

// Strict SemVer 2.0.0 shape for a manifest entry `version`. The frozen IR
// field `CapabilityInvocation.version` only requires a non-empty string; the
// manifest may be stricter without widening or contradicting that contract.
const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const ENTRY_REQUIRED_FIELDS: readonly (keyof CapabilityManifestEntry)[] = [
  "id",
  "kind",
  "version",
  "definitionRef",
];

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isCapabilityKind(value: unknown): value is CapabilityKind {
  return (
    typeof value === "string" &&
    (CAPABILITY_KINDS as readonly string[]).includes(value)
  );
}

function isCapabilityImplementationStatus(
  value: unknown,
): value is CapabilityImplementationStatus {
  return (
    typeof value === "string" &&
    (CAPABILITY_IMPLEMENTATION_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Validate a manifest for startup.
 *
 * Checks, in order: the container shape (`schemaVersion` non-empty string,
 * `entries` an array), then each entry's required fields/types, its `kind`
 * enum membership, its SemVer `version`, and — finally — global `id`
 * uniqueness against every previously accepted entry.
 *
 * Every discovered issue is collected (not just the first) so a caller can
 * report a complete diagnostic. Fail-closed: if any issue exists the result
 * is `{ valid: false, entries: [], issues }`; a manifest never partially
 * loads. On success the result is `{ valid: true, entries, issues: [] }`.
 *
 * The parameter is typed as {@link CapabilityManifest} to match node §9's
 * interface, but the body re-checks every field at runtime because at startup
 * the value originates from persisted/build-time data and must not be trusted
 * on the strength of a TypeScript annotation.
 */
export function validateManifestAtStartup(
  manifest: CapabilityManifest,
): ManifestValidationResult {
  const issues: ManifestValidationIssue[] = [];

  if (typeof manifest !== "object" || manifest === null) {
    return {
      valid: false,
      entries: [],
      issues: [
        { path: "", message: "manifest must be a non-null object" },
      ],
    };
  }

  const schemaVersion = (manifest as { schemaVersion?: unknown }).schemaVersion;
  if (!isNonEmptyString(schemaVersion)) {
    issues.push({
      path: "schemaVersion",
      message: "manifest.schemaVersion must be a non-empty string",
    });
  }

  const rawEntries = (manifest as { entries?: unknown }).entries;
  if (!Array.isArray(rawEntries)) {
    issues.push({
      path: "entries",
      message: "manifest.entries must be an array",
    });
    return { valid: false, entries: [], issues };
  }

  const accepted: CapabilityManifestEntry[] = [];
  const seenIds = new Set<string>();

  rawEntries.forEach((rawEntry: unknown, index: number) => {
    const base = `entries[${index}]`;

    if (typeof rawEntry !== "object" || rawEntry === null) {
      issues.push({
        path: base,
        message: `${base} must be a non-null object`,
      });
      return;
    }

    const entry = rawEntry as Record<string, unknown>;

    // Required fields must be present and non-empty. Report each missing /
    // malformed field with its precise path so the diagnostic names both the
    // field and the entry (AC2).
    let missingRequired = false;
    for (const field of ENTRY_REQUIRED_FIELDS) {
      if (!isNonEmptyString(entry[field])) {
        issues.push({
          path: `${base}.${field}`,
          message: isNonEmptyString(entry["id"])
            ? `${base}.${field} is required and must be a non-empty string (entry id "${String(entry["id"])}")`
            : `${base}.${field} is required and must be a non-empty string`,
        });
        missingRequired = true;
      }
    }
    if (missingRequired) {
      return;
    }

    const id = entry["id"] as string;
    const kind = entry["kind"];
    const version = entry["version"] as string;
    const definitionRef = entry["definitionRef"] as string;
    const implementationStatus = entry["implementationStatus"];

    // `kind` must be one of the closed enum values (AC/§10: bad kind rejected).
    if (!isCapabilityKind(kind)) {
      issues.push({
        path: `${base}.kind`,
        message: `${base}.kind must be one of ${CAPABILITY_KINDS.map((k) => `"${k}"`).join(" | ")} (entry id "${id}"), got ${JSON.stringify(kind)}`,
      });
      return;
    }

    // `implementationStatus` is REQUIRED and must be one of the closed enum
    // values (FP07; ACR-FACTORY-FP07-001 §6 item 3). A missing/unknown status is
    // refused so a manifest can never present an unclassified capability to a
    // production assembly.
    if (!isCapabilityImplementationStatus(implementationStatus)) {
      issues.push({
        path: `${base}.implementationStatus`,
        message:
          `${base}.implementationStatus is required and must be one of ` +
          `${CAPABILITY_IMPLEMENTATION_STATUSES.map((s) => `"${s}"`).join(" | ")} (entry id "${id}"), ` +
          `got ${JSON.stringify(implementationStatus)}`,
      });
      return;
    }

    // `version` must be SemVer (node §9). Reported with the entry id.
    if (!SEMVER_PATTERN.test(version)) {
      issues.push({
        path: `${base}.version`,
        message: `${base}.version must be a SemVer string (entry id "${id}"), got ${JSON.stringify(version)}`,
      });
      return;
    }

    // Global uniqueness of `id` (AC3/§10: duplicate id rejected).
    if (seenIds.has(id)) {
      issues.push({
        path: `${base}.id`,
        message: `${base}.id duplicates an earlier entry id "${id}"`,
      });
      return;
    }
    seenIds.add(id);

    accepted.push(
      Object.freeze({ id, kind, version, definitionRef, implementationStatus }),
    );
  });

  if (issues.length > 0) {
    return { valid: false, entries: [], issues };
  }

  return {
    valid: true,
    entries: Object.freeze(accepted),
    issues: [],
  };
}
