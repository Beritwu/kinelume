#!/usr/bin/env node
/**
 * Incremental Prettier check (`format:changed`) for svgvideo.
 *
 * Why this exists: `pnpm run format` (`prettier --check .`) scans historical
 * research/evidence files across the entire monorepo. `format:changed` checks
 * (or writes with `--write`) ONLY the JS/TS/Markdown/JSON/YAML files added or
 * modified in the current working tree, staged index, local branch diff, or CI
 * push/PR range — keeping historical untouched files untouched.
 *
 * Modes:
 *   1. CI mode (when `GITHUB_EVENT_NAME` is `pull_request` or `push`):
 *      - `pull_request`: diffs `PR_BASE_SHA..PR_HEAD_SHA`
 *      - `push`: diffs `PUSH_BEFORE_SHA..HEAD` (honest skip on initial zero SHA
 *        or unreachable force-push base)
 *   2. Local mode (default when `GITHUB_EVENT_NAME` is unset, or `--base <rev>`):
 *      - With `--staged`: checks staged files (`git diff --cached`)
 *      - With `--base <rev>`: checks `<rev>..HEAD` plus uncommitted tracked/untracked changes
 *      - Default local: checks uncommitted tracked/staged/untracked files; if clean,
 *        checks `HEAD~1..HEAD`
 *
 * Flags:
 *   --write     Run `prettier --write` instead of `prettier --check`
 *   --staged    Check only staged files in local mode
 *   --base <r>  Compare against git revision `<r>` in local mode
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const CHECKED_EXTENSIONS = new Set([
  ".js",
  ".cjs",
  ".mjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".json",
  ".md",
  ".yml",
  ".yaml",
]);

const SKIP_PREFIXES = [".claude/worktrees/", ".kilo/worktrees/", ".kilocode/worktrees/"];

const SKIP_EXACT = new Set(["pnpm-lock.yaml"]);

const ZERO_SHA = "0000000000000000000000000000000000000000";

const argv = process.argv.slice(2);
const writeMode = argv.includes("--write");
const stagedOnly = argv.includes("--staged");
const baseIdx = argv.indexOf("--base");
const explicitBase = baseIdx !== -1 && baseIdx + 1 < argv.length ? argv[baseIdx + 1] : null;

function fail(message) {
  console.error(`[format:changed] ERROR: ${message}`);
  process.exit(1);
}

function runGit(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.error) {
    fail(`could not execute "git ${args.join(" ")}": ${result.error.message}`);
  }
  return result;
}

function linesOf(stdout) {
  return String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function collectCandidateFiles() {
  const eventName = process.env.GITHUB_EVENT_NAME;
  if (eventName && !explicitBase && !stagedOnly) {
    let baseSha;
    let endSha;
    if (eventName === "pull_request") {
      baseSha = process.env.PR_BASE_SHA;
      endSha = process.env.PR_HEAD_SHA;
      if (!baseSha || !endSha) {
        fail('GITHUB_EVENT_NAME="pull_request" requires PR_BASE_SHA and PR_HEAD_SHA.');
      }
    } else if (eventName === "push") {
      baseSha = process.env.PUSH_BEFORE_SHA;
      endSha = "HEAD";
      if (!baseSha) {
        fail('GITHUB_EVENT_NAME="push" requires PUSH_BEFORE_SHA.');
      }
      if (baseSha === ZERO_SHA) {
        console.log("[format:changed] SKIPPING: initial branch push (all-zero PUSH_BEFORE_SHA).");
        process.exit(0);
      }
      const cat = runGit(["cat-file", "-e", baseSha]);
      if (cat.status !== 0) {
        console.log(
          `[format:changed] SKIPPING: PUSH_BEFORE_SHA ${baseSha} is not reachable locally.`,
        );
        process.exit(0);
      }
    } else {
      fail(`unsupported GITHUB_EVENT_NAME ${JSON.stringify(eventName)}.`);
    }
    console.log(`[format:changed] CI event="${eventName}" range=${baseSha}..${endSha}`);
    const diff = runGit(["diff", "--name-only", "--diff-filter=d", baseSha, endSha]);
    if (diff.status !== 0) {
      fail(`git diff ${baseSha} ${endSha} failed: ${(diff.stderr || "").trim()}`);
    }
    return linesOf(diff.stdout);
  }

  if (stagedOnly) {
    const staged = runGit(["diff", "--cached", "--name-only", "--diff-filter=d"]);
    if (staged.status !== 0) fail(`git diff --cached failed: ${(staged.stderr || "").trim()}`);
    console.log("[format:changed] Local staged mode");
    return linesOf(staged.stdout);
  }

  const files = new Set();
  if (explicitBase) {
    const diff = runGit(["diff", "--name-only", "--diff-filter=d", explicitBase, "HEAD"]);
    if (diff.status !== 0) {
      fail(`git diff ${explicitBase} HEAD failed: ${(diff.stderr || "").trim()}`);
    }
    for (const f of linesOf(diff.stdout)) files.add(f);
  }

  const unstaged = runGit(["diff", "--name-only", "--diff-filter=d"]);
  const staged = runGit(["diff", "--cached", "--name-only", "--diff-filter=d"]);
  const untracked = runGit(["ls-files", "--others", "--exclude-standard"]);
  for (const f of [
    ...linesOf(unstaged.stdout),
    ...linesOf(staged.stdout),
    ...linesOf(untracked.stdout),
  ]) {
    files.add(f);
  }

  if (files.size === 0 && !explicitBase) {
    const lastCommit = runGit(["diff", "--name-only", "--diff-filter=d", "HEAD~1", "HEAD"]);
    if (lastCommit.status === 0) {
      console.log("[format:changed] Working tree clean; checking latest commit (HEAD~1..HEAD)");
      for (const f of linesOf(lastCommit.stdout)) files.add(f);
    }
  } else {
    console.log(
      `[format:changed] Local mode${explicitBase ? ` (base=${explicitBase} + working tree)` : " (working tree)"}`,
    );
  }
  return [...files];
}

const candidates = collectCandidateFiles();
const checkableFiles = candidates
  .map((f) => f.replace(/\\/g, "/"))
  .filter((file) => {
    if (!existsSync(file)) return false;
    if (SKIP_EXACT.has(file)) return false;
    if (SKIP_PREFIXES.some((prefix) => file.startsWith(prefix))) return false;
    const dot = file.lastIndexOf(".");
    return dot !== -1 && CHECKED_EXTENSIONS.has(file.slice(dot));
  });

console.log(
  `[format:changed] ${candidates.length} candidate file(s), ${checkableFiles.length} checkable file(s).`,
);

if (checkableFiles.length === 0) {
  console.log("[format:changed] Nothing to check.");
  process.exit(0);
}

const require = createRequire(import.meta.url);
let prettierBin;
try {
  prettierBin = require.resolve("prettier/bin/prettier.cjs");
} catch (error) {
  fail(`could not resolve "prettier" CLI (${error.message}). Run pnpm install first.`);
}

const modeFlag = writeMode ? "--write" : "--check";
const prettier = spawnSync(
  process.execPath,
  [prettierBin, "--ignore-unknown", modeFlag, ...checkableFiles],
  { stdio: "inherit" },
);
if (prettier.error) {
  fail(`could not execute prettier: ${prettier.error.message}`);
}

const exitCode = prettier.status === null ? 1 : prettier.status;
console.log(`[format:changed] prettier ${modeFlag} exited ${exitCode}`);
process.exit(exitCode);
