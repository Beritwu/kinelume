// N09-08-default-secure-switches-audit — I-14 default-value audit for the MCP
// App View CSP (@motion/mcp-app).
//
// Node doc docs/construction/N09-security-hardening/N09-08-default-secure-switches-audit.md
// §10 Test 1: the CSP is complete/strict with no override and cannot be omitted.
// This file adds no switch (node §8).

import { describe, expect, it } from "vitest";

import { assertCspComplete, buildViewCsp, CspError } from "./csp.js";

describe("I-6 — the View CSP defaults to a complete, strict policy", () => {
  it("the default policy (no host override) passes the fail-closed completeness check", () => {
    const policy = buildViewCsp({ nonce: "nonce-1" });
    expect(() => assertCspComplete(policy)).not.toThrow();
    expect(policy.directives["default-src"]).toEqual(["'none'"]);
    expect(policy.directives["connect-src"]).toEqual(["'self'"]);
    expect(policy.directives["frame-src"]).toEqual(["'none'"]);
    expect(policy.directives["frame-ancestors"]).toEqual(["'self'"]);
  });

  it("the default script-src carries a nonce and no unsafe source", () => {
    const policy = buildViewCsp({ nonce: "abc123" });
    const scriptSources = policy.directives["script-src"] ?? [];
    expect(scriptSources).toContain("'nonce-abc123'");
    expect(scriptSources).not.toContain("'unsafe-inline'");
    expect(scriptSources).not.toContain("'unsafe-eval'");
  });

  it("the validator is fail-closed: a wildcard or missing connect-src is rejected", () => {
    const base = buildViewCsp({ nonce: "n" });
    expect(() =>
      assertCspComplete({ directives: { ...base.directives, "connect-src": ["*"] } }),
    ).toThrow(CspError);
    const withoutConnect = Object.fromEntries(
      Object.entries(base.directives).filter(([directive]) => directive !== "connect-src"),
    );
    expect(() => assertCspComplete({ directives: withoutConnect })).toThrow(CspError);
  });
});
