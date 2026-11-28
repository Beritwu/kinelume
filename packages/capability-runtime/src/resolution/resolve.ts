// Single-invocation Capability resolution + validation
// (N03-04-capability-resolution-validation).
//
// Given one frozen B′ IR `CapabilityInvocation` (node doc §6.1), resolve its
// structural kind from the capability manifest and delegate parameter-level
// checking to the owning registry:
//   - `kind: "primitive"` → N03-02 `validatePrimitiveCall(capabilityId, params)`;
//   - `kind: "pattern"`   → N03-03 `validatePattern(capabilityId, params)`,
//     where the invocation `params` are the Pattern's whitelist-restricted
//     override object (`"<stepIndex>.<paramName>"` keys).
//
// This function is PURE: it performs no write. Batch writing and per-Shot
// serialization live in ./resolver.ts (node doc §6.2/§6.3; ARCHITECTURE.md §7-1
// single-writer constraint).
//
// No field of the invocation is evaluated or interpreted (`ARCHITECTURE.md` §3
// I-1, §4 I-9): there is no code-interpretation channel here.

import type { CapabilityManifest } from "../manifest/index.js";
import { validatePrimitiveCall } from "../primitives/index.js";
import { validatePattern } from "../patterns/index.js";
import type {
  CapabilityInvocation,
  ResolutionResult,
  ValidationError,
} from "./contract.js";
import { buildResolutionManifest, findManifestEntry } from "./manifest.js";

/**
 * Derive the deterministic `invocationId` reported in a {@link ResolutionResult}.
 *
 * The frozen IR entity carries no id field, so the id is synthesized from the
 * invocation content. A batch additionally appends the submission index to keep
 * the ids unique within one batch.
 */
export function deriveInvocationId(
  invocation: CapabilityInvocation,
  index?: number,
): string {
  const capabilityId =
    typeof invocation?.capabilityId === "string"
      ? invocation.capabilityId
      : "<invalid>";
  const version =
    typeof invocation?.version === "string" ? invocation.version : "<invalid>";
  const base = `${capabilityId}@${version}`;
  return index === undefined ? base : `${base}#${index}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reject(
  invocationId: string,
  errors: readonly ValidationError[],
): ResolutionResult {
  return Object.freeze({
    invocationId,
    status: "rejected" as const,
    errors: Object.freeze([...errors]),
  });
}

function resolve(
  invocationId: string,
  resolvedKind: "primitive" | "pattern",
): ResolutionResult {
  return Object.freeze({
    invocationId,
    status: "resolved" as const,
    resolvedKind,
  });
}

/**
 * Resolve/validate one invocation against a supplied manifest and the live
 * registries, reporting under an explicit `invocationId`.
 *
 * Fail-closed: any shape problem, unknown capability id, version mismatch, or
 * parameter-contract violation yields `status: "rejected"` with structured
 * errors; otherwise `status: "resolved"` with the resolved kind.
 */
export function resolveInvocationAgainstManifest(
  invocation: CapabilityInvocation,
  invocationId: string,
  manifest: CapabilityManifest,
): ResolutionResult {
  if (!isRecord(invocation)) {
    return reject(invocationId, [
      { path: "invocation", message: "invocation must be a non-null object" },
    ]);
  }

  const capabilityId = invocation.capabilityId;
  if (typeof capabilityId !== "string" || capabilityId.length === 0) {
    return reject(invocationId, [
      {
        path: "capabilityId",
        message: "capabilityId is required and must be a non-empty string",
      },
    ]);
  }

  const version = invocation.version;
  if (typeof version !== "string" || version.length === 0) {
    return reject(invocationId, [
      {
        path: "version",
        message: "version is required and must be a non-empty string",
      },
    ]);
  }

  const params = invocation.params;
  if (!isRecord(params)) {
    return reject(invocationId, [
      { path: "params", message: "params must be a plain object" },
    ]);
  }

  const entry = findManifestEntry(manifest, capabilityId);
  if (entry === undefined) {
    return reject(invocationId, [
      {
        path: "capabilityId",
        message: `capability "${capabilityId}" is not a registered capability family`,
      },
    ]);
  }

  if (entry.version !== version) {
    return reject(invocationId, [
      {
        path: "version",
        message:
          `capability "${capabilityId}" is registered at version ` +
          `${JSON.stringify(entry.version)}, got ${JSON.stringify(version)}`,
      },
    ]);
  }

  if (entry.kind === "primitive") {
    const result = validatePrimitiveCall(capabilityId, params);
    if (!result.valid) {
      return reject(
        invocationId,
        result.issues.map((issue) => ({
          path: issue.path,
          message: issue.message,
        })),
      );
    }
    return resolve(invocationId, "primitive");
  }

  const result = validatePattern(capabilityId, params);
  if (!result.valid) {
    return reject(
      invocationId,
      result.issues.map((issue) => ({
        path: issue.path,
        message: issue.message,
      })),
    );
  }
  return resolve(invocationId, "pattern");
}

/**
 * Resolve/validate one `CapabilityInvocation` (node doc §6.1).
 *
 * Pure and side-effect free: it reads only the live capability registries and
 * never writes Project state. `resolveBatchSerialized` (./resolver.ts) uses this
 * same logic per item before deciding whether to write the batch.
 */
export function resolveCapabilityInvocation(
  invocation: CapabilityInvocation,
): ResolutionResult {
  return resolveInvocationAgainstManifest(
    invocation,
    deriveInvocationId(invocation),
    buildResolutionManifest(),
  );
}
