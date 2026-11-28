// N09-02 Adapter Typed-Ceiling Audit — security regression tests (I-2).
//
// Frozen by:
//   - docs/construction/ARCHITECTURE.md §3 I-2 (Adapter 类型化封顶：Blender/Manim/
//     FFmpeg adapter 只暴露预定义固定函数，禁止代理任意代码入口).
//   - docs/construction/N09-security-hardening/N09-02-adapter-typed-ceiling-audit.md
//     §10 (three required security regression tests) and §11 (Acceptance Criteria).
//
// Test 1 (typed ceiling): statically enumerate `packages/export-ffmpeg`'s public
//   root exports and assert no exported function takes a raw shell-command or raw
//   FFmpeg-filter-expression string parameter, and that the generic
//   arbitrary-process proxy `runBoundedProcess` is not part of the public surface.
// Test 2 (Blender/Manim absence outside the sanctioned renderer): scan every
//   tracked production source file OUTSIDE `packages/renderer-blender` and assert
//   there is no Blender/Manim arbitrary-code-execution symbol/import and no
//   Blender/Manim-named package or production file. M3-01 intentionally added
//   `@motion/renderer-blender` as the one sanctioned, typed Blender bridge, so the
//   pre-M3 repo-wide absence assertion is scoped to every OTHER package/app. The
//   FFmpeg single-call-point and typed-ceiling assertions are unchanged.
// Test 3 (malicious parameter is data): drive the real adapter with shell
//   metacharacters in a path and prove they are treated as an opaque data value,
//   never interpreted as shell/filter syntax.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { exportViaKinocut } from "../src/export-kinocut.js";
import { buildEditArgv } from "../src/kinocut-transport.js";
import { runBoundedProcess } from "../src/quota.js";
import type { KinocutTimeline } from "../src/contracts.js";
import { createInMemoryKinocutTransport } from "./helpers/in-memory-transport.js";

const SRC_DIR = fileURLToPath(new URL("../src", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const ROOT_INDEX = join(SRC_DIR, "index.ts");

// ---------------------------------------------------------------------------
// Test 1 helpers — static typed-ceiling analysis of the public root exports.
// ---------------------------------------------------------------------------

interface ExportedFunction {
  readonly name: string;
  readonly module: string;
  readonly params: readonly { readonly name: string; readonly type: string }[];
}

/** Names that denote an executable/command/filter/code channel, not a data value. */
const DANGEROUS_PARAM_NAMES = new Set([
  "command",
  "cmd",
  "commandline",
  "shell",
  "shellcommand",
  "rawcommand",
  "filter",
  "filtergraph",
  "filterexpression",
  "rawfilter",
  "expression",
  "expr",
  "script",
  "scriptsource",
  "code",
  "codesource",
  "sourcecode",
  "raw",
  "args",
  "argv",
  "program",
  "programsource",
  "source",
]);

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function readSource(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
}

/** Public value export names of the root entry, mapped to their source module. */
function rootValueExports(): Map<string, string> {
  const sf = readSource(ROOT_INDEX);
  const exports = new Map<string, string>();
  for (const statement of sf.statements) {
    if (!ts.isExportDeclaration(statement)) continue;
    if (statement.isTypeOnly) continue;
    if (statement.exportClause === undefined || !ts.isNamedExports(statement.exportClause)) {
      continue;
    }
    const moduleSpecifier =
      statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text
        : "";
    for (const element of statement.exportClause.elements) {
      if (element.isTypeOnly) continue;
      exports.set(element.name.text, moduleSpecifier);
    }
  }
  return exports;
}

function paramsOfFunctionLike(
  sf: ts.SourceFile,
  node: ts.SignatureDeclarationBase,
): { name: string; type: string }[] {
  return node.parameters.map((param) => ({
    name: param.name.getText(sf),
    type: param.type !== undefined ? param.type.getText(sf) : "any",
  }));
}

/** Find the exported function declaration named `name` in `file`. */
function findExportedFunction(file: string, name: string): ExportedFunction | null {
  const sf = readSource(file);
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
      return { name, module: file, params: paramsOfFunctionLike(sf, statement) };
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.name.getText(sf) !== name) continue;
        const init = declaration.initializer;
        if (init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          return { name, module: file, params: paramsOfFunctionLike(sf, init) };
        }
      }
    }
  }
  return null;
}

function publicExportedFunctions(): ExportedFunction[] {
  const found: ExportedFunction[] = [];
  for (const [name, moduleSpecifier] of rootValueExports()) {
    if (moduleSpecifier.length === 0) continue;
    const file = join(SRC_DIR, moduleSpecifier.replace(/\.js$/, ".ts"));
    const fn = findExportedFunction(file, name);
    if (fn !== null) found.push(fn);
  }
  return found;
}

describe("N09-02 typed ceiling — public export surface (I-2, AC1)", () => {
  it("exposes the fixed adapter entry points and not the generic process proxy", () => {
    const names = [...rootValueExports().keys()];
    expect(names).toContain("exportViaKinocut");
    expect(names).toContain("createStdioKinocutTransport");
    // The generic arbitrary-process primitive is internal-only (I-2 narrowing).
    expect(names).not.toContain("runBoundedProcess");
  });

  it("has no exported function taking a raw shell-command or filter-expression string", () => {
    const functions = publicExportedFunctions();
    expect(functions.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const fn of functions) {
      for (const param of fn.params) {
        if (!/\bstring\b/.test(param.type)) continue;
        if (DANGEROUS_PARAM_NAMES.has(normalizeName(param.name))) {
          violations.push(`${fn.name}(${param.name}: ${param.type})`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("declares the sole adapter entry `exportViaKinocut` with structured object params", () => {
    const entry = publicExportedFunctions().find((fn) => fn.name === "exportViaKinocut");
    expect(entry).toBeDefined();
    // No bare string parameter at all: the request and options are typed objects.
    expect(entry?.params.some((param) => /\bstring\b/.test(param.type))).toBe(false);
    expect(entry?.params.map((param) => param.type)).toEqual([
      "ExportRequest",
      "ExportViaKinocutOptions",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Test 2 — Blender/Manim arbitrary-code execution must be absent repo-wide.
// ---------------------------------------------------------------------------

/**
 * Blender/Manim arbitrary-code-execution shapes. Deliberately excludes the bare
 * words `blender`/`manim`, which legitimately appear only as DEFER refusal enum
 * literals (e.g. `DeferredRendererId`); it targets the executable-code channels
 * I-2 forbids (bare `bpy`/`exec`-style adapters, Python imports, adapter files).
 */
const FORBIDDEN_CODE_EXECUTION_PATTERNS: readonly {
  readonly label: string;
  readonly re: RegExp;
}[] = [
  { label: "bpy symbol", re: /\bbpy\b/ },
  { label: "execute_blender_code", re: /execute_blender_code/ },
  { label: "execute_manim_code", re: /execute_manim_code/ },
  { label: "import bpy", re: /(?:^|\n)\s*(?:from|import)\s+bpy\b/ },
  { label: "require bpy", re: /require\(\s*["']bpy["']\s*\)/ },
  { label: "import manim", re: /(?:^|\n)\s*(?:from|import)\s+manim\b/ },
  { label: "require manim", re: /require\(\s*["']manim["']\s*\)/ },
  { label: "blender/manim adapter file", re: /(?:blender|manim)\.(?:py|ts|js)/i },
  { label: "exec_blender/exec_manim", re: /exec_(?:blender|manim)_code/ },
];

function isTestPath(relativePath: string): boolean {
  const posix = relativePath.replace(/\\/g, "/");
  if (/(^|\/)(?:test|tests|__tests__)(?:\/|$)/.test(posix)) return true;
  return /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(posix);
}

/**
/**
 * Read-only audit scanners that legitimately *enumerate* the Blender/Manim
 * symbols as deny-list data rather than using them as execution channels. They
 * are not adapters; excluding them keeps this scan targeting real code paths
 * (N09-01's scanner already excludes itself the same way). The I-1 catalogue
 * (`apps/mcp-server/src/tools/security-audit.ts`, N09-01) and the I-14 switch
 * inventory (`apps/mcp-server/src/security/default-secure-switches.ts`, N09-08)
 * both legitimately name forbidden symbols as scan data.
 */
const AUDIT_SCANNER_BASENAMES: ReadonlySet<string> = new Set([
  "security-audit.ts",
  "default-secure-switches.ts",
]);

/**
 * M3-01 lifted the DEFER for Blender: `packages/renderer-blender` is now the one
 * sanctioned renderer that legitimately owns `bpy`-backed bridge code. It is
 * excluded from these absence scans; every other package/app is still scanned.
 * The typed-ceiling guarantees that matter for `@motion/export-ffmpeg` (Test 1)
 * and the malicious-parameter proof (Test 3) remain untouched.
 */
const SANCTIONED_BLENDER_PACKAGE = "packages/renderer-blender";

function isSanctionedBlenderPath(relativePath: string): boolean {
  const posix = relativePath.replace(/\\/g, "/");
  return posix === SANCTIONED_BLENDER_PACKAGE || posix.startsWith(`${SANCTIONED_BLENDER_PACKAGE}/`);
}

function trackedProductionFiles(): string[] {
  return execFileSync("git", ["ls-files", "--", "packages", "apps"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  })
    .split(/\r?\n/)
    .filter(
      (line) =>
        line.length > 0 &&
        !isTestPath(line) &&
        !isSanctionedBlenderPath(line) &&
        !AUDIT_SCANNER_BASENAMES.has(basename(line)),
    )
    .map((relativePath) => join(REPO_ROOT, relativePath));
}

function scanForbiddenCodeExecution(source: string): string[] {
  return FORBIDDEN_CODE_EXECUTION_PATTERNS.filter(({ re }) => re.test(source)).map(
    ({ label }) => label,
  );
}

describe("N09-02 Blender/Manim absence scan outside the sanctioned renderer (I-2, AC3)", () => {
  it("has no Blender/Manim code-execution symbol in any tracked production source outside renderer-blender", () => {
    const files = trackedProductionFiles();
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of files) {
      if (!statSync(file).isFile()) continue;
      const matches = scanForbiddenCodeExecution(readFileSync(file, "utf8"));
      if (matches.length > 0) {
        violations.push(`${relative(REPO_ROOT, file).replace(/\\/g, "/")}: ${matches.join(", ")}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("has no Blender/Manim-named package directory or production file outside the sanctioned renderer", () => {
    const named = execFileSync("git", ["ls-files", "--", "packages", "apps"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    })
      .split(/\r?\n/)
      .filter(
        (line) =>
          line.length > 0 &&
          !isTestPath(line) &&
          !isSanctionedBlenderPath(line) &&
          /(?:^|[\\/])[^\\/]*(?:blender|manim)/i.test(line),
      );
    expect(named).toEqual([]);
  });

  it("excludes exactly the sanctioned Blender renderer and nothing else", () => {
    // Guard the scope of the absence scan: the only Blender-named tracked
    // production path is the M3-01 renderer package itself.
    const blenderNamed = execFileSync("git", ["ls-files", "--", "packages", "apps"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    })
      .split(/\r?\n/)
      .filter(
        (line) =>
          line.length > 0 && !isTestPath(line) && /(?:^|[\\/])[^\\/]*(?:blender|manim)/i.test(line),
      );
    expect(blenderNamed.length).toBeGreaterThan(0);
    expect(blenderNamed.every(isSanctionedBlenderPath)).toBe(true);
  });

  it("detects a Blender arbitrary-code adapter (positive control)", () => {
    expect(scanForbiddenCodeExecution("import bpy\nbpy.ops.wm.quit_blender()")).toEqual([
      "bpy symbol",
      "import bpy",
    ]);
    expect(scanForbiddenCodeExecution("await execute_blender_code(code);")).toContain(
      "execute_blender_code",
    );
    expect(scanForbiddenCodeExecution("from manim import Scene")).toContain("import manim");
  });

  it("does not flag the legitimate DEFER refusal enum literals", () => {
    const deferRefusal =
      'export type DeferredRendererId = "blender" | "manim";\n' +
      'const ids = ["blender", "manim"] as const;';
    expect(scanForbiddenCodeExecution(deferRefusal)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Test 3 — a maliciously constructed parameter is handled as data, not code.
// ---------------------------------------------------------------------------

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "n09-02-typed-ceiling-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A shell-metacharacter-laden filename that is still a legal data path. */
const MALICIOUS_SUFFIX = ";touch pwned & echo $HOME";

function timelineWith(source: string): KinocutTimeline {
  return {
    width: 64,
    height: 64,
    tracks: [{ type: "video", clips: [{ source }] }],
    export: { format: "mp4", quality: "high" },
  };
}

function successHandler() {
  return (invocation: { outputPath: string }) => {
    writeFileSync(invocation.outputPath, "FAKE-VIDEO-BYTES");
    return {
      stdout: JSON.stringify({
        success: true,
        output_path: invocation.outputPath,
        duration: 1.5,
        resolution: "64x64",
        format: "mp4",
      }),
    };
  };
}

describe("N09-02 malicious parameter is data, never code (I-2, AC4)", () => {
  it("preserves shell metacharacters in a path as a single opaque argv element", async () => {
    const input = join(dir, "in.mp4");
    writeFileSync(input, "SOURCE");
    const output = join(dir, `out${MALICIOUS_SUFFIX}.mp4`);
    const transport = createInMemoryKinocutTransport({ handler: successHandler() });

    const result = await exportViaKinocut(
      { timeline: timelineWith(input), outputSpec: { outputPath: output } },
      { transport, allowedRoots: [dir] },
    );

    // The path reached the transport verbatim, as one data value.
    expect(transport.calls).toHaveLength(1);
    expect(transport.calls[0]?.outputPath).toBe(output);
    expect(transport.calls[0]?.outputPath).toContain(MALICIOUS_SUFFIX);
    // The output is a literal file whose name contains the metacharacters.
    expect(result.output.path).toBe(output);
    expect(existsSync(output)).toBe(true);
    // The "shell command" inside the name did not run.
    expect(existsSync(join(dir, "pwned"))).toBe(false);

    // The structured argv keeps the path as exactly one element.
    const argv = buildEditArgv(output, "timeline.json");
    expect(argv[argv.indexOf("-o") + 1]).toBe(output);
    expect(argv.filter((element) => element === output)).toHaveLength(1);
  });

  it("still rejects a metacharacter path carrying a literal .. segment before any call", async () => {
    const transport = createInMemoryKinocutTransport();
    const evil = `${dir}${sep}..${sep}out${MALICIOUS_SUFFIX}.mp4`;

    const promise = exportViaKinocut(
      { timeline: timelineWith(join(dir, "in.mp4")), outputSpec: { outputPath: evil } },
      { transport, allowedRoots: [dir] },
    );

    await expect(promise).rejects.toMatchObject({ code: "PATH_REJECTED" });
    expect(transport.calls).toHaveLength(0);
  });

  it("runs a child process with shell:false, so metacharacters are argv data", async () => {
    const marker = join(dir, "pwned-by-shell");
    const maliciousArg = `;touch ${marker}`;
    const script = "process.stdout.write(process.argv[1] ?? '')";

    const result = await runBoundedProcess(process.execPath, ["-e", script, maliciousArg], {
      timeoutMs: 20_000,
      maxStdoutBytes: 4096,
      maxStderrBytes: 4096,
    });

    expect(result.exitCode).toBe(0);
    // Received verbatim as one argument — not split or interpreted by a shell.
    expect(result.stdout).toBe(maliciousArg);
    expect(existsSync(marker)).toBe(false);
  });
});
