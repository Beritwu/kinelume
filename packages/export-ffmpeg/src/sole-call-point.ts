// N05-04 FFmpeg On-Demand Export — repo-wide "single call point" scanner.
//
// `ARCHITECTURE.md` §3 I-13 forbids a second FFmpeg call site. This module is
// the reusable checker behind the repository-level static-scan test: it walks
// the workspace source (excluding this package) and reports any process
// invocation of the `ffmpeg`/`ffprobe` binaries, or any shell-enabled spawn.
//
// N05-04-FIX-02 replaced the original literal-text scanner (which only matched
// `<spawnFn>("ffmpeg"` and a raw shell-enabled-spawn substring) with a
// TypeScript-AST analysis. It resolves the real `node:child_process` entry points — direct,
// aliased (`import { spawn as launch }`), namespace-wrapped (`cp.spawn`),
// `require("child_process")` destructuring — and resolves the invoked
// executable through string literals, `const` variables, optionally-null / cast
// wrappers, array elements and concat/template expressions, plus a bounded
// local-wrapper-function forward pass. This is what makes it able to catch real
// second-call shapes without degenerating into a broad, false-positive-prone
// regex over every `.exec(` / `.spawn(` receiver in the repo.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import ts from "typescript";

/** Why a source location was flagged. */
export type FfmpegViolationRule =
  | "direct-ffmpeg-invocation"
  | "shell-enabled-spawn";

/** A flagged source location. */
export interface FfmpegCallSiteViolation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly rule: FfmpegViolationRule;
  readonly snippet: string;
}

/** Options for {@link scanForFfmpegCallSites}. */
export interface SoleCallPointScanOptions {
  /** Workspace root containing `packages/` and `apps/`. */
  readonly rootDir: string;
  /** Absolute directories to exclude (typically this package's own root). */
  readonly excludeDirs?: readonly string[];
  /**
   * Optional explicit candidate file list (absolute, or relative to `rootDir`).
   *
   * When supplied, the scanner inspects exactly these files instead of walking
   * the filesystem. Production callers pass the tracked workspace file list
   * (`git ls-files`) so the invariant reflects committed source rather than
   * generated, ignored or fixture files that happen to be on disk.
   */
  readonly fileList?: readonly string[];
}

/** Outcome of a scan. */
export interface SoleCallPointScanResult {
  readonly scannedFiles: number;
  readonly violations: readonly FfmpegCallSiteViolation[];
}

const SOURCE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];
const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  ".pnpm-store",
]);

const CHILD_PROCESS_MODULES = new Set(["child_process", "node:child_process"]);
const CHILD_PROCESS_FUNCTIONS = new Set([
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
]);
// `exec`/`execSync` take a shell command string as their first argument, so an
// `ffmpeg` token anywhere in that command is a call site; the argv-style
// functions take the executable itself.
const SHELL_COMMAND_FUNCTIONS = new Set(["exec", "execSync"]);
const FFMPEG_EXECUTABLE = /^ff(?:mpeg|probe)(?:\.exe)?$/i;
const FFMPEG_COMMAND_TOKEN =
  /(?:^|[\s;&|("'`=/\\])ff(?:mpeg|probe)(?:\.exe)?(?=$|[\s;&|)"'`/\\])/i;
const FORWARDER = "\u0000forwarder";

function scriptKindFor(file: string): ts.ScriptKind {
  const lower = file.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function isStringLiteralLike(
  node: ts.Node,
): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return (
    ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
  );
}

function unwrap(expr: ts.Expression): ts.Expression {
  let current = expr;
  for (;;) {
    if (ts.isParenthesizedExpression(current)) {
      current = current.expression;
      continue;
    }
    if (
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

/** File basename under either POSIX or Windows separator rules. */
function executableBaseName(value: string): string {
  const trimmed = value.trim();
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function isFfmpegExecutable(value: string): boolean {
  return FFMPEG_EXECUTABLE.test(executableBaseName(value));
}

function propertyName(name: ts.PropertyName): string | undefined {
  if (
    ts.isIdentifier(name) ||
    isStringLiteralLike(name) ||
    ts.isNumericLiteral(name)
  ) {
    return name.text;
  }
  return undefined;
}

function dedupe(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function combine(left: readonly string[], right: readonly string[]): string[] {
  const out: string[] = [];
  for (const a of left) {
    for (const b of right) {
      out.push(a + b);
      if (out.length > 64) return out;
    }
  }
  return out;
}

function analyzeFile(
  file: string,
  text: string,
  violations: FfmpegCallSiteViolation[],
): void {
  const sourceFile = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    /* setParentNodes */ false,
    scriptKindFor(file),
  );

  const fnBindings = new Map<string, string>();
  const namespaceBindings = new Set<string>();
  const aliasBindings = new Map<string, string>();
  const stringBindings = new Map<string, string[]>();
  const arrayBindings = new Map<string, string[]>();
  const objectBindings = new Map<string, Map<string, string[]>>();
  const booleanBindings = new Map<string, boolean>();
  const initExpressions = new Map<string, ts.Expression>();
  const forwarders = new Map<string, number>();

  const isChildProcessModule = (expr: ts.Expression): boolean => {
    const e = unwrap(expr);
    return isStringLiteralLike(e) && CHILD_PROCESS_MODULES.has(e.text);
  };

  const isRequireChildProcess = (expr: ts.Expression): boolean => {
    const e = unwrap(expr);
    return (
      ts.isCallExpression(e) &&
      ts.isIdentifier(e.expression) &&
      e.expression.text === "require" &&
      e.arguments.length >= 1 &&
      e.arguments[0] !== undefined &&
      isChildProcessModule(e.arguments[0])
    );
  };

  const resolveFnName = (name: string): string | undefined => {
    let current = name;
    const seen = new Set<string>();
    while (!seen.has(current)) {
      seen.add(current);
      const direct = fnBindings.get(current);
      if (direct !== undefined) return direct;
      const next = aliasBindings.get(current);
      if (next === undefined) return undefined;
      current = next;
    }
    return undefined;
  };

  const resolveBoolean = (name: string): boolean | undefined => {
    let current = name;
    const seen = new Set<string>();
    while (!seen.has(current)) {
      seen.add(current);
      const direct = booleanBindings.get(current);
      if (direct !== undefined) return direct;
      const next = aliasBindings.get(current);
      if (next === undefined) return undefined;
      current = next;
    }
    return undefined;
  };

  const resolveIdentifierStrings = (name: string): string[] => {
    let current = name;
    const seen = new Set<string>();
    while (!seen.has(current)) {
      seen.add(current);
      const direct = stringBindings.get(current);
      if (direct !== undefined) return direct;
      const next = aliasBindings.get(current);
      if (next === undefined) return [];
      current = next;
    }
    return [];
  };

  const resolveStrings = (expr: ts.Expression): string[] => {
    const e = unwrap(expr);
    if (isStringLiteralLike(e)) return [e.text];
    if (ts.isTemplateExpression(e)) {
      let results = [e.head.text];
      for (const span of e.templateSpans) {
        const values = resolveStrings(span.expression);
        if (values.length === 0) return [];
        results = combine(results, values).map((r) => r + span.literal.text);
        if (results.length > 64) return [];
      }
      return dedupe(results);
    }
    if (
      ts.isBinaryExpression(e) &&
      e.operatorToken.kind === ts.SyntaxKind.PlusToken
    ) {
      const left = resolveStrings(e.left);
      const right = resolveStrings(e.right);
      if (left.length === 0 || right.length === 0) return [];
      return dedupe(combine(left, right));
    }
    if (ts.isConditionalExpression(e)) {
      return dedupe([
        ...resolveStrings(e.whenTrue),
        ...resolveStrings(e.whenFalse),
      ]);
    }
    if (ts.isIdentifier(e)) return resolveIdentifierStrings(e.text);
    if (ts.isElementAccessExpression(e) && e.argumentExpression !== undefined) {
      const index = unwrap(e.argumentExpression);
      const object = unwrap(e.expression);
      if (ts.isNumericLiteral(index) && ts.isIdentifier(object)) {
        const values = arrayBindings.get(object.text);
        const position = Number(index.text);
        if (
          values !== undefined &&
          Number.isInteger(position) &&
          position >= 0 &&
          position < values.length
        ) {
          return [values[position]!];
        }
      }
      return [];
    }
    if (ts.isPropertyAccessExpression(e)) {
      const object = unwrap(e.expression);
      if (ts.isIdentifier(object)) {
        const map = objectBindings.get(object.text);
        const values = map?.get(e.name.text);
        if (values !== undefined) return values;
      }
      return [];
    }
    return [];
  };

  const childProcessMemberName = (expr: ts.Expression): string | undefined => {
    const e = unwrap(expr);
    if (ts.isPropertyAccessExpression(e)) {
      const name = e.name.text;
      if (!CHILD_PROCESS_FUNCTIONS.has(name)) return undefined;
      const object = unwrap(e.expression);
      if (ts.isIdentifier(object) && namespaceBindings.has(object.text)) {
        return name;
      }
      if (isRequireChildProcess(object)) return name;
      return undefined;
    }
    if (ts.isElementAccessExpression(e) && e.argumentExpression !== undefined) {
      const index = unwrap(e.argumentExpression);
      if (!isStringLiteralLike(index)) return undefined;
      const name = index.text;
      if (!CHILD_PROCESS_FUNCTIONS.has(name)) return undefined;
      const object = unwrap(e.expression);
      if (ts.isIdentifier(object) && namespaceBindings.has(object.text)) {
        return name;
      }
      if (isRequireChildProcess(object)) return name;
      return undefined;
    }
    return undefined;
  };

  const resolveChildProcessCallee = (
    expr: ts.Expression,
  ): string | undefined => {
    const e = unwrap(expr);
    if (ts.isIdentifier(e)) return resolveFnName(e.text);
    return childProcessMemberName(e);
  };

  const resolveArrayValues = (
    node: ts.ArrayLiteralExpression,
  ): string[] | undefined => {
    const values: string[] = [];
    for (const element of node.elements) {
      if (ts.isSpreadElement(element)) return undefined;
      const resolved = resolveStrings(element);
      if (resolved.length !== 1) return undefined;
      values.push(resolved[0]!);
    }
    return values.length > 0 ? values : undefined;
  };

  const resolveObjectValues = (
    node: ts.ObjectLiteralExpression,
  ): Map<string, string[]> | undefined => {
    const map = new Map<string, string[]>();
    for (const prop of node.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const key = propertyName(prop.name);
      if (key === undefined) continue;
      const resolved = resolveStrings(prop.initializer);
      if (resolved.length > 0) map.set(key, resolved);
    }
    return map.size > 0 ? map : undefined;
  };

  // --- Pass A: imports / require bindings / literal bindings ----------------
  const collectBinding = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) &&
      isChildProcessModule(node.moduleSpecifier) &&
      node.importClause !== undefined
    ) {
      const clause = node.importClause;
      if (clause.name !== undefined) namespaceBindings.add(clause.name.text);
      if (clause.namedBindings !== undefined) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          namespaceBindings.add(clause.namedBindings.name.text);
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const element of clause.namedBindings.elements) {
            const imported = element.propertyName?.text ?? element.name.text;
            if (CHILD_PROCESS_FUNCTIONS.has(imported)) {
              fnBindings.set(element.name.text, imported);
            }
          }
        }
      }
    }

    if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      const u = unwrap(node.initializer);
      if (ts.isIdentifier(node.name)) {
        const local = node.name.text;
        initExpressions.set(local, node.initializer);
        if (isRequireChildProcess(u)) {
          namespaceBindings.add(local);
        } else {
          const member = childProcessMemberName(u);
          if (member !== undefined) {
            fnBindings.set(local, member);
          } else if (ts.isIdentifier(u)) {
            aliasBindings.set(local, u.text);
          } else if (u.kind === ts.SyntaxKind.TrueKeyword) {
            booleanBindings.set(local, true);
          } else if (u.kind === ts.SyntaxKind.FalseKeyword) {
            booleanBindings.set(local, false);
          } else if (ts.isArrayLiteralExpression(u)) {
            const values = resolveArrayValues(u);
            if (values !== undefined) arrayBindings.set(local, values);
          } else if (ts.isObjectLiteralExpression(u)) {
            const map = resolveObjectValues(u);
            if (map !== undefined) objectBindings.set(local, map);
          } else {
            const strings = resolveStrings(u);
            if (strings.length > 0) stringBindings.set(local, strings);
          }
        }
      } else if (
        ts.isObjectBindingPattern(node.name) &&
        isRequireChildProcess(u)
      ) {
        for (const element of node.name.elements) {
          if (!ts.isIdentifier(element.name)) continue;
          const imported =
            element.propertyName !== undefined &&
            ts.isIdentifier(element.propertyName)
              ? element.propertyName.text
              : element.name.text;
          if (CHILD_PROCESS_FUNCTIONS.has(imported)) {
            fnBindings.set(element.name.text, imported);
          }
        }
      }
    }

    ts.forEachChild(node, collectBinding);
  };
  collectBinding(sourceFile);

  for (const [alias, target] of aliasBindings) {
    if (namespaceBindings.has(target)) namespaceBindings.add(alias);
  }

  // --- Pass B: bounded local wrapper-function forwarders --------------------
  const collectForwarder = (
    name: string,
    parameters: readonly ts.ParameterDeclaration[],
    body: ts.ConciseBody | undefined,
  ): void => {
    if (body === undefined) return;
    const parameterIndex = new Map<string, number>();
    parameters.forEach((parameter, index) => {
      if (ts.isIdentifier(parameter.name)) {
        parameterIndex.set(parameter.name.text, index);
      }
    });
    if (parameterIndex.size === 0) return;
    let found: number | undefined;
    const scan = (node: ts.Node): void => {
      if (found !== undefined) return;
      if (ts.isCallExpression(node)) {
        const canonical = resolveChildProcessCallee(node.expression);
        const first = node.arguments[0];
        if (canonical !== undefined && first !== undefined) {
          const argument = unwrap(first);
          if (
            ts.isIdentifier(argument) &&
            parameterIndex.has(argument.text)
          ) {
            found = parameterIndex.get(argument.text);
            return;
          }
        }
      }
      ts.forEachChild(node, scan);
    };
    scan(body);
    if (found !== undefined) forwarders.set(name, found);
  };

  const collectForwarders = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
      collectForwarder(node.name.text, node.parameters, node.body);
    } else if (
      ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      ts.isIdentifier(node.name)
    ) {
      const u = unwrap(node.initializer);
      if (ts.isArrowFunction(u) || ts.isFunctionExpression(u)) {
        collectForwarder(node.name.text, u.parameters, u.body);
      }
    }
    ts.forEachChild(node, collectForwarders);
  };
  collectForwarders(sourceFile);

  // --- Pass C: violations ---------------------------------------------------
  const resolveObjectLiteral = (
    expr: ts.Expression,
  ): ts.ObjectLiteralExpression | undefined => {
    const e = unwrap(expr);
    if (ts.isObjectLiteralExpression(e)) return e;
    if (ts.isIdentifier(e)) {
      const init = initExpressions.get(e.text);
      if (init !== undefined) return resolveObjectLiteral(init);
      const target = aliasBindings.get(e.text);
      if (target !== undefined) {
        const aliasedInit = initExpressions.get(target);
        if (aliasedInit !== undefined) return resolveObjectLiteral(aliasedInit);
      }
    }
    return undefined;
  };

  const objectHasShellTrue = (node: ts.ObjectLiteralExpression): boolean => {
    for (const prop of node.properties) {
      if (ts.isPropertyAssignment(prop)) {
        if (propertyName(prop.name) !== "shell") continue;
        const value = unwrap(prop.initializer);
        if (value.kind === ts.SyntaxKind.TrueKeyword) return true;
        if (ts.isIdentifier(value) && resolveBoolean(value.text) === true) {
          return true;
        }
      } else if (
        ts.isShorthandPropertyAssignment(prop) &&
        prop.name.text === "shell" &&
        resolveBoolean(prop.name.text) === true
      ) {
        return true;
      }
    }
    return false;
  };

  const callHasShellTrue = (args: readonly ts.Expression[]): boolean =>
    args.some((arg) => {
      const object = resolveObjectLiteral(arg);
      return object !== undefined && objectHasShellTrue(object);
    });

  const record = (rule: FfmpegViolationRule, node: ts.Node): void => {
    const index = node.getStart(sourceFile);
    const before = text.slice(0, index);
    const lastNewline = before.lastIndexOf("\n");
    const start = lastNewline + 1;
    const end = text.indexOf("\n", index);
    const lineText = text.slice(start, end === -1 ? text.length : end);
    violations.push({
      file,
      line: before.split("\n").length,
      column: index - lastNewline,
      rule,
      snippet: lineText.trim().slice(0, 200),
    });
  };

  const detect = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      let canonical = resolveChildProcessCallee(callee);
      let executableIndex = 0;
      if (
        canonical === undefined &&
        ts.isIdentifier(callee) &&
        forwarders.has(callee.text)
      ) {
        canonical = FORWARDER;
        executableIndex = forwarders.get(callee.text)!;
      }
      if (canonical !== undefined) {
        const executableArgument = node.arguments[executableIndex];
        if (executableArgument !== undefined) {
          for (const candidate of resolveStrings(executableArgument)) {
            if (isFfmpegExecutable(candidate)) {
              record("direct-ffmpeg-invocation", executableArgument);
              break;
            }
            if (
              canonical !== FORWARDER &&
              SHELL_COMMAND_FUNCTIONS.has(canonical) &&
              FFMPEG_COMMAND_TOKEN.test(candidate)
            ) {
              record("direct-ffmpeg-invocation", executableArgument);
              break;
            }
          }
        }
        if (callHasShellTrue(node.arguments)) {
          record("shell-enabled-spawn", node);
        }
      }
    }
    ts.forEachChild(node, detect);
  };
  detect(sourceFile);
}

function normalizeForCompare(value: string): string {
  const normalized = resolve(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isWithinDir(file: string, dir: string): boolean {
  const normalizedFile = normalizeForCompare(file);
  const normalizedDir = normalizeForCompare(dir);
  return (
    normalizedFile === normalizedDir ||
    normalizedFile.startsWith(
      normalizedDir.endsWith("\\") || normalizedDir.endsWith("/")
        ? normalizedDir
        : `${normalizedDir}${process.platform === "win32" ? "\\" : "/"}`,
    )
  );
}

function walk(dir: string, excludeDirs: readonly string[], files: string[]): void {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIR_NAMES.has(entry.name)) continue;
      if (excludeDirs.some((excluded) => isWithinDir(full, excluded))) continue;
      walk(full, excludeDirs, files);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!SOURCE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) continue;
    if (excludeDirs.some((excluded) => isWithinDir(full, excluded))) continue;
    files.push(full);
  }
}

function collectFiles(
  rootDir: string,
  excludeDirs: readonly string[],
  fileList: readonly string[] | undefined,
): string[] {
  if (fileList !== undefined) {
    const files = new Set<string>();
    for (const entry of fileList) {
      const full = isAbsolute(entry) ? entry : resolve(rootDir, entry);
      const lower = full.toLowerCase();
      if (!SOURCE_EXTENSIONS.some((ext) => lower.endsWith(ext))) continue;
      if (excludeDirs.some((excluded) => isWithinDir(full, excluded))) continue;
      files.add(full);
    }
    return [...files].sort();
  }

  const files: string[] = [];
  for (const rootName of ["packages", "apps"]) {
    const root = join(rootDir, rootName);
    try {
      if (statSync(root).isDirectory()) walk(root, excludeDirs, files);
    } catch {
      // a workspace may legitimately lack one of the roots
    }
  }
  return files;
}

/**
 * Scan the workspace for foreign FFmpeg call sites.
 *
 * @returns the number of source files inspected and every violation found.
 *   An empty `violations` list is the I-13 "single call point" proof.
 */
export function scanForFfmpegCallSites(
  options: SoleCallPointScanOptions,
): SoleCallPointScanResult {
  const rootDir = resolve(options.rootDir);
  const excludeDirs = (options.excludeDirs ?? []).map((dir) => resolve(dir));
  const files = collectFiles(rootDir, excludeDirs, options.fileList);

  const violations: FfmpegCallSiteViolation[] = [];
  let scannedFiles = 0;
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    scannedFiles += 1;
    analyzeFile(file, text, violations);
  }

  violations.sort((a, b) =>
    a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file),
  );

  return { scannedFiles, violations };
}
