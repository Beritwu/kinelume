// I-6 (COMPLIANCE) — 不受信内容加固.
//
// ARCHITECTURE.md §3 I-6, verbatim: "不受信内容加固：MCP App View 声明完整 CSP；
// 渲染前禁脚本执行或严格沙箱；动态字段 XML/HTML 转义；阻止内嵌外部网络引用
// (防 SSRF)".
//
// Observable surface: the MCP App View is the other app in the N10 integration
// boundary. Rendering a projection that carries HTML/XML injection payloads and
// external network references must produce (a) a document that declares a complete
// non-wildcard CSP with `connect-src`, (b) escaped payload text, and (c) a blocked
// external reference — asserted on the produced document/headers, not on any
// internal module state.
import { describe, expect, it } from "vitest";

import {
  buildViewDocument,
  createUiState,
  renderViewBody,
} from "../../../apps/mcp-app/src/index.js";

describe("I-6 — untrusted content hardening in the MCP App View", () => {
  it("escapes injection payloads and blocks external references under a complete CSP", () => {
    const uiState = createUiState();
    const bodyHtml = renderViewBody({
      uiState,
      projection: {
        shots: [
          {
            id: "shot-1",
            label: "<script>alert('xss')</script>",
            order: 0,
            durationFrames: 30,
            thumbnailRef: "https://attacker.example/x.png",
          },
        ],
        errors: [{ checkId: "c-1", message: '<img src=x onerror="alert(2)">' }],
        preview: {
          sessionHandle: "<script>alert(3)</script>",
          frame: 0,
          imageRef: "http://attacker.example/y.png",
        },
      },
    });

    const doc = buildViewDocument({ nonce: "n10-04-nonce", bodyHtml });

    // (a) Complete CSP, resource directives non-wildcard and same-origin only.
    expect(doc.csp).toContain("default-src 'none'");
    expect(doc.csp).toContain("connect-src 'self'");
    expect(doc.csp).not.toContain("*");
    expect(doc.csp).not.toMatch(/https?:\/\//);
    expect(doc.cspHeader.name).toBe("Content-Security-Policy");
    expect(doc.permissionsPolicyHeader.name).toBe("Permissions-Policy");
    expect(doc.permissionsPolicyHeader.value).toContain("camera=()");

    // The policy is emitted on the document itself.
    expect(doc.html).toContain('http-equiv="Content-Security-Policy"');
    expect(doc.runtimeCount).toBe(1);
    expect(doc.nestedIframeCount).toBe(0);

    // (b) Injection payloads are escaped, never executable markup.
    expect(doc.html).not.toContain("<script>alert");
    expect(doc.html).not.toContain('onerror="alert');
    expect(doc.html).toContain("&lt;script&gt;");

    // (c) External network references are blocked (SSRF defence).
    expect(doc.html).not.toContain("attacker.example");
    expect(doc.html).toContain("image unavailable");
  });
});
