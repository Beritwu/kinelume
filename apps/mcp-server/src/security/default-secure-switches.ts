// N09-08-default-secure-switches-audit — I-14 default-secure switch inventory + audit.
//
// Authority:
//   - docs/construction/ARCHITECTURE.md §3 I-14 (合规级): 默认安全开关一律默认
//     开启 — 隔离模式、网络认证、路径白名单不得设计为「默认关闭、用户自愿
//     开启」.
//   - docs/research/motion-mcp-arch-review/18-security-architecture.md §5 I-14 /
//     §3.2 / §1.4 BL-2: the `mcp-for-blender` safe-mode default-off is the named
//     anti-pattern; any candidate security switch must be default-on/strict and
//     only loosened by an explicit, insecure-named override.
//   - docs/construction/N09-security-hardening/N09-08-default-secure-switches-audit.md
//     §6/§8/§10.
//
// This module is a *read-only, fail-closed auditor*. It:
//   1. records the canonical inventory of every identified security switch and
//      the safe/strict default its owner source must still declare (the
//      "no-override effective value" checked by §10 Test 1);
//   2. scans non-test product sources for the forbidden default-insecure switch
//      naming (`*_safe_mode` / `*_secure_mode`), the §10 Test 2 anti-pattern.
// It never imports, evaluates or executes a tool, and it adds no new switch
// (node §8): it only asserts the defaults of switches that already exist.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  readAuditSources,
  type AuditScanResult,
  type AuditSourceFile,
  type AuditViolation,
} from "../tools/security-audit.js";

/** One identified security switch plus the safe default its owner must declare. */
export interface SecuritySwitchDefault {
  /** Stable switch id used in the audit record and proof. */
  readonly id: string;
  /** The security invariant this switch serves (`ARCHITECTURE.md` §3). */
  readonly invariant: string;
  /** Repo-relative path of the module that owns the switch's default. */
  readonly ownerPath: string;
  /** What the safe/strict default is (prose, for the audit record). */
  readonly description: string;
  /**
   * A marker that must still be present in the owner source. It encodes the
   * safe/strict default literally so the audit fails closed if a future edit
   * flips the default to the loose side.
   */
  readonly safeDefaultPattern: RegExp;
}

/**
 * The complete inventory of security switches audited by N09-08.
 *
 * Every entry is default-secure/strict: reading the switch with no environment
 * variable or config override yields the safe state. There is deliberately no
 * entry whose default is the loose state (`I-14`).
 */
export const SECURITY_SWITCH_DEFAULTS: readonly SecuritySwitchDefault[] = Object.freeze([
  Object.freeze({
    id: "gateway-transport-binding",
    invariant: "I-5",
    ownerPath: "apps/mcp-server/src/security/network-binding.ts",
    description:
      "No-override gateway transport is stdio (no network socket) with the loopback sentinel host.",
    safeDefaultPattern: /transport:\s*"stdio"[\s\S]*?host:\s*"127\.0\.0\.1"/,
  }),
  Object.freeze({
    id: "gateway-identity-auth",
    invariant: "I-5",
    ownerPath: "apps/mcp-server/src/security/network-binding.ts",
    description:
      "A credential-less gateway call is rejected before dispatch; there is no anonymous default session.",
    safeDefaultPattern: /assertAuthenticatedGatewayCall/,
  }),
  Object.freeze({
    id: "export-network-binding",
    invariant: "I-5",
    ownerPath: "packages/export-ffmpeg/src/network-binding.ts",
    description:
      "A kinocut network binding must be loopback-only, authenticated and non-wildcard CORS; bind-all is always rejected.",
    safeDefaultPattern: /must not bind all interfaces/,
  }),
  Object.freeze({
    id: "app-only-escape-hatch-opt-in",
    invariant: "I-1",
    ownerPath: "apps/mcp-server/src/tools/escape-hatch/contract.ts",
    description:
      "The app-only escape-hatch master switch defaults to false with an empty allow-list and no process-boundary confirmation.",
    safeDefaultPattern: /appOnlyEscapeHatchEnabled:\s*false/,
  }),
  Object.freeze({
    id: "app-only-escape-hatch-entries",
    invariant: "I-1",
    ownerPath: "apps/mcp-server/src/tools/escape-hatch/contract.ts",
    description: "The V1 gateway retains zero app-only escape hatches (empty set).",
    safeDefaultPattern: /APP_ONLY_ESCAPE_HATCH_ENTRIES[^=]*=\s*Object\.freeze\(\[\]\)/,
  }),
  Object.freeze({
    id: "escape-hatch-registry-empty",
    invariant: "I-1",
    ownerPath: "packages/capability-runtime/src/escape-hatch/registry.ts",
    description:
      "The engine escape-hatch registry starts empty; nothing is visible until an explicit, validated registration.",
    safeDefaultPattern: /const registry:\s*EscapeHatchDefinition\[\]\s*=\s*\[\]/,
  }),
  Object.freeze({
    id: "export-path-policy-fail-closed",
    invariant: "I-3",
    ownerPath: "packages/export-ffmpeg/src/paths.ts",
    description:
      "A path policy with no allowed roots rejects; every path is prefix-locked, realpath'd and symlink/sensitive-refused.",
    safeDefaultPattern: /allowedRoots\.length === 0/,
  }),
  Object.freeze({
    id: "native-output-path-policy",
    invariant: "I-3",
    ownerPath: "packages/renderer-native/src/output-path-lock.ts",
    description:
      "The native adapter locks every produced path into a single existing, canonical output root.",
    safeDefaultPattern: /assertLockedDirectory/,
  }),
  Object.freeze({
    id: "export-resource-quota",
    invariant: "I-4",
    ownerPath: "packages/export-ffmpeg/src/contracts.ts",
    description:
      "Bounded wall-clock timeout and stdout/stderr byte ceilings default to finite safe values.",
    safeDefaultPattern: /DEFAULT_EXPORT_TIMEOUT_MS\s*=\s*600_000/,
  }),
  Object.freeze({
    id: "native-restricted-browser",
    invariant: "I-7",
    ownerPath: "packages/renderer-native/src/cdp-client.ts",
    description:
      "The native render browser defaults to network-disabled with a dead-port proxy and no loopback bypass.",
    safeDefaultPattern: /--proxy-server=http:\/\/127\.0\.0\.1:0/,
  }),
  Object.freeze({
    id: "view-csp-complete",
    invariant: "I-6",
    ownerPath: "apps/mcp-app/src/view/csp.ts",
    description:
      "The View CSP defaults to default-src 'none' with a same-origin connect-src and no wildcard.",
    safeDefaultPattern: /"connect-src":\s*\["'self'"\]/,
  }),
  Object.freeze({
    id: "view-single-connection",
    invariant: "AI-03",
    ownerPath: "apps/mcp-app/src/view/connection.ts",
    description: "The View permits exactly one JSON-RPC connection; a second open fails closed.",
    safeDefaultPattern: /SingleConnectionError/,
  }),
]);

/**
 * Naming patterns that would reintroduce the `mcp-for-blender` anti-pattern: a
 * name implying the security is off unless the user turns it on (`safe_mode` /
 * `secure_mode`). The correct loosening shape is an explicit insecure-named
 * override such as `ALLOW_INSECURE_*` (node §6.3), which these patterns do NOT
 * match.
 */
export const UNSAFE_SWITCH_NAME_PATTERNS: readonly RegExp[] = Object.freeze([
  /\bsafe[_-]?mode\b/i,
  /\bsecure[_-]?mode\b/i,
  /\benable[_-]?safe[_-]?mode\b/i,
  /\benable[_-]?secure[_-]?mode\b/i,
]);

/** Auditor modules that legitimately contain the forbidden naming in their own patterns. */
const NON_PRODUCT_AUDITOR_BASENAMES: ReadonlySet<string> = new Set([
  "default-secure-switches.ts",
  "security-audit.ts",
]);

function basename(path: string): string {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return slash === -1 ? path : path.slice(slash + 1);
}

/**
 * Scan `files` for the forbidden default-insecure switch naming (node §10 Test 2).
 *
 * Skips the auditor modules themselves (their pattern literals would otherwise
 * self-match). Product sources are the scan scope; a match means a switch was
 * named as if security were opt-in.
 */
export function scanUnsafeSwitchNaming(files: readonly AuditSourceFile[]): AuditScanResult {
  const violations: AuditViolation[] = [];
  let scanned = 0;
  for (const file of files) {
    if (NON_PRODUCT_AUDITOR_BASENAMES.has(basename(file.path))) {
      continue;
    }
    scanned += 1;
    for (const pattern of UNSAFE_SWITCH_NAME_PATTERNS) {
      const match = pattern.exec(file.source);
      if (match !== null) {
        violations.push({
          path: file.path,
          id: match[0],
          message: `default-insecure switch naming (I-14 anti-pattern): ${JSON.stringify(match[0])}`,
        });
        break;
      }
    }
  }
  return { ok: violations.length === 0, filesScanned: scanned, violations };
}

/** Result of {@link auditSecuritySwitchDefaults}: the base scan plus the ids checked. */
export interface DefaultSwitchAuditResult extends AuditScanResult {
  readonly checked: readonly string[];
}

/**
 * Read each switch's owner source under `repoRoot` and assert its safe/strict
 * default marker is still present (node §10 Test 1, no-override state).
 *
 * Fails closed when an owner source is missing or no longer declares the safe
 * default.
 */
export function auditSecuritySwitchDefaults(repoRoot: string): DefaultSwitchAuditResult {
  const violations: AuditViolation[] = [];
  const checked: string[] = [];
  for (const securitySwitch of SECURITY_SWITCH_DEFAULTS) {
    checked.push(securitySwitch.id);
    let source: string;
    try {
      source = readFileSync(join(repoRoot, securitySwitch.ownerPath), "utf8");
    } catch {
      violations.push({
        path: securitySwitch.ownerPath,
        id: securitySwitch.id,
        message: `switch owner source is not readable: ${securitySwitch.ownerPath}`,
      });
      continue;
    }
    if (!securitySwitch.safeDefaultPattern.test(source)) {
      violations.push({
        path: securitySwitch.ownerPath,
        id: securitySwitch.id,
        message: `default for ${securitySwitch.id} is not the expected safe/strict value (I-14)`,
      });
    }
  }
  return { ok: violations.length === 0, filesScanned: checked.length, violations, checked };
}

/** Re-exported for callers that build the product-source scan scope. */
export { readAuditSources };
