// N02-04 CAS-lite content addressing — content-hash format & digest helper.
//
// The four CAS-lite objects (node document §6.1) are addressed by a
// `sha256:<64 lowercase hex>` content hash. AI-10 keeps the actual bytes in the
// FS (referenced, never stored as a column); this node only defines the format
// and a validation seam — it reads and writes no files (node §8).
//
// Two hash sources are frozen (node §6.3):
//   - Source assets and Renderer native documents: SHA-256 over *raw bytes*.
//     These are computed by a future import flow, not here ("本节点不计算字节
//     哈希本身，只定义列与格式校验").
//   - Capability params and the derived cache key: SHA-256 over an in-memory
//     canonical TEXT serialization, for which {@link sha256Prefixed} is provided.
import { createHash } from "node:crypto";

/** Frozen content-address format shared by every CAS-lite object. */
export const CAS_HASH_PATTERN = /^sha256:[0-9a-f]{64}$/;

/** True when `value` is a well-formed `sha256:<64 lowercase hex>` handle. */
export function isCasHash(value: unknown): value is string {
  return typeof value === "string" && CAS_HASH_PATTERN.test(value);
}

/** Throws a `TypeError` unless `value` is a well-formed CAS handle. */
export function assertCasHash(value: unknown): asserts value is string {
  if (!isCasHash(value)) {
    throw new TypeError(
      `Expected a "sha256:<64 lowercase hex>" content hash, got ${JSON.stringify(value)}.`,
    );
  }
}

/** `sha256:<64 lowercase hex>` over the UTF-8 encoding of `text`. */
export function sha256Prefixed(text: string): string {
  const digest = createHash("sha256").update(text, "utf8").digest("hex");
  return `sha256:${digest}`;
}
