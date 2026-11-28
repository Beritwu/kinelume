// N06-05-contact-sheet-generator — untrusted-content escaping (I-6).
//
// ARCHITECTURE.md §3 I-6 / the node §3/§6/§8 requirement: any dynamic string that
// reaches the contact-sheet output metadata (frame-source description, `checkId`,
// file name, ...) is potentially untrusted and MUST be XML/HTML escaped before it
// is embedded in an image, a sidecar JSON file, or (later, in N08/N09) the MCP App
// View. This generator is the DATA SOURCE; producing un-escaped content here would
// push the hardening problem downstream, which the node forbids.
//
// `&` is escaped first so the entity ampersands introduced for the other
// characters are never re-escaped (no double-escaping).
//
// Pure function: no I/O, no globals, no regex state (all patterns are non-global
// literals replaced once).

const ESCAPE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["&", "&amp;"],
  ["<", "&lt;"],
  [">", "&gt;"],
  ['"', "&quot;"],
  ["'", "&#39;"],
];

/**
 * XML/HTML-escape a dynamic string for safe embedding (I-6).
 *
 * Replaces `& < > " '` with their character entities. The operation is
 * idempotent-safe for already-escaped input because only raw characters are
 * matched (`&amp;` becomes `&amp;amp;` — still inert, never executable).
 */
export function escapeUntrustedText(value: string): string {
  let escaped = value;
  for (const [plain, entity] of ESCAPE_PAIRS) {
    escaped = escaped.split(plain).join(entity);
  }
  return escaped;
}

/**
 * Escape every string value of a flat metadata record, leaving non-strings
 * untouched. Used to sanitize a sidecar description object before it is
 * serialized (node §6 "伴随 JSON 描述文件").
 */
export function escapeUntrustedMetadata(
  record: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = typeof value === "string" ? escapeUntrustedText(value) : value;
  }
  return out;
}
