// N09-04 — Single FFmpeg call point audit (I-13, blocking-level invariant).
//
// `ARCHITECTURE.md` §3 I-13 requires FFmpeg to be reached only through
// `packages/export-ffmpeg` (the typed kinocut client): no other workspace
// package may spawn `ffmpeg`/`ffprobe`, shell out, or build a filter command.
// N05-04 delivered the reusable AST scanner; N09-04 closes the repository-wide
// audit by pinning the three §10 regression checks:
//
//   1. the repo-wide exclusion scan finds no foreign FFmpeg call site,
//   2. `@motion/core` declares no FFmpeg binding binary dependency,
//   3. `@motion/renderer-native` exposes no FFmpeg call function on its public
//      export surface.
//
// The scan is deliberately exclusion-based: it proves the invariant over the
// whole tracked production workspace rather than only re-checking the sole call
// point's own source.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { scanForFfmpegCallSites } from "../src/sole-call-point.js";

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(TEST_DIR, "..");
const REPO_ROOT = resolve(PACKAGE_ROOT, "..", "..");

// Matches package names that bind or ship the FFmpeg/FFprobe binaries, in any
// scope/separator spelling: `fluent-ffmpeg`, `ffmpeg-static`,
// `@ffmpeg-installer/ffmpeg`, `ffprobe-static`, a bare `ffmpeg`, etc.
const FFMPEG_DEPENDENCY_PATTERN = /(?:^|[/@._-])ff(?:mpeg|probe)(?:$|[/@._-])|fluent-ffmpeg/i;

function isTestPath(relative: string): boolean {
  const posix = relative.replace(/\\/g, "/");
  if (/(^|\/)(?:test|tests|__tests__)(?:\/|$)/.test(posix)) return true;
  return /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(posix);
}

/**
 * Production tracked source only: the I-13 invariant is about product code
 * paths, and test fixtures/harnesses are not production FFmpeg call sites.
 */
function trackedProductionSourceFiles(): string[] {
  return execFileSync("git", ["ls-files", "--", "packages", "apps"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  })
    .split(/\r?\n/)
    .filter((line) => line.length > 0 && !isTestPath(line))
    .map((relative) => join(REPO_ROOT, relative));
}

interface PackageManifest {
  readonly name?: string;
  readonly exports?: Record<string, string | { readonly default?: string }>;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
}

function readManifest(packageDir: string): PackageManifest {
  return JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as PackageManifest;
}

function declaredDependencyNames(manifest: PackageManifest): string[] {
  return [
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ];
}

function resolveEntryFile(packageDir: string, manifest: PackageManifest): string {
  const root = manifest.exports?.["."];
  const relative = typeof root === "string" ? root : root?.default;
  if (relative === undefined) {
    throw new Error(`${manifest.name ?? packageDir} has no "." export entry to inspect`);
  }
  return resolve(packageDir, relative);
}

function resolveRelativeSpecifier(fromFile: string, specifier: string): string | undefined {
  if (!specifier.startsWith(".")) return undefined;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base, base.replace(/\.js$/, ".ts"), `${base}.ts`, join(base, "index.ts")];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/**
 * Collect every name reachable from a public entry's `export ...` surface,
 * following local `export * from "./x.js"` re-exports. Bounded by a visited set.
 */
function collectExportedNames(entryFile: string): Set<string> {
  const names = new Set<string>();
  const visited = new Set<string>();

  const visit = (file: string): void => {
    if (visited.has(file)) return;
    visited.add(file);
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.TS,
    );

    for (const statement of source.statements) {
      if (ts.isExportDeclaration(statement)) {
        if (statement.exportClause === undefined) {
          const specifier = statement.moduleSpecifier;
          if (specifier !== undefined && ts.isStringLiteral(specifier)) {
            const target = resolveRelativeSpecifier(file, specifier.text);
            if (target !== undefined) visit(target);
          }
          continue;
        }
        if (ts.isNamedExports(statement.exportClause)) {
          for (const element of statement.exportClause.elements) {
            names.add(element.name.text);
          }
        } else if (ts.isNamespaceExport(statement.exportClause)) {
          names.add(statement.exportClause.name.text);
        }
        continue;
      }

      if (ts.isExportAssignment(statement)) {
        names.add(statement.isExportEquals ? "export=" : "default");
        continue;
      }

      const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
      const isExported =
        modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
      if (!isExported) continue;

      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
        }
      } else if (
        (ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) ||
          ts.isTypeAliasDeclaration(statement) ||
          ts.isEnumDeclaration(statement)) &&
        statement.name !== undefined
      ) {
        names.add(statement.name.text);
      }
    }
  };

  visit(entryFile);
  return names;
}

describe("N09-04 single FFmpeg call point audit (I-13)", () => {
  // §10 Test 1 / §11 Acceptance 1: the repo-wide exclusion scan finds no
  // FFmpeg call site outside `packages/export-ffmpeg`.
  it(
    "finds no foreign FFmpeg call site across tracked production source",
    { timeout: 30_000 },
    () => {
      const tracked = trackedProductionSourceFiles();

      const result = scanForFfmpegCallSites({
        rootDir: REPO_ROOT,
        excludeDirs: [PACKAGE_ROOT],
        fileList: tracked,
      });

      expect(result.scannedFiles).toBeGreaterThan(0);
      expect(result.violations).toEqual([]);
    },
  );

  // §10 Test 2 / §11 Acceptance 2: `@motion/core` declares no FFmpeg binding
  // binary dependency.
  it("declares no FFmpeg binding dependency in @motion/core", () => {
    const manifest = readManifest(join(REPO_ROOT, "packages", "core"));
    const offenders = declaredDependencyNames(manifest).filter((name) =>
      FFMPEG_DEPENDENCY_PATTERN.test(name),
    );

    expect(offenders).toEqual([]);
  });

  // §10 Test 3 / §11 Acceptance 3: `@motion/renderer-native` exposes no
  // FFmpeg call function on its public export surface.
  it("exposes no FFmpeg call function from @motion/renderer-native public exports", () => {
    const rendererDir = join(REPO_ROOT, "packages", "renderer-native");
    const manifest = readManifest(rendererDir);
    const exportedNames = collectExportedNames(resolveEntryFile(rendererDir, manifest));

    expect(exportedNames.size).toBeGreaterThan(0);
    const offenders = [...exportedNames].filter((name) => /ffmpeg|ffprobe/i.test(name));
    expect(offenders).toEqual([]);
  });
});
