// FP28-asset-schema-media-cas — the extended Asset descriptor and its validator
// (ACR-FACTORY-FP28-001 §6.1; node document §6 item 1).
//
// The persisted Asset record carries the extended schema the research recorded as
// missing (MF002-17): the kind taxonomy (see ./kinds.ts), a `source` provenance
// token, declared `license` / `attribution`, and a `schemaHash` for `data`
// assets. `license` and `attribution` are DECLARED here only; the gate that
// enforces them belongs to FP29 (ACR approval condition). The Asset is EXTENDED,
// not split — the eight-entity set is unchanged.
import { isCasHash } from "../cas/hash.js";
import { MediaAssetError } from "./errors.js";
import { ASSET_KINDS, isAssetKind, type AssetKind } from "./kinds.js";

/** Provenance of verified bytes, independent of machine paths and temporary provider URLs. */
export interface AssetSource {
  readonly type: "local-file" | "generated";
  /** A local basename or the content address of generated-media provenance. */
  readonly ref: string;
}

/**
 * The extended, persisted Asset record. `mediaType` / `sizeBytes` / `source` are
 * `null` for a legacy pre-FP28 row (an asset registered at project creation,
 * before any verified byte ingest).
 */
export interface AssetDescriptor {
  /** The `sha256:<64 lowercase hex>` content address. */
  readonly id: string;
  readonly projectId: string;
  readonly kind: AssetKind;
  readonly mediaType: string | null;
  readonly sizeBytes: number | null;
  readonly source: AssetSource | null;
  /** Declared only (gated by FP29). */
  readonly license: string | null;
  /** Declared only (gated by FP29). */
  readonly attribution: string | null;
  /** Required for `data` assets; the content address of the data schema. */
  readonly schemaHash: string | null;
  readonly meta: Record<string, unknown> | null;
  readonly createdAt: string | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function fail(message: string): never {
  throw new MediaAssetError("INGEST_INVALID_INPUT", message);
}

/**
 * Validates `value` as an {@link AssetDescriptor}, fail-closed on the first
 * violation: a closed shape, a known kind, a content-addressed id, string
 * license/attribution when present, and a real `sha256:` `schemaHash` for every
 * `data` asset.
 */
export function assertAssetDescriptor(value: unknown): asserts value is AssetDescriptor {
  if (!isPlainObject(value)) fail("an Asset descriptor must be an object.");
  const allowed = new Set([
    "id",
    "projectId",
    "kind",
    "mediaType",
    "sizeBytes",
    "source",
    "license",
    "attribution",
    "schemaHash",
    "meta",
    "createdAt",
  ]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(`/${key} is not a recognised Asset descriptor field.`);
  }
  if (typeof value["id"] !== "string" || !isCasHash(value["id"])) {
    fail(`/id must be a "sha256:<64 lowercase hex>" content address.`);
  }
  if (typeof value["projectId"] !== "string" || value["projectId"].length === 0) {
    fail("/projectId must be a non-empty string.");
  }
  if (!isAssetKind(value["kind"])) {
    fail(`/kind must be one of ${ASSET_KINDS.join(", ")}.`);
  }
  for (const field of ["mediaType", "license", "attribution", "schemaHash", "createdAt"] as const) {
    const fieldValue = value[field];
    if (fieldValue !== null && fieldValue !== undefined && typeof fieldValue !== "string") {
      fail(`/${field} must be a string or null.`);
    }
  }
  if (value["sizeBytes"] !== null && value["sizeBytes"] !== undefined) {
    if (
      typeof value["sizeBytes"] !== "number" ||
      !Number.isSafeInteger(value["sizeBytes"]) ||
      value["sizeBytes"] < 0
    ) {
      fail("/sizeBytes must be a non-negative safe integer or null.");
    }
  }
  if (value["source"] !== null && value["source"] !== undefined) {
    const source = value["source"];
    if (
      !isPlainObject(source) ||
      (source["type"] !== "local-file" && source["type"] !== "generated")
    ) {
      fail("Expected a local-file or generated source reference.");
    }
    if (source["type"] === "generated" && !isCasHash(source["ref"]))
      fail("Generated source requires its provenance hash.");
    if (typeof source["ref"] !== "string" || source["ref"].length === 0) {
      fail("/source.ref must be a non-empty flat token.");
    }
  }
  if (value["meta"] !== null && value["meta"] !== undefined && !isPlainObject(value["meta"])) {
    fail("/meta must be an object or null.");
  }
  if (value["kind"] === "data") {
    if (typeof value["schemaHash"] !== "string" || !isCasHash(value["schemaHash"])) {
      fail('a "data" asset requires a "sha256:<64 lowercase hex>" schemaHash.');
    }
  }
}
