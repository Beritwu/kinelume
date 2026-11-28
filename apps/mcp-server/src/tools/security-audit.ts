// N09-01-escape-hatch-default-off — cross-cutting I-1 audit scanners.
//
// Authority:
//   - docs/construction/ARCHITECTURE.md §3 I-1 (任意代码执行通道默认不存在:
//     逃生口不进主工具表、对模型不可见、默认关闭; 若必须保留, 作为 app-only +
//     显式 opt-in + 独立进程) — 阻断级不变量.
//   - docs/construction/ARCHITECTURE.md §3 I-2 (Adapter 类型化封顶: 禁止代理
//     任意代码入口).
//   - docs/research/motion-mcp-arch-review/18-security-architecture.md §5 I-1 and
//     §1.1 TS-1 / §1.4 BL-1/BL-2.
//   - docs/construction/N09-security-hardening/N09-01-escape-hatch-default-off.md
//     §6.1/§6.5/§10.1/§10.4.
//
// This module is a *read-only, fail-closed source auditor*. It reads non-test
// `.ts` sources and reports code-construction constructs (`eval`,
// `new Function`, `shell:true`, named script interpreters) and forbidden
// execution-symbol identifiers. It never imports, evaluates or executes a tool.
//
// Scope discipline: the scan is a *marker* scan, not a semantic taint analysis
// (node §12). It can both miss a danger that uses none of the markers and
// misfire on prose that legitimately uses one, so its boundary is documented in
// the N09-01 proof rather than claimed as exhaustive.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
/** One dangerous code-construction construct to look for. */
export interface DangerousCodeConstruct {
  readonly id: string;
  readonly pattern: RegExp;
  readonly message: string;
}

/**
 * Code-construction constructs that would turn a typed tool surface into an
 * arbitrary-code channel (node §6.1). The exact markers named by the node are
 * `eval` / `new Function` / `shell:true` plus the named script interpreters.
 */
export const DANGEROUS_CODE_CONSTRUCTS: readonly DangerousCodeConstruct[] = Object.freeze([
  Object.freeze({
    id: "eval",
    pattern: /\beval\s*\(/,
    message: "direct eval() code evaluation",
  }),
  Object.freeze({
    id: "function-constructor",
    pattern: /\bnew\s+Function\s*\(/,
    message: "new Function() code construction",
  }),
  Object.freeze({
    id: "shell-true",
    pattern: /shell\s*:\s*true/,
    message: "child_process invocation with shell:true",
  }),
  Object.freeze({
    id: "script-interpreter",
    pattern:
      /\b(?:execute_blender_code|execute_manim_code|execute_python|execute_code|write_arbitrary_js)\b/,
    message: "arbitrary script-interpreter entry point",
  }),
]);

/**
 * Identifiers that must never be defined or exported anywhere in product source
 * (node §10.4 / AC5): the Blender/Manim/arbitrary-JS escape hatches are `DEFER`
 * or absent, so no such symbol may exist (`CONSTRUCTION_RULES.md` §8).
 */
export const FORBIDDEN_EXECUTION_SYMBOLS: readonly string[] = Object.freeze([
  "execute_blender_code",
  "execute_manim_code",
  "write_arbitrary_js",
  "execute_python",
  "execute_code",
  "eval_expression",
]);

/** Files skipped by the scanners (this auditor is not tool implementation source). */
const AUDIT_SOURCE_BASENAMES: ReadonlySet<string> = new Set(["security-audit.ts"]);

/** Directory names never descended into. */
const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".git",
]);

/** One in-memory source file for a scan. */
export interface AuditSourceFile {
  readonly path: string;
  readonly source: string;
}

/** One source-audit violation. */
export interface AuditViolation {
  readonly path: string;
  /** Construct id or forbidden symbol that matched. */
  readonly id: string;
  readonly message: string;
}

/** Result of a source audit. */
export interface AuditScanResult {
  readonly ok: boolean;
  readonly filesScanned: number;
  readonly violations: readonly AuditViolation[];
}

/** `true` iff `name` is a non-test TypeScript source this auditor scans. */
export function isAuditableSource(name: string): boolean {
  return name.endsWith(".ts") && !name.endsWith(".test.ts") && !AUDIT_SOURCE_BASENAMES.has(name);
}

/** Recursively collect non-test `.ts` sources under `root` (marker-scan scope). */
export function readAuditSources(root: string): readonly AuditSourceFile[] {
  const found: AuditSourceFile[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (SKIPPED_DIRECTORIES.has(entry)) {
        continue;
      }
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (isAuditableSource(entry)) {
        found.push({
          path: relative(root, full).replace(/\\/g, "/"),
          source: readFileSync(full, "utf8"),
        });
      }
    }
  };
  walk(root);
  return found;
}

/** Scan `files` for the constructs in {@link DANGEROUS_CODE_CONSTRUCTS}. */
export function scanDangerousCodeConstructs(files: readonly AuditSourceFile[]): AuditScanResult {
  const violations: AuditViolation[] = [];
  for (const file of files) {
    for (const construct of DANGEROUS_CODE_CONSTRUCTS) {
      if (construct.pattern.test(file.source)) {
        violations.push({
          path: file.path,
          id: construct.id,
          message: construct.message,
        });
      }
    }
  }
  return { ok: violations.length === 0, filesScanned: files.length, violations };
}

/** Scan `files` for any {@link FORBIDDEN_EXECUTION_SYMBOLS} identifier. */
export function scanForbiddenExecutionSymbols(files: readonly AuditSourceFile[]): AuditScanResult {
  const pattern = new RegExp(`\\b(?:${FORBIDDEN_EXECUTION_SYMBOLS.join("|")})\\b`);
  const violations: AuditViolation[] = [];
  for (const file of files) {
    const match = pattern.exec(file.source);
    if (match !== null) {
      violations.push({
        path: file.path,
        id: match[0],
        message: `forbidden execution symbol ${JSON.stringify(match[0])} is present`,
      });
    }
  }
  return { ok: violations.length === 0, filesScanned: files.length, violations };
}

/**
 * Walk up from `startDir` until a directory containing `pnpm-workspace.yaml` is
 * found. Used by the repo-wide symbol scan (node §10.4).
 */
export function findRepoRoot(startDir: string): string {
  let current = startDir;
  for (;;) {
    if (existsSync(join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      throw new Error(`could not locate pnpm-workspace.yaml above ${startDir}`);
    }
    current = parent;
  }
}
