// N09-08-default-secure-switches-audit — I-14 default-value + naming audit tests.
//
// Node doc docs/construction/N09-security-hardening/N09-08-default-secure-switches-audit.md
// §10 Test 1 (read every identified security switch's effective value with no
// override and assert it is safe/strict) and §10 Test 2 (assert no
// `*_safe_mode` / `*_secure_mode` default-insecure naming exists).
//
// These are *audit* tests over N02–N08's already-shipped switches; they add no
// switch (node §8) and execute nothing from the tool surface.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { TRANSLATOR_TOOL_NAMES } from "../gateway/translate/translators.js";
import { TOOL_SURFACE_SIZE, type ToolDescriptor } from "../tools/contract.js";
import {
  APP_ONLY_DENIED_OPT_IN_REQUIRED,
  APP_ONLY_ESCAPE_HATCH_ENTRIES,
  DEFAULT_APP_ONLY_OPT_IN,
  evaluateAppOnlyInvocation,
  type AppOnlyToolEntry,
} from "../tools/escape-hatch/index.js";
import {
  findRepoRoot,
  readAuditSources,
  type AuditSourceFile,
} from "../tools/security-audit.js";
import {
  SECURITY_SWITCH_DEFAULTS,
  UNSAFE_SWITCH_NAME_PATTERNS,
  auditSecuritySwitchDefaults,
  scanUnsafeSwitchNaming,
} from "./default-secure-switches.js";
import {
  DEFAULT_GATEWAY_BINDING,
  assertAuthenticatedGatewayCall,
  assertSecureGatewayBinding,
  resolveGatewayBinding,
} from "./network-binding.js";

const SECURITY_DIR = dirname(fileURLToPath(import.meta.url)); // apps/mcp-server/src/security
const REPO_ROOT = findRepoRoot(SECURITY_DIR);

/** The product source roots for the repo-wide naming scan (node §10 Test 2). */
const PRODUCT_SOURCE_ROOTS = [join(REPO_ROOT, "packages"), join(REPO_ROOT, "apps")] as const;

function productSources(): readonly AuditSourceFile[] {
  return PRODUCT_SOURCE_ROOTS.flatMap((root) => readAuditSources(root));
}

function appOnlyEntry(requiresIndependentProcess: boolean): AppOnlyToolEntry {
  const descriptor: ToolDescriptor = {
    name: "engine_op",
    description: "a typed engine operation",
    inputSchema: { type: "object", properties: {} },
    _meta: { ui: { visibility: ["app"] } },
  };
  return { descriptor, translatorName: "render", requiresIndependentProcess };
}

describe("§10 Test 1 — mcp-server switches are safe/strict with no override", () => {
  it("the gateway binding defaults to stdio + loopback (no network socket, no bind-all)", () => {
    const binding = resolveGatewayBinding({});
    expect(binding).toEqual(DEFAULT_GATEWAY_BINDING);
    expect(binding.transport).toBe("stdio");
    expect(binding.host).toBe("127.0.0.1");
    expect(() => assertSecureGatewayBinding(binding)).not.toThrow();
  });

  it("a network transport selected without loopback host + auth is rejected, never widened", () => {
    const networkNoAuth = resolveGatewayBinding({ MOTION_MCP_GATEWAY_TRANSPORT: "network" });
    expect(networkNoAuth.transport).toBe("network");
    expect(() => assertSecureGatewayBinding(networkNoAuth)).toThrow(/I-5/);
    expect(() =>
      assertSecureGatewayBinding({ transport: "network", host: "0.0.0.0", authToken: "s" }),
    ).toThrow(/I-5/);
  });

  it("the app-only escape-hatch opt-in defaults to disabled with an empty allow-list", () => {
    expect(DEFAULT_APP_ONLY_OPT_IN.appOnlyEscapeHatchEnabled).toBe(false);
    expect(DEFAULT_APP_ONLY_OPT_IN.allowedToolNames).toEqual([]);
    expect(DEFAULT_APP_ONLY_OPT_IN.independentProcessBoundaryConfirmed).toBe(false);
    expect(APP_ONLY_ESCAPE_HATCH_ENTRIES).toHaveLength(0);

    const decision = evaluateAppOnlyInvocation(
      appOnlyEntry(true),
      DEFAULT_APP_ONLY_OPT_IN,
      [...TRANSLATOR_TOOL_NAMES],
    );
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe(APP_ONLY_DENIED_OPT_IN_REQUIRED);
  });

  it("a credential-less gateway call is rejected before dispatch (no anonymous default)", () => {
    expect(() => assertAuthenticatedGatewayCall({})).toThrow(/authenticated/);
    expect(() => assertAuthenticatedGatewayCall({ projectId: "p1" })).toThrow(/authenticated/);
    expect(() =>
      assertAuthenticatedGatewayCall({ projectId: "p1", headRevisionId: "r1" }),
    ).not.toThrow();
  });

  it("the frozen tool surface is still the typed 9 (no security switch changed it)", () => {
    expect(TOOL_SURFACE_SIZE).toBe(9);
  });
});

describe("§10 Test 1 — the repo-wide default-value audit passes", () => {
  it("every identified security switch still declares its safe/strict default", () => {
    const result = auditSecuritySwitchDefaults(REPO_ROOT);
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.checked).toEqual(SECURITY_SWITCH_DEFAULTS.map((sw) => sw.id));
    expect(result.checked.length).toBeGreaterThanOrEqual(10);
  });

  it("the inventory has unique ids and names an invariant for each switch", () => {
    const ids = SECURITY_SWITCH_DEFAULTS.map((sw) => sw.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const sw of SECURITY_SWITCH_DEFAULTS) {
      expect(sw.invariant).toMatch(/^(?:I|AI)-\d+$/);
    }
  });

  it("the audit is fail-closed: a flipped default marker is reported", () => {
    const hostile: AuditSourceFile = {
      path: "apps/mcp-server/src/tools/escape-hatch/contract.ts",
      source: "export const DEFAULT_APP_ONLY_OPT_IN = { appOnlyEscapeHatchEnabled: true };\n",
    };
    // The real inventory pattern targets the safe `false` default, so a flipped
    // source fails the marker check.
    const flipped = SECURITY_SWITCH_DEFAULTS.find(
      (sw) => sw.id === "app-only-escape-hatch-opt-in",
    );
    expect(flipped).toBeDefined();
    expect(flipped?.safeDefaultPattern.test(hostile.source)).toBe(false);
    expect(
      flipped?.safeDefaultPattern.test(
        "export const DEFAULT_APP_ONLY_OPT_IN = { appOnlyEscapeHatchEnabled: false };\n",
      ),
    ).toBe(true);
  });
});

describe("§10 Test 2 — no default-insecure switch naming exists", () => {
  it("scans packages/* and apps/* product sources with zero forbidden names", () => {
    const result = scanUnsafeSwitchNaming(productSources());
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.filesScanned).toBeGreaterThan(0);
  });

  it("the naming scanner is fail-closed: a synthetic safe-mode switch is flagged", () => {
    const hostile: AuditSourceFile = {
      path: "packages/example/src/config.ts",
      source: "export const safe_mode = false; // user must enable safety\n",
    };
    const result = scanUnsafeSwitchNaming([hostile]);
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]?.path).toBe("packages/example/src/config.ts");
  });

  it("the explicit loosening shape (ALLOW_INSECURE_*) is not flagged", () => {
    const explicit: AuditSourceFile = {
      path: "packages/example/src/config.ts",
      source: "export const ALLOW_INSECURE_LOOPBACK_OVERRIDE = false;\n",
    };
    expect(scanUnsafeSwitchNaming([explicit]).ok).toBe(true);
    expect(UNSAFE_SWITCH_NAME_PATTERNS).toHaveLength(4);
  });
});
