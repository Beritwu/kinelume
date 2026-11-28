// N09-06-untrusted-content-csp — §10 security regressions for `I-6` in `apps/mcp-app`.
//
// Authority: docs/construction/ARCHITECTURE.md §3 `I-6` (不受信内容加固) and node doc
// `docs/construction/N09-security-hardening/N09-06-untrusted-content-csp.md` §6/§10/§11.
//
// Three required regressions, mapped one-to-one onto the node's §10:
//   1. the View's CSP declares `connect-src` (and the SSRF directive `img-src`)
//      non-empty, non-wildcard and same-origin only — and the fail-closed validator
//      rejects a wildcard/external resource directive, an open `base-uri`, a
//      non-`'none'` disabled directive, or a permissive `default-src`;
//   2. a dynamic field carrying `<script>`/`onerror=` is escaped before it reaches
//      the rendered DOM string — it never appears as executable markup;
//   3. an embedded external network reference (e.g. `<img src="https://attacker…">`)
//      is blocked by the View layer and cannot appear as an element source; it is
//      additionally constrained by the non-wildcard `img-src` whitelist.
import { describe, expect, it } from "vitest";

import {
  assertCspComplete,
  buildCspHeader,
  buildPermissionsPolicy,
  buildViewCsp,
  CspError,
  CSP_DENIED_PERMISSIONS,
  CSP_DISABLED_DIRECTIVES,
  CSP_RESOURCE_DIRECTIVES,
  PERMISSIONS_POLICY_HEADER_NAME,
  serializeCsp,
  type CspPolicy,
} from "./csp.js";
import { buildViewDocument } from "./document.js";
import { isExternalNetworkReference, sanitizeResourceReference } from "./escape.js";
import { type JsonRpcTransport } from "./connection.js";
import { type ViewProjection } from "./panels.js";
import { createMvpView } from "./view.js";

const TOOL_VOCABULARY = [
  "create_shot",
  "update_shot",
  "list_shots",
  "set_time",
  "camera_move",
  "transition",
  "find_recipe",
  "validate",
  "render",
] as const;

const RECORDING_TRANSPORT: JsonRpcTransport = {
  async request() {
    return { jsonrpc: "2.0", id: 0, result: { ok: true } };
  },
  notify() {},
};

function createView(projection?: ViewProjection) {
  return createMvpView({
    transport: RECORDING_TRANSPORT,
    toolVocabulary: TOOL_VOCABULARY,
    nonce: "n09-06-nonce",
    ...(projection === undefined ? {} : { projection }),
  });
}

function policyWith(overrides: Record<string, readonly string[]>): CspPolicy {
  const base = buildViewCsp({ nonce: "nonce-1" });
  return { directives: { ...base.directives, ...overrides } };
}

describe("N09-06 §10 Test 1 — complete CSP declaration (I-6, SSRF whitelist)", () => {
  it("declares connect-src and img-src non-empty, non-wildcard and same-origin only", () => {
    const policy = buildViewCsp({ nonce: "nonce-1" });
    for (const directive of CSP_RESOURCE_DIRECTIVES) {
      const sources = policy.directives[directive] ?? [];
      expect(sources.length, directive).toBeGreaterThan(0);
      for (const source of sources) {
        expect(source, directive).not.toContain("*");
        expect(source, directive).not.toMatch(/^(?:https?|wss?|ftp|file):/i);
      }
    }
    const serialized = serializeCsp(policy);
    expect(serialized).toContain("connect-src 'self'");
    expect(serialized).toContain("img-src 'self' data:");
    expect(() => assertCspComplete(policy)).not.toThrow();
  });

  it("fails closed on a wildcard or external resource directive (connect-src / img-src)", () => {
    expect(() => assertCspComplete(policyWith({ "connect-src": ["*"] }))).toThrow(CspError);
    expect(() =>
      assertCspComplete(policyWith({ "connect-src": ["https://evil.example"] })),
    ).toThrow(CspError);
    // The gap this node closes: img-src (an SSRF sink) is now validated too.
    expect(() => assertCspComplete(policyWith({ "img-src": ["*"] }))).toThrow(CspError);
    expect(() => assertCspComplete(policyWith({ "img-src": ["https://attacker.example"] }))).toThrow(
      CspError,
    );
    expect(() => assertCspComplete(policyWith({ "img-src": [] }))).toThrow(CspError);
  });

  it("fails closed on a permissive default-src, an open base-uri or a non-'none' disabled directive", () => {
    expect(() => assertCspComplete(policyWith({ "default-src": ["'self'"] }))).toThrow(CspError);
    expect(() =>
      assertCspComplete(policyWith({ "base-uri": ["https://attacker.example"] })),
    ).toThrow(CspError);
    expect(() => assertCspComplete(policyWith({ "base-uri": ["*"] }))).toThrow(CspError);
    for (const directive of CSP_DISABLED_DIRECTIVES) {
      expect(() => assertCspComplete(policyWith({ [directive]: ["'self'"] })), directive).toThrow(
        CspError,
      );
    }
  });

  it("emits the policy as header + meta and a default-deny Permissions-Policy", () => {
    const document = buildViewDocument({ nonce: "n09-06-nonce", bodyHtml: "<p>ok</p>" });
    const header = buildCspHeader(buildViewCsp({ nonce: "n09-06-nonce" }));
    expect(header.name).toBe("Content-Security-Policy");
    expect(document.cspHeader.value).toBe(header.value);
    expect(document.html).toContain('http-equiv="Content-Security-Policy"');

    const permissions = buildPermissionsPolicy();
    expect(permissions.name).toBe(PERMISSIONS_POLICY_HEADER_NAME);
    for (const feature of CSP_DENIED_PERMISSIONS) {
      expect(permissions.value).toContain(`${feature}=()`);
    }
    expect(document.permissionsPolicyHeader.value).toBe(permissions.value);
  });
});

describe("N09-06 §10 Test 2 — dynamic fields are HTML/XML-escaped (I-6)", () => {
  it("escapes a <script>/onerror payload so it never renders as executable markup", () => {
    const projection: ViewProjection = {
      shots: [
        {
          id: "s1",
          label: "<script>alert(1)</script>",
          order: 0,
          durationFrames: 30,
        },
      ],
      errors: [{ checkId: "c1", message: '<img src=x onerror="alert(2)">' }],
      preview: { sessionHandle: "<script>alert(3)</script>", frame: 0 },
    };
    const view = createView(projection);
    const body = view.renderBody();
    expect(body).not.toContain("<script>");
    expect(body).not.toContain("onerror=\"alert");
    expect(body).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(body).toContain("&lt;img src=x onerror=&quot;alert(2)&quot;&gt;");

    // The fully assembled document must not reintroduce the payload either.
    const document = buildViewDocument({ nonce: "n09-06-nonce", bodyHtml: body });
    expect(document.html).not.toContain("<script>alert");
  });
});

describe("N09-06 §10 Test 3 — embedded external network references are blocked (I-6, SSRF)", () => {
  it("drops an external <img src> reference instead of emitting it into the DOM", () => {
    const projection: ViewProjection = {
      shots: [
        {
          id: "s1",
          label: "Shot",
          order: 0,
          durationFrames: 30,
          thumbnailRef: "https://attacker.example/x.png",
        },
      ],
      errors: [],
      preview: { sessionHandle: "sess-1", frame: 0, imageRef: "http://attacker.example/f.png" },
    };
    const view = createView(projection);
    const body = view.renderBody();
    expect(body).not.toContain("attacker.example");
    expect(body).not.toContain("<img");
    expect(body).toContain("image unavailable");
    expect(body).toContain('data-blocked-reason="external-network-reference"');
  });

  it("treats an SVG <image href='http://...'> style reference as external (no arbitrary domain)", () => {
    expect(isExternalNetworkReference("http://attacker.example/evil.svg#i")).toBe(true);
    expect(isExternalNetworkReference("//attacker.example/evil.svg")).toBe(true);
    expect(sanitizeResourceReference("http://attacker.example/evil.svg")).toEqual({
      allowed: false,
      value: null,
      reason: "external-network-reference",
    });
    // A same-origin / CAS handle stays usable, so legitimate preview images still render.
    expect(sanitizeResourceReference("sha256:deadbeef").allowed).toBe(true);
    expect(sanitizeResourceReference("/preview/frame-0.png").allowed).toBe(true);
  });
});
