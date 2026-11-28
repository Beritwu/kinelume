// N08-04-mcp-app-ui-view — the Content-Security-Policy of the single UI View.
//
// Authority: docs/construction/ARCHITECTURE.md §3 `I-6` (不受信内容加固): the MCP
// App View MUST declare a complete CSP, explicitly including `connect-src`; the
// policy is a compliance-level, day-one invariant. `AI-03` additionally forbids a
// second UI runtime, so the policy locks `frame-src`/`worker-src` to `'none'`.
//
// The policy is data plus a fail-closed validator, not a comment: `assertCspComplete`
// throws unless `default-src` is exactly `'none'`, `script-src` (without
// `'unsafe-inline'`/`'unsafe-eval'`), the resource directives `connect-src`/`img-src`
// (non-wildcard, same-origin only), the disabled directives, a locked `base-uri` and
// `frame-ancestors` are all present and restrictive. The serialized string is emitted
// both as a `<meta http-equiv>` tag and as the response header by `document.ts`; the
// default-deny `permissions` intent is emitted as a `Permissions-Policy` header.

/** The HTTP response header carrying the policy. */
export const CSP_HEADER_NAME = "Content-Security-Policy";

/** The `<meta http-equiv>` value carrying the same policy. */
export const CSP_META_EQUIV = "Content-Security-Policy";

/** The only `default-src` a deny-by-default View policy may declare (`I-6`). */
export const CSP_DENY_DEFAULT_SOURCE = "'none'";

/** Directives that must exist for the policy to be considered complete (`I-6`). */
export const CSP_REQUIRED_DIRECTIVES = [
  "default-src",
  "script-src",
  "connect-src",
  "img-src",
  "base-uri",
  "frame-ancestors",
] as const;

/**
 * Resource directives that fetch content; their sources must stay inside the
 * View origin so no embedded reference can reach an arbitrary domain (`I-6`,
 * SSRF defence). `data:`/`sha256:`/`'self'` are permitted; a wildcard or any
 * network scheme/origin is rejected.
 */
export const CSP_RESOURCE_DIRECTIVES = ["connect-src", "img-src", "media-src"] as const;

/**
 * Directives that must be fully disabled (`'none'`) in the single-runtime View
 * (`I-6`/`AI-03`): nested frames/plugins/workers, form submission and manifest.
 */
export const CSP_DISABLED_DIRECTIVES = [
  "frame-src",
  "object-src",
  "worker-src",
  "form-action",
  "manifest-src",
] as const;

/** The only `base-uri` sources allowed: none, or the View's own origin (`I-6`). */
export const CSP_BASE_URI_ALLOWED = ["'none'", "'self'"] as const;

/** Script sources that must never appear in `script-src` (`I-6`). */
export const CSP_FORBIDDEN_SCRIPT_SOURCES = ["'unsafe-inline'", "'unsafe-eval'"] as const;

/** The HTTP response header for the document's permissions policy. */
export const PERMISSIONS_POLICY_HEADER_NAME = "Permissions-Policy";

/**
 * Browser features the View must never be granted (`I-6`): each is explicitly
 * denied so the protocol's default-deny `permissions` intent is declared, not
 * merely implied by the Host sandbox.
 */
export const CSP_DENIED_PERMISSIONS = [
  "camera",
  "microphone",
  "geolocation",
  "clipboard-write",
] as const;

/** A serialized CSP: an ordered map of directive name -> source list. */
export interface CspPolicy {
  readonly directives: Readonly<Record<string, readonly string[]>>;
}

/** A response-header pair (`name` + serialized `value`). */
export interface CspHeader {
  readonly name: string;
  readonly value: string;
}

/** Raised when a policy violates `I-6`. */
export class CspError extends Error {
  readonly code = "csp-incomplete";

  constructor(message: string) {
    super(message);
    this.name = "CspError";
  }
}

/** Inputs for {@link buildViewCsp}. */
export interface BuildCspOptions {
  /** The per-response script/style nonce (never a static value). */
  readonly nonce: string;
  /** The Host origin allowed to frame the View (`frame-ancestors`); defaults to `'self'`. */
  readonly hostOrigin?: string;
}

/**
 * Build the View's complete CSP. Every directive is explicit: there is no
 * wildcard and no external origin in `connect-src` (the single JSON-RPC channel is
 * same-origin), and `frame-src`/`worker-src`/`object-src` are `'none'` so no
 * panel can become a nested app (`AI-03`).
 */
export function buildViewCsp(options: BuildCspOptions): CspPolicy {
  const nonceSource = `'nonce-${options.nonce}'`;
  const frameAncestors =
    options.hostOrigin !== undefined && options.hostOrigin.length > 0
      ? options.hostOrigin
      : "'self'";

  return {
    directives: {
      "default-src": ["'none'"],
      "script-src": ["'self'", nonceSource],
      "style-src": ["'self'", nonceSource],
      "img-src": ["'self'", "data:"],
      "media-src": ["data:"],
      "connect-src": ["'self'"],
      "frame-ancestors": [frameAncestors],
      "frame-src": ["'none'"],
      "object-src": ["'none'"],
      "base-uri": ["'none'"],
      "form-action": ["'none'"],
      "worker-src": ["'none'"],
      "manifest-src": ["'none'"],
    },
  };
}

/** Serialize a policy to the `directive source source; directive ...` form. */
export function serializeCsp(policy: CspPolicy): string {
  return Object.entries(policy.directives)
    .map(([directive, sources]) =>
      sources.length === 0 ? directive : `${directive} ${sources.join(" ")}`,
    )
    .join("; ");
}

function isWildcard(source: string): boolean {
  return source === "*" || source.includes("*");
}

function isNetworkSchemeSource(source: string): boolean {
  return /^(?:https?|wss?|ftp|file):/i.test(source);
}

/**
 * Fail closed unless the policy satisfies `I-6`:
 *   - every required directive is present and non-empty;
 *   - `default-src` is exactly `'none'` (deny by default);
 *   - `script-src` contains neither `'unsafe-inline'` nor `'unsafe-eval'`;
 *   - every resource directive (`connect-src`, `img-src`) is non-wildcard and
 *     names no external network scheme/origin (SSRF defence);
 *   - the disabled directives (`frame-src`/`object-src`/`worker-src`/
 *     `form-action`/`manifest-src`) are exactly `'none'`;
 *   - `base-uri` is `'none'` or `'self'` (never a wildcard or external origin).
 */
export function assertCspComplete(policy: CspPolicy): void {
  for (const directive of CSP_REQUIRED_DIRECTIVES) {
    const sources = policy.directives[directive];
    if (sources === undefined || sources.length === 0) {
      throw new CspError(`CSP is missing required directive ${directive} (I-6)`);
    }
  }

  const defaultSources = policy.directives["default-src"] ?? [];
  if (defaultSources.length !== 1 || defaultSources[0] !== CSP_DENY_DEFAULT_SOURCE) {
    throw new CspError(`CSP default-src must be exactly ${CSP_DENY_DEFAULT_SOURCE} (I-6)`);
  }

  const scriptSources = policy.directives["script-src"] ?? [];
  for (const forbidden of CSP_FORBIDDEN_SCRIPT_SOURCES) {
    if (scriptSources.includes(forbidden)) {
      throw new CspError(`CSP script-src must not contain ${forbidden} (I-6)`);
    }
  }

  for (const directive of CSP_RESOURCE_DIRECTIVES) {
    const sources = policy.directives[directive] ?? [];
    for (const source of sources) {
      if (isWildcard(source)) {
        throw new CspError(`CSP ${directive} must not be a wildcard (I-6): ${source}`);
      }
      if (isNetworkSchemeSource(source)) {
        throw new CspError(`CSP ${directive} must not name an external origin (I-6): ${source}`);
      }
    }
  }

  for (const directive of CSP_DISABLED_DIRECTIVES) {
    const sources = policy.directives[directive] ?? [];
    if (sources.length !== 1 || sources[0] !== "'none'") {
      throw new CspError(`CSP ${directive} must be exactly 'none' (I-6)`);
    }
  }

  const baseUriSources = policy.directives["base-uri"] ?? [];
  for (const source of baseUriSources) {
    if (!CSP_BASE_URI_ALLOWED.includes(source as (typeof CSP_BASE_URI_ALLOWED)[number])) {
      throw new CspError(`CSP base-uri must be 'none' or 'self' (I-6): ${source}`);
    }
  }
}

/** Build the serialized response header for a policy. */
export function buildCspHeader(policy: CspPolicy): CspHeader {
  return { name: CSP_HEADER_NAME, value: serializeCsp(policy) };
}

/** Build the document's `Permissions-Policy`, explicitly denying every feature. */
export function buildPermissionsPolicy(): CspHeader {
  return {
    name: PERMISSIONS_POLICY_HEADER_NAME,
    value: CSP_DENIED_PERMISSIONS.map((feature) => `${feature}=()`).join(", "),
  };
}
