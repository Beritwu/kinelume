// N08-04-mcp-app-ui-view — the single-iframe View document and its CSP response.
//
// Authority: docs/construction/ARCHITECTURE.md §2.1 `AI-03` (single iframe / single
// JSON-RPC) and §3 `I-6` (the CSP must be emitted with the resource response, not
// merely documented). This module assembles the ONE View document: exactly one
// application root, exactly one runtime bootstrap script (nonce-gated), no nested
// `<iframe>` (a panel may never become an independent app), and the complete CSP
// delivered BOTH as a `<meta http-equiv>` tag and as the response header returned
// alongside the HTML.

import {
  assertCspComplete,
  buildCspHeader,
  buildPermissionsPolicy,
  buildViewCsp,
  CSP_META_EQUIV,
  serializeCsp,
  type CspHeader,
} from "./csp.js";
import { escapeAttribute, escapeHtml } from "./escape.js";

/** Inputs for {@link buildViewDocument}. */
export interface ViewDocumentOptions {
  /** The per-response nonce for the single bootstrap script and the CSP. */
  readonly nonce: string;
  /** The Host origin allowed in `frame-ancestors`; defaults to `'self'`. */
  readonly hostOrigin?: string;
  readonly title?: string;
  /** The rendered panel fragment (from `panels.ts`); must contain no script/iframe. */
  readonly bodyHtml: string;
  /** Optional nonce-gated CSS stylesheet body (`<style nonce="...">`). */
  readonly styleCss?: string;
  /** Optional single-runtime script body (defaults to `VIEW_BOOTSTRAP_SCRIPT`; `AI-03`). */
  readonly bootstrapScript?: string;
}

/** The assembled View resource: HTML plus the CSP header to send with it. */
export interface ViewDocument {
  readonly html: string;
  readonly csp: string;
  readonly cspHeader: CspHeader;
  /** The default-deny `Permissions-Policy` header to send with the document. */
  readonly permissionsPolicyHeader: CspHeader;
  /** Number of runtime bootstrap scripts in the document (always 1). */
  readonly runtimeCount: number;
  /** Number of nested `<iframe>` elements in the document (always 0; AI-03). */
  readonly nestedIframeCount: number;
}

/** Raised when the assembled document is not a single-runtime View. */
export class ViewDocumentError extends Error {
  readonly code = "view-document-invalid";

  constructor(message: string) {
    super(message);
    this.name = "ViewDocumentError";
  }
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

/** The single bootstrap script body. It contains no panel logic and no dynamic text. */
export const VIEW_BOOTSTRAP_SCRIPT =
  "window.__MOTION_MCP_APP_VIEW__ = Object.freeze({ singleRuntime: true });";

/**
 * Assert the document is a single-runtime View: exactly one application root,
 * exactly one bootstrap `<script>`, and no nested `<iframe>` (no independent app).
 */
export function assertSingleRuntimeDocument(html: string): void {
  const rootCount = countOccurrences(html, 'id="motion-app-root"');
  const scriptCount = countOccurrences(html, "<script");
  const iframeCount = countOccurrences(html, "<iframe");
  if (rootCount !== 1) {
    throw new ViewDocumentError(`expected exactly one #motion-app-root, found ${rootCount}`);
  }
  if (scriptCount !== 1) {
    throw new ViewDocumentError(`expected exactly one runtime script, found ${scriptCount}`);
  }
  if (iframeCount !== 0) {
    throw new ViewDocumentError(
      `panels must not embed a nested iframe (AI-03); found ${iframeCount}`,
    );
  }
}

/**
 * Assemble the single-iframe View document. The CSP is validated (`I-6`) before
 * the document is produced and is returned both inline (meta) and as a header.
 */
export function buildViewDocument(options: ViewDocumentOptions): ViewDocument {
  const policy = buildViewCsp(
    options.hostOrigin !== undefined
      ? { nonce: options.nonce, hostOrigin: options.hostOrigin }
      : { nonce: options.nonce },
  );
  assertCspComplete(policy);
  const csp = serializeCsp(policy);
  const cspHeader = buildCspHeader(policy);
  const permissionsPolicyHeader = buildPermissionsPolicy();

  if (countOccurrences(options.bodyHtml, "<script") !== 0) {
    throw new ViewDocumentError("the panel fragment must not contain a <script> element");
  }
  if (countOccurrences(options.bodyHtml, "<iframe") !== 0) {
    throw new ViewDocumentError("the panel fragment must not contain an <iframe> element");
  }
  if (options.styleCss !== undefined) {
    if (
      countOccurrences(options.styleCss.toLowerCase(), "</style") !== 0 ||
      countOccurrences(options.styleCss.toLowerCase(), "<script") !== 0 ||
      countOccurrences(options.styleCss.toLowerCase(), "<iframe") !== 0
    ) {
      throw new ViewDocumentError("styleCss must not break out of <style> or embed script/iframe");
    }
  }
  const scriptBody = options.bootstrapScript ?? VIEW_BOOTSTRAP_SCRIPT;
  if (
    countOccurrences(scriptBody.toLowerCase(), "<script") !== 0 ||
    countOccurrences(scriptBody.toLowerCase(), "</script") !== 0 ||
    countOccurrences(scriptBody.toLowerCase(), "<iframe") !== 0
  ) {
    throw new ViewDocumentError(
      "bootstrapScript must not embed nested <script> or <iframe> markup",
    );
  }

  const title = escapeHtml(options.title ?? "Motion MCP App View");
  const styleLine =
    options.styleCss !== undefined && options.styleCss.length > 0
      ? `    <style nonce="${escapeAttribute(options.nonce)}">${options.styleCss}</style>`
      : null;
  const html = [
    "<!doctype html>",
    '<html lang="en">',
    "  <head>",
    '    <meta charset="utf-8" />',
    `    <meta http-equiv="${CSP_META_EQUIV}" content="${escapeAttribute(csp)}" />`,
    `    <title>${title}</title>`,
    ...(styleLine !== null ? [styleLine] : []),
    "  </head>",
    "  <body>",
    `    <div id="motion-app-root">${options.bodyHtml}</div>`,
    `    <script nonce="${escapeAttribute(options.nonce)}">${scriptBody}</script>`,
    "  </body>",
    "</html>",
  ].join("\n");

  assertSingleRuntimeDocument(html);

  return {
    html,
    csp,
    cspHeader,
    permissionsPolicyHeader,
    runtimeCount: 1,
    nestedIframeCount: 0,
  };
}
