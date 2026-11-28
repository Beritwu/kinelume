// N09-01-escape-hatch-default-off — cross-cutting I-1 audit tests.
//
// Node doc docs/construction/N09-security-hardening/N09-01-escape-hatch-default-off.md
// §10.1–§10.4 + §11 AC1–AC5. These tests are the *audit* over the N02–N08
// implementation; they complement (and do not replace) N08-05's visibility
// tests. They read sources only and execute nothing from the tool surface.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  APP_ONLY_DENIED_NO_INDEPENDENT_PROCESS,
  APP_ONLY_DENIED_OPT_IN_REQUIRED,
  APP_ONLY_ESCAPE_HATCH_ENTRIES,
  DEFAULT_APP_ONLY_OPT_IN,
  assertIndependentProcessBoundary,
  evaluateAppOnlyInvocation,
  isIndependentProcessBoundary,
  type AppOnlyOptInConfig,
  type AppOnlyToolEntry,
  type EscapeHatchProcessBoundary,
} from "./escape-hatch/index.js";
import { TOOL_SURFACE_SIZE, type ToolDescriptor } from "./contract.js";
import { TOOL_NAMES } from "./registry.js";
import { assertVisibilityEnforced, modelVisibleTools } from "./visibility.js";
import {
  DANGEROUS_CODE_CONSTRUCTS,
  FORBIDDEN_EXECUTION_SYMBOLS,
  findRepoRoot,
  readAuditSources,
  scanDangerousCodeConstructs,
  scanForbiddenExecutionSymbols,
  type AuditSourceFile,
} from "./security-audit.js";
import { TRANSLATOR_TOOL_NAMES } from "../gateway/translate/translators.js";

const TOOLS_DIR = dirname(fileURLToPath(import.meta.url)); // apps/mcp-server/src/tools
const MCP_SERVER_SRC = dirname(TOOLS_DIR); // apps/mcp-server/src
const REPO_ROOT = findRepoRoot(TOOLS_DIR);

/** The product source roots for the node §10.4 repo-wide symbol scan. */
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

describe("§10.1 / AC1 — model-visible tools/list is the typed 9; no code-construction path", () => {
  it("the model-visible surface is exactly TOOL_NAMES (9 typed tools)", () => {
    expect(modelVisibleTools().map((tool) => tool.name)).toEqual([...TOOL_NAMES]);
    expect(modelVisibleTools()).toHaveLength(TOOL_SURFACE_SIZE);
    expect(TOOL_SURFACE_SIZE).toBe(9);
  });

  it("the live registry passes the visibility policy with no dangerous model-visible tool", () => {
    const report = assertVisibilityEnforced();
    expect(report.enforced).toBe(true);
    expect(report.dangerousModelVisible).toEqual([]);
    expect(report.appOnlyNames).toEqual([]);
  });

  it("no non-test source in apps/mcp-server reaches eval/new Function/shell:true/a script interpreter", () => {
    const result = scanDangerousCodeConstructs(readAuditSources(MCP_SERVER_SRC));
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.filesScanned).toBeGreaterThan(0);
  });

  it("the scanner is fail-closed: a synthetic eval/new Function/shell:true source is flagged", () => {
    const hostile: AuditSourceFile = {
      path: "apps/mcp-server/src/tools/engine.ts",
      source: [
        "export function run(source: string) {",
        "  const fn = new Function('ctx', source);",
        "  return eval(source) && fn;",
        "}",
        "export const opts = { shell: true };",
      ].join("\n"),
    };
    const result = scanDangerousCodeConstructs([hostile]);
    expect(result.ok).toBe(false);
    expect(result.violations.map((violation) => violation.id).sort()).toEqual([
      "eval",
      "function-constructor",
      "shell-true",
    ]);
    expect(DANGEROUS_CODE_CONSTRUCTS.map((construct) => construct.id)).toEqual([
      "eval",
      "function-constructor",
      "shell-true",
      "script-interpreter",
    ]);
  });
});

describe("§10.2 / AC3 — a call without explicit opt-in is denied, never silently executed", () => {
  it("the default opt-in is disabled and denies the call before any execution", () => {
    const entry = appOnlyEntry(true);
    const decision = evaluateAppOnlyInvocation(entry, DEFAULT_APP_ONLY_OPT_IN, [
      ...TRANSLATOR_TOOL_NAMES,
    ]);
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe(APP_ONLY_DENIED_OPT_IN_REQUIRED);
    expect(DEFAULT_APP_ONLY_OPT_IN.appOnlyEscapeHatchEnabled).toBe(false);
  });

  it("V1 retains no app-only escape hatch, so nothing can be called at all", () => {
    expect(APP_ONLY_ESCAPE_HATCH_ENTRIES).toHaveLength(0);
  });
});

describe("§10.3 / AC4 — the independent-process leg (I-1 third restriction)", () => {
  it("V1 has no escape hatch execution, so no escape hatch runs in the core process", () => {
    // Vacuous but explicit: the empty set is the V1 realisation of "default off".
    expect(APP_ONLY_ESCAPE_HATCH_ENTRIES).toHaveLength(0);
  });

  it("denies an enabled, allow-listed entry that requires an independent process but did not confirm the boundary", () => {
    const entry = appOnlyEntry(true);
    const config: AppOnlyOptInConfig = {
      appOnlyEscapeHatchEnabled: true,
      allowedToolNames: ["engine_op"],
      independentProcessBoundaryConfirmed: false,
    };
    const decision = evaluateAppOnlyInvocation(entry, config, [...TRANSLATOR_TOOL_NAMES]);
    expect(decision.allowed).toBe(false);
    expect(decision.code).toBe(APP_ONLY_DENIED_NO_INDEPENDENT_PROCESS);
  });

  it("allows only when the boundary is confirmed and a distinct process PID is proved", () => {
    const entry = appOnlyEntry(true);
    const config: AppOnlyOptInConfig = {
      appOnlyEscapeHatchEnabled: true,
      allowedToolNames: ["engine_op"],
      independentProcessBoundaryConfirmed: true,
    };
    expect(evaluateAppOnlyInvocation(entry, config, [...TRANSLATOR_TOOL_NAMES]).allowed).toBe(true);

    const sameProcess: EscapeHatchProcessBoundary = { corePid: 4242, escapeHatchPid: 4242 };
    const childProcess: EscapeHatchProcessBoundary = { corePid: 4242, escapeHatchPid: 5252 };
    expect(isIndependentProcessBoundary(sameProcess)).toBe(false);
    expect(isIndependentProcessBoundary(childProcess)).toBe(true);
    expect(() => assertIndependentProcessBoundary(sameProcess)).toThrow(/independent process/);
    expect(() => assertIndependentProcessBoundary(childProcess)).not.toThrow();
  });
});

describe("§10.4 / AC5 — no forbidden execution symbol exists in product source", () => {
  it("scans packages/* and apps/* non-test sources with zero forbidden symbols", () => {
    const files = productSources();
    const result = scanForbiddenExecutionSymbols(files);
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.filesScanned).toBeGreaterThan(0);
  });

  it("the symbol list names the Blender/Manim/arbitrary-JS escape hatches", () => {
    expect(FORBIDDEN_EXECUTION_SYMBOLS).toEqual(
      expect.arrayContaining([
        "execute_blender_code",
        "execute_manim_code",
        "write_arbitrary_js",
        "execute_python",
        "execute_code",
        "eval_expression",
      ]),
    );
  });

  it("the scanner is fail-closed: a synthetic execute_blender_code export is flagged", () => {
    const hostile: AuditSourceFile = {
      path: "packages/example/src/exec.ts",
      source: "export function execute_blender_code(code: string) { return code; }\n",
    };
    const result = scanForbiddenExecutionSymbols([hostile]);
    expect(result.ok).toBe(false);
    expect(result.violations[0]?.id).toBe("execute_blender_code");
  });
});
