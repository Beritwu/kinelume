// N08-04-mcp-app-ui-view — untrusted-content hardening for the single UI View.
//
// Authority: docs/construction/ARCHITECTURE.md §3 `I-6` (不受信内容加固): dynamic
// fields rendered from Core/Capability/Verifier output MUST be XML/HTML-escaped,
// and embedded external network references MUST be blocked (SSRF defence). This
// module is the View-side implementation of that invariant; it is pure (no I/O,
// no DOM, no renderer name) so it can be unit-tested in a Node environment and
// reused by the panel renderer.
//
// Two responsibilities:
//   1. {@link escapeHtml} / {@link escapeAttribute} — encode every dynamic field
//      before it is interpolated into the View's HTML (no `dangerouslySetInnerHTML`
//      equivalent path exists anywhere in this package).
//   2. {@link isExternalNetworkReference} / {@link sanitizeResourceReference} —
//      decide whether a model/user-provided string may be used as an element
//      source (`<img src>`, ...). Only same-origin relative references and
//      content-addressed `sha256:` handles are allowed; every remote URL, scheme
//      (`http:`/`https:`/`data:`/`javascript:`/...), protocol-relative `//host`
//      and UNC path is rejected so it can never be concatenated into an external
//      `src`.

/** The five HTML special characters, encoded in a single pass. */
const HTML_ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Escape a dynamic value for interpolation into an HTML text node or a quoted
 * attribute. The five special characters are encoded; `&` is encoded first by
 * the single-pass regex so no double-encoding occurs.
 */
export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, (character) => HTML_ENTITIES[character] ?? character);
}

/**
 * Escape a dynamic value for use inside a double-quoted HTML attribute. Identical
 * to {@link escapeHtml} (it encodes both quote styles), exposed under a distinct
 * name so call sites document their intent.
 */
export function escapeAttribute(value: unknown): string {
  return escapeHtml(value);
}

/** Escape a dynamic value for an XML text node (the XML five, same set). */
export function escapeXml(value: unknown): string {
  return escapeHtml(value);
}

/** Characters that make a resource reference unsafe regardless of scheme. */
const UNSAFE_RESOURCE_CHARACTERS: ReadonlySet<string> = new Set(["<", ">", '"', "'", "`", "\\"]);

function hasUnsafeResourceCharacters(text: string): boolean {
  for (const character of text) {
    if (UNSAFE_RESOURCE_CHARACTERS.has(character)) {
      return true;
    }
    if (/\s/.test(character)) {
      return true;
    }
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20) {
      return true;
    }
  }
  return false;
}

/**
 * True when `raw` is (or may resolve to) a network resource outside the View's
 * own origin, or carries an executable/dangerous scheme. Only same-origin
 * relative references and the `sha256:` CAS handle form are considered internal.
 *
 * Rejected: any `scheme:` other than `sha256:` (covers `http`/`https`/`ws`/
 * `wss`/`ftp`/`file`/`data`/`blob`/`javascript`/`vbscript`), protocol-relative
 * `//host`, UNC `\\host`, and any reference containing whitespace, quotes,
 * angle brackets or control characters.
 */
export function isExternalNetworkReference(raw: unknown): boolean {
  if (typeof raw !== "string") {
    return false;
  }
  const text = raw.trim();
  if (text.length === 0) {
    return false;
  }
  if (hasUnsafeResourceCharacters(text)) {
    return true;
  }
  if (text.startsWith("//")) {
    // Protocol-relative reference: inherits the page scheme and points at a host.
    return true;
  }
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(text);
  if (match === null) {
    // A plain relative path (or fragment/query) stays on the View origin.
    return false;
  }
  // The only allowed non-URL scheme is the content-addressed CAS handle.
  const schemeName = match[1] ?? "";
  return schemeName.toLowerCase() !== "sha256";
}

/** The outcome of {@link sanitizeResourceReference}. */
export interface SanitizedReference {
  readonly allowed: boolean;
  /** The reference to render when allowed; `null` when blocked. */
  readonly value: string | null;
  /** A short machine-readable reason (`same-origin`, `external-network-reference`, ...). */
  readonly reason: string;
}

/**
 * Decide whether a dynamic reference may be used as an element source. A blocked
 * reference yields `{allowed:false, value:null}` so the caller renders a neutral
 * placeholder instead of the untrusted string — the external URL never reaches
 * the DOM.
 */
export function sanitizeResourceReference(raw: unknown): SanitizedReference {
  if (raw === undefined || raw === null || String(raw).length === 0) {
    return { allowed: false, value: null, reason: "empty" };
  }
  const text = String(raw).trim();
  if (text.length === 0) {
    return { allowed: false, value: null, reason: "empty" };
  }
  if (isExternalNetworkReference(text)) {
    return { allowed: false, value: null, reason: "external-network-reference" };
  }
  return { allowed: true, value: text, reason: "same-origin" };
}
