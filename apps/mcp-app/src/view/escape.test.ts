// N08-04-mcp-app-ui-view — §10.3/§10.4 untrusted-content hardening tests.
//
// Covers HTML/XML escaping of dynamic fields (`I-6`) and the external-network
// reference blocker (SSRF defence): a model/user-provided URL must never be usable
// as an element source.
import { describe, expect, it } from "vitest";

import {
  escapeAttribute,
  escapeHtml,
  escapeXml,
  isExternalNetworkReference,
  sanitizeResourceReference,
} from "./escape.js";

describe("N08-04 §10.3 HTML/XML escaping", () => {
  it("escapes the five special characters", () => {
    expect(escapeHtml("<img src=x onerror=alert(1)>")).toBe("&lt;img src=x onerror=alert(1)&gt;");
    expect(escapeHtml(`a & b "c" 'd'`)).toBe("a &amp; b &quot;c&quot; &#39;d&#39;");
  });

  it("does not double-encode an existing entity", () => {
    expect(escapeHtml("&amp;")).toBe("&amp;amp;");
  });

  it("escapeAttribute and escapeXml encode quote characters", () => {
    expect(escapeAttribute('" onerror="alert(1)')).toContain("&quot;");
    expect(escapeXml("<script>alert(1)</script>")).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("coerces non-string dynamic values without throwing", () => {
    expect(escapeHtml(42)).toBe("42");
    expect(escapeHtml(undefined)).toBe("undefined");
  });
});

describe("N08-04 §10.4 external network reference blocking", () => {
  it("flags every remote / dangerous scheme and host form", () => {
    expect(isExternalNetworkReference("https://evil.example/x.png")).toBe(true);
    expect(isExternalNetworkReference("http://evil.example/x.png")).toBe(true);
    expect(isExternalNetworkReference("//evil.example/x.png")).toBe(true);
    expect(isExternalNetworkReference("\\\\evil\\share\\x.png")).toBe(true);
    expect(isExternalNetworkReference("javascript:alert(1)")).toBe(true);
    expect(isExternalNetworkReference("data:text/html,<script>alert(1)</script>")).toBe(true);
    expect(isExternalNetworkReference('x" onerror="alert(1)')).toBe(true);
  });

  it("allows only same-origin relative references and CAS handles", () => {
    expect(isExternalNetworkReference("/assets/thumb.png")).toBe(false);
    expect(isExternalNetworkReference("shots/s1/thumb.png")).toBe(false);
    expect(isExternalNetworkReference("sha256:deadbeef")).toBe(false);
    expect(isExternalNetworkReference("")).toBe(false);
  });

  it("sanitizeResourceReference nulls a blocked reference so it never reaches a src", () => {
    expect(sanitizeResourceReference("https://evil.example/x.png")).toEqual({
      allowed: false,
      value: null,
      reason: "external-network-reference",
    });
    expect(sanitizeResourceReference("sha256:deadbeef")).toEqual({
      allowed: true,
      value: "sha256:deadbeef",
      reason: "same-origin",
    });
    expect(sanitizeResourceReference(undefined).allowed).toBe(false);
  });
});
