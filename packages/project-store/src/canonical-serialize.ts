// N02-03 project store revision model — canonical serialization.
//
// Implements node document §6.2 and the §9 `computeSnapshotHash` contract.
// Canonicalization is the precondition for a stable revision hash: it serializes
// a Project snapshot emitting object keys in the exact `properties` declaration
// order frozen by N02-01 (see docs/construction/proof/N02-01.md and
// packages/protocol/schema/*.schema.json). Two logically-identical snapshots that
// differ only in runtime key insertion order therefore canonicalize to the same
// string and hash identically.
//
// Open-ended sub-objects that N02-01 does not order (`Asset.meta`,
// `CapabilityInvocation.params`, `AcceptanceRef.params`) are ordered
// lexicographically by key so their serialization is deterministic too.
//
// N02-04 (CAS-lite) must reuse `computeSnapshotHash` rather than reimplementing
// this normalization (node §9).
import { createHash } from "node:crypto";

/** A Project + Shots snapshot as a plain JSON document (the N02-01 structure). */
export type ProjectSnapshot = Record<string, unknown>;

type FieldTransform = (value: unknown) => unknown;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reorders `value`'s keys: first the declared schema order, then any remaining
 * keys sorted lexicographically. Unknown keys only occur in open sub-objects;
 * typed entities declare `additionalProperties: false`, so the tail is empty.
 */
function orderFields(
  value: Record<string, unknown>,
  order: readonly string[],
  transforms: Record<string, FieldTransform> = {},
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of order) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      result[key] = transformField(value[key], transforms[key]);
    }
  }
  const extras = Object.keys(value)
    .filter((key) => !order.includes(key))
    .sort();
  for (const key of extras) {
    result[key] = transformField(value[key], transforms[key]);
  }
  return result;
}

function transformField(value: unknown, transform?: FieldTransform): unknown {
  return transform ? transform(value) : value;
}

function normalizeObject(
  value: unknown,
  order: readonly string[],
  transforms: Record<string, FieldTransform> = {},
): unknown {
  if (!isPlainObject(value)) {
    return value;
  }
  return orderFields(value, order, transforms);
}

/** Recursively sorts all keys of an open JSON object (N02-01 allows extras). */
function normalizeOpen(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeOpen);
  }
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      result[key] = normalizeOpen(value[key]);
    }
    return result;
  }
  return value;
}

function normalizeArray(value: unknown, item: (entry: unknown) => unknown): unknown {
  return Array.isArray(value) ? value.map(item) : value;
}

// -- Entity normalizers, each following its N02-01 `properties` declaration order --

function normalizeComposition(value: unknown): unknown {
  return normalizeObject(value, ["width", "height", "fps", "durationInFrames", "background"]);
}

function normalizeAsset(value: unknown): unknown {
  return normalizeObject(value, ["id", "kind", "uri", "meta"], { meta: normalizeOpen });
}

function normalizeShotTime(value: unknown): unknown {
  return normalizeObject(value, ["startFrame", "durationInFrames"]);
}

function normalizeEasing(value: unknown): unknown {
  return normalizeObject(value, ["type", "params"]);
}

function normalizeCapabilityTime(value: unknown): unknown {
  return normalizeObject(value, ["atFrame", "durationInFrames", "easing"], {
    easing: normalizeEasing,
  });
}

function normalizeCapabilityInvocation(value: unknown): unknown {
  return normalizeObject(
    value,
    [
      "capabilityId",
      "version",
      "instanceId",
      "groupId",
      "seedPolicy",
      "target",
      "params",
      "time",
      "seed",
    ],
    {
      params: normalizeOpen,
      time: normalizeCapabilityTime,
    },
  );
}

function normalizeRendererBinding(value: unknown): unknown {
  return normalizeObject(value, ["rendererId", "document", "deterministic"], {
    document: (document) => normalizeObject(document, ["kind", "ref"]),
    deterministic: (deterministic) => normalizeObject(deterministic, ["seed", "glBackend"]),
  });
}

function normalizeEscapeHatch(value: unknown): unknown {
  return normalizeObject(value, ["rendererId", "documentRef"]);
}

function normalizeAcceptanceRef(value: unknown): unknown {
  return normalizeObject(value, ["specId", "params"], { params: normalizeOpen });
}

function normalizeProvenance(value: unknown): unknown {
  return normalizeObject(value, ["parentRev", "parentShotRev"]);
}

function normalizeShot(value: unknown): unknown {
  return normalizeObject(
    value,
    [
      "id",
      "order",
      "time",
      "renderer",
      "capability",
      "escapeHatch",
      "acceptance",
      "provenance",
      "libraryBindingRef",
    ],
    {
      time: normalizeShotTime,
      renderer: normalizeRendererBinding,
      capability: (entries) => normalizeArray(entries, normalizeCapabilityInvocation),
      escapeHatch: normalizeEscapeHatch,
      acceptance: (entries) => normalizeArray(entries, normalizeAcceptanceRef),
      provenance: normalizeProvenance,
      styleBinding: normalizeOpen,
    },
  );
}

function normalizeProject(value: unknown): unknown {
  return normalizeObject(value, ["schemaVersion", "id", "composition", "seed", "assets", "shots"], {
    composition: normalizeComposition,
    assets: (entries) => normalizeArray(entries, normalizeAsset),
    shots: (entries) => normalizeArray(entries, normalizeShot),
  });
}

/**
 * Produces the canonical JSON text of a Project snapshot. Same logical content
 * (ignoring runtime key order) always yields the same string, which is the input
 * to {@link computeSnapshotHash}.
 */
export function canonicalizeProjectSnapshot(snapshot: unknown): string {
  if (!isPlainObject(snapshot)) {
    throw new TypeError("canonicalizeProjectSnapshot expects a Project snapshot object.");
  }
  return JSON.stringify(normalizeProject(snapshot));
}

/**
 * `sha256:<64 lowercase hex>` over the canonical serialization of `snapshot`.
 * This is the frozen N02-03 §9 hash contract and the revision content address.
 */
export function computeSnapshotHash(snapshot: unknown): string {
  const digest = createHash("sha256")
    .update(canonicalizeProjectSnapshot(snapshot), "utf8")
    .digest("hex");
  return `sha256:${digest}`;
}
