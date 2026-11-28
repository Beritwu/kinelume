// N08-04-mcp-app-ui-view — §10.2 / AC2 CSP declaration tests.
//
// Asserts the View's policy contains `default-src`, `script-src` (without
// `unsafe-inline`/`unsafe-eval`), a non-wildcard `connect-src` and
// `frame-ancestors`, and that the validator fails closed on each violation.
import { describe, expect, it } from "vitest";

import {
  assertCspComplete,
  buildCspHeader,
  buildViewCsp,
  CspError,
  serializeCsp,
  type CspPolicy,
} from "./csp.js";

function policyWith(overrides: Record<string, readonly string[]>): CspPolicy {
  const base = buildViewCsp({ nonce: "nonce-1" });
  return { directives: { ...base.directives, ...overrides } };
}

describe("N08-04 §10.2 / AC2 complete CSP", () => {
  it("serializes the required directives with no unsafe script source", () => {
    const serialized = serializeCsp(buildViewCsp({ nonce: "nonce-1" }));
    expect(serialized).toContain("default-src 'none'");
    expect(serialized).toContain("script-src 'self' 'nonce-nonce-1'");
    expect(serialized).toContain("connect-src 'self'");
    expect(serialized).toContain("frame-ancestors 'self'");
    expect(serialized).not.toContain("unsafe-inline");
    expect(serialized).not.toContain("unsafe-eval");
  });

  it("accepts a complete policy and exposes it as a header", () => {
    const policy = buildViewCsp({ nonce: "nonce-1", hostOrigin: "https://host.example" });
    expect(() => assertCspComplete(policy)).not.toThrow();
    const header = buildCspHeader(policy);
    expect(header.name).toBe("Content-Security-Policy");
    expect(header.value).toContain("frame-ancestors https://host.example");
  });

  it("fails closed when connect-src is missing, empty, wildcard or external", () => {
    const { directives } = buildViewCsp({ nonce: "n" });
    const withoutConnect = { ...directives };
    delete (withoutConnect as Record<string, readonly string[]>)["connect-src"];
    expect(() => assertCspComplete({ directives: withoutConnect })).toThrow(CspError);
    expect(() => assertCspComplete(policyWith({ "connect-src": [] }))).toThrow(CspError);
    expect(() => assertCspComplete(policyWith({ "connect-src": ["*"] }))).toThrow(CspError);
    expect(() =>
      assertCspComplete(policyWith({ "connect-src": ["https://evil.example"] })),
    ).toThrow(CspError);
  });

  it("fails closed on unsafe script sources", () => {
    expect(() =>
      assertCspComplete(policyWith({ "script-src": ["'self'", "'unsafe-inline'"] })),
    ).toThrow(CspError);
    expect(() =>
      assertCspComplete(policyWith({ "script-src": ["'self'", "'unsafe-eval'"] })),
    ).toThrow(CspError);
  });

  it("fails closed when a required directive is missing", () => {
    expect(() => assertCspComplete(policyWith({ "frame-ancestors": [] }))).toThrow(CspError);
  });
});
