// N05-04 §10/§11 test — repository-level static scan proving the I-13 invariant:
// no workspace package other than `packages/export-ffmpeg` invokes the FFmpeg
// binaries directly.
//
// N05-04-FIX-02 closes a coverage gap: the original scanner only matched a
// literal child_process function name whose first argument was a literal
// executable string. These fixtures pin the *real* invocation shapes that must
// be detected — alias imports, executable variables, local wrapper functions,
// command arrays, namespace imports, path-qualified binaries, `exec` shell
// command strings and `shell: true` — plus negatives proving unrelated
// executables and non-child_process `.exec(...)` receivers are not flagged.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { scanForFfmpegCallSites } from "../src/sole-call-point.js";

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));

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

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function makeTempWorkspace(): string {
  const root = mkdtempSync(join(tmpdir(), "n05-04-scan-"));
  tempRoots.push(root);
  mkdirSync(join(root, "packages", "rogue", "src"), { recursive: true });
  return root;
}

function writeRogue(root: string, name: string, source: string): string {
  const file = join(root, "packages", "rogue", "src", name);
  writeFileSync(file, source);
  return file;
}

describe("scanForFfmpegCallSites — repository invariant (I-13)", () => {
  it(
    "finds no foreign FFmpeg call site in the real workspace (tracked production files only)",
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

  it("flags a direct FFmpeg invocation and a shell-enabled spawn (positive control)", () => {
    const root = makeTempWorkspace();
    writeRogue(
      root,
      "direct.ts",
      'import { spawn } from "node:child_process";\nspawn("ffmpeg", ["-i", "in.mp4"]);\n',
    );
    writeRogue(
      root,
      "shell.ts",
      'import { spawn } from "node:child_process";\nspawn("kino", [], { shell: true });\n',
    );
    writeRogue(
      root,
      "benign.ts",
      'const renderers = ["canvas", "remotion", "ffmpeg"] as const;\nconst needle = "exec(";\n',
    );

    const result = scanForFfmpegCallSites({ rootDir: root });

    const rules = result.violations.map((violation) => violation.rule);
    expect(rules).toContain("direct-ffmpeg-invocation");
    expect(rules).toContain("shell-enabled-spawn");
    expect(result.violations.some((violation) => violation.file.endsWith("benign.ts"))).toBe(false);
  });

  it("detects an ffprobe invocation too", () => {
    const root = makeTempWorkspace();
    writeRogue(
      root,
      "probe.ts",
      'import { execFileSync } from "node:child_process";\nexecFileSync("ffprobe", ["-v", "error"]);\n',
    );

    const result = scanForFfmpegCallSites({ rootDir: root });
    expect(result.violations.map((v) => v.rule)).toContain("direct-ffmpeg-invocation");
  });

  it("detects an aliased child_process import", () => {
    const root = makeTempWorkspace();
    const file = writeRogue(
      root,
      "alias.ts",
      'import { spawn as launch } from "node:child_process";\nlaunch("ffmpeg", ["-i", "in.mp4"]);\n',
    );
    const result = scanForFfmpegCallSites({ rootDir: root });
    expect(
      result.violations.some((v) => v.rule === "direct-ffmpeg-invocation" && v.file === file),
    ).toBe(true);
  });

  it("detects an executable held in a variable", () => {
    const root = makeTempWorkspace();
    const file = writeRogue(
      root,
      "variable.ts",
      'import { execFile } from "node:child_process";\nconst FFMPEG_BIN = "ffmpeg";\nexecFile(FFMPEG_BIN, ["-i", "in.mp4"]);\n',
    );
    const result = scanForFfmpegCallSites({ rootDir: root });
    expect(
      result.violations.some((v) => v.rule === "direct-ffmpeg-invocation" && v.file === file),
    ).toBe(true);
  });

  it("detects an executable forwarded through a local wrapper function", () => {
    const root = makeTempWorkspace();
    const file = writeRogue(
      root,
      "wrapper.ts",
      'import { spawn } from "node:child_process";\nconst runBinary = (binary: string, args: string[]) => spawn(binary, args);\nrunBinary("ffmpeg", ["-i", "in.mp4"]);\n',
    );
    const result = scanForFfmpegCallSites({ rootDir: root });
    expect(
      result.violations.some((v) => v.rule === "direct-ffmpeg-invocation" && v.file === file),
    ).toBe(true);
  });

  it("detects an executable taken from a command array", () => {
    const root = makeTempWorkspace();
    const file = writeRogue(
      root,
      "array.ts",
      'import { spawn } from "node:child_process";\nconst argv = ["ffprobe", "-v", "error"];\nspawn(argv[0]!, argv.slice(1));\n',
    );
    const result = scanForFfmpegCallSites({ rootDir: root });
    expect(
      result.violations.some((v) => v.rule === "direct-ffmpeg-invocation" && v.file === file),
    ).toBe(true);
  });

  it("detects a namespace-wrapped child_process call", () => {
    const root = makeTempWorkspace();
    const file = writeRogue(
      root,
      "namespace.ts",
      'import * as cp from "node:child_process";\ncp.execFile("/usr/bin/ffmpeg", ["-i", "in.mp4"]);\n',
    );
    const result = scanForFfmpegCallSites({ rootDir: root });
    expect(
      result.violations.some((v) => v.rule === "direct-ffmpeg-invocation" && v.file === file),
    ).toBe(true);
  });

  it("detects a path-qualified Windows ffmpeg.exe target", () => {
    const root = makeTempWorkspace();
    const file = writeRogue(
      root,
      "windows.ts",
      'import { execFileSync } from "node:child_process";\nexecFileSync("C:\\\\tools\\\\ffmpeg\\\\bin\\\\ffmpeg.exe", ["-version"]);\n',
    );
    const result = scanForFfmpegCallSites({ rootDir: root });
    expect(
      result.violations.some((v) => v.rule === "direct-ffmpeg-invocation" && v.file === file),
    ).toBe(true);
  });

  it("detects ffmpeg inside a child_process.exec shell command string", () => {
    const root = makeTempWorkspace();
    const file = writeRogue(
      root,
      "exec-string.ts",
      'import { exec } from "node:child_process";\nexec("ffmpeg -i in.mp4 out.mp4");\n',
    );
    const result = scanForFfmpegCallSites({ rootDir: root });
    expect(
      result.violations.some((v) => v.rule === "direct-ffmpeg-invocation" && v.file === file),
    ).toBe(true);
  });

  it("does not flag unrelated executables, non-child_process .exec receivers or lookalikes", () => {
    const root = makeTempWorkspace();
    const file = writeRogue(
      root,
      "unrelated.ts",
      [
        'import { spawn, execFileSync } from "node:child_process";',
        'spawn("node", ["-v"]);',
        'execFileSync("taskkill", ["/pid", "1", "/T", "/F"]);',
        'spawn("ffmpeg-static-shim", ["--version"]);',
        'spawn("myffmpeg", []);',
        "const db = { exec: (sql: string): string => sql };",
        'db.exec("PRAGMA journal_mode = WAL;");',
        'const renderers = ["canvas", "remotion", "ffmpeg"] as const;',
        'const needle = "exec(";',
        "",
      ].join("\n"),
    );

    const result = scanForFfmpegCallSites({ rootDir: root });
    expect(result.violations.some((v) => v.file === file)).toBe(false);
  });

  it("does not scan untracked files when an explicit tracked file list is supplied", () => {
    const root = makeTempWorkspace();
    const tracked = writeRogue(
      root,
      "tracked.ts",
      'import { spawnSync } from "node:child_process";\nspawnSync("node", ["-v"]);\n',
    );
    // Present on disk (a fixture / generated file) but NOT in the tracked list;
    // it must be ignored so the repository scan reflects committed source only.
    writeRogue(
      root,
      "untracked.ts",
      'import { spawn } from "node:child_process";\nspawn("ffmpeg", ["-i", "in.mp4"]);\n',
    );

    const result = scanForFfmpegCallSites({ rootDir: root, fileList: [tracked] });

    expect(result.scannedFiles).toBe(1);
    expect(result.violations).toEqual([]);
  });
});
