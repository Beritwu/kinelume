// N05-04 FFmpeg On-Demand Export — content addressing helpers.
//
// These are local to this package on purpose: `packages/export-ffmpeg` is in the
// renderer family, and `.dependency-cruiser.cjs` rule-C forbids the renderer
// family from importing `packages/project-store`. The `sha256:<hex>` format and
// canonical-JSON digest are re-derived here rather than imported, so no
// boundary is crossed. The format string is identical to the CAS-lite format.
import { createHash } from "node:crypto";

/** Canonical content-address form shared with the rest of the repo. */
export const CONTENT_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** True when `value` is a well-formed `sha256:<64 lowercase hex>` handle. */
export function isContentHash(value: unknown): value is string {
  return typeof value === "string" && CONTENT_HASH_PATTERN.test(value);
}

/** `sha256:<64 lowercase hex>` over arbitrary bytes. */
export function sha256OfBuffer(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/** `sha256:<64 lowercase hex>` over the UTF-8 encoding of `text`. */
export function sha256OfText(text: string): string {
  return sha256OfBuffer(Buffer.from(text, "utf8"));
}

/**
 * Deterministic JSON serialization with recursively sorted object keys.
 *
 * Two structurally equal timelines with different key insertion order must hash
 * identically, so the timeline hash N05-05 puts in the provenance receipt is
 * stable across producers. Non-finite numbers are rejected rather than silently
 * serialized to `null`, so an invalid timeline cannot produce a valid-looking
 * hash.
 */
export function canonicalJsonStringify(value: unknown): string {
  return serialize(value);
}

function serialize(value: unknown): string {
  if (value === null) return "null";
  const type = typeof value;
  if (type === "string") return JSON.stringify(value);
  if (type === "number") {
    if (!Number.isFinite(value as number)) {
      throw new TypeError("canonicalJsonStringify: non-finite number is not serializable");
    }
    return JSON.stringify(value);
  }
  if (type === "boolean") return value ? "true" : "false";
  if (type === "undefined") return "null";
  if (Array.isArray(value)) {
    return `[${value.map((item) => serialize(item)).join(",")}]`;
  }
  if (type === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const entries = keys.map(
      (key) => `${JSON.stringify(key)}:${serialize(record[key])}`,
    );
    return `{${entries.join(",")}}`;
  }
  throw new TypeError(`canonicalJsonStringify: unsupported value of type ${type}`);
}
