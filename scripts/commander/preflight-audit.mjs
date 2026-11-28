#!/usr/bin/env node
/**
 * Workflow Fact Plane — Audit Handoff Preflight for svgvideo (Video Master).
 *
 * Computes the `baseline..head` changed paths and compares them against
 * Writable/Forbidden/Read-only scope text extracted from the node's own
 * SCOPE_RULING / TASK_PACKAGE / FIX_PACKAGE messages (or `docs/construction`
 * node spec if `--spec <path>` is given).
 *
 * Zero npm dependencies. Read-only.
 *
 * Usage:
 *   node scripts/commander/preflight-audit.mjs --node <NODE> [--baseline <SHA>] [--head <SHA>] [--spec <path>]
 */

import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import {
  DEV_DIR,
  FACTORY_DIR,
  PROJECT_ROOT,
  TASKS_DIR,
  git,
  loadMessages,
  matchesScopeEntry,
} from "./lib/ledger.mjs";

const args = process.argv.slice(2);

function readArg(name) {
  const index = args.indexOf(name);
  if (index === -1 || index === args.length - 1) return null;
  return args[index + 1];
}

const node = readArg("--node");
if (!node) {
  console.error(
    "usage: node scripts/commander/preflight-audit.mjs --node <NODE> [--baseline <SHA>] [--head <SHA>] [--spec <path>]",
  );
  process.exit(2);
}
let baseline = readArg("--baseline");
const head = readArg("--head") ?? "HEAD";
const explicitSpec = readArg("--spec");

const ADVISORY = "MECHANICAL PREFLIGHT — ADVISORY ONLY, DOES NOT REPLACE AUDITOR VERIFICATION";

function rel(path) {
  return relative(PROJECT_ROOT, path).replace(/\\/g, "/");
}

const CATEGORY_KEYWORDS = [
  ["writable", /Writable|可写|允许改动|In-Scope Files/i],
  ["forbidden", /Forbidden|禁止|Out-of-Scope/i],
  ["readonly", /Read-only|Readonly|只读/i],
];

function detectCategory(text, maxIndex) {
  for (const [category, pattern] of CATEGORY_KEYWORDS) {
    const match = text.match(pattern);
    if (match && (maxIndex === null || match.index <= maxIndex)) return category;
  }
  return null;
}

function looksLikePath(token) {
  const value = String(token).trim();
  if (!value) return false;
  if (/[/\\]/.test(value)) return true;
  if (/\.(md|ts|tsx|mjs|cjs|js|json|sh|ps1|py|yml|yaml)$/i.test(value)) return true;
  return value === "package.json" || value === "pnpm-lock.yaml";
}

function extractScopes(text) {
  const scopes = { writable: [], forbidden: [], readonly: [] };
  let current = null;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const headingMatch = rawLine.match(/^\s{0,3}#{1,6}\s+(.*)$/);
    if (headingMatch) {
      current = detectCategory(headingMatch[1], null);
      continue;
    }
    const started = detectCategory(rawLine, 40);
    if (started) current = started;
    if (!current) continue;
    for (const match of rawLine.matchAll(/`([^`]+)`/g)) {
      const token = match[1].trim();
      if (looksLikePath(token)) scopes[current].push(token);
    }
  }
  for (const key of Object.keys(scopes)) scopes[key] = [...new Set(scopes[key])];
  return scopes;
}

function extractBody(raw) {
  const match = String(raw).match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/);
  return match ? match[1] : String(raw);
}

const allMessages = loadMessages();
const nodeMessages = allMessages.filter((message) => message.fields.node === node);

const scopeMessages = nodeMessages
  .filter((message) =>
    ["SCOPE_RULING", "TASK_PACKAGE", "FIX_PACKAGE"].includes(message.fields.type),
  )
  .sort((a, b) => String(a.fields.msg_id).localeCompare(String(b.fields.msg_id)));

const mergedScopes = { writable: [], forbidden: [], readonly: [] };
const scopeSourcePaths = [];
for (const message of scopeMessages) {
  scopeSourcePaths.push(rel(message.path));
  const scopes = extractScopes(extractBody(message.raw));
  for (const key of Object.keys(mergedScopes)) mergedScopes[key].push(...scopes[key]);
}

if (explicitSpec) {
  const specAbs = resolve(PROJECT_ROOT, explicitSpec);
  if (!existsSync(specAbs)) {
    console.error(`error: --spec file does not exist: ${explicitSpec}`);
    process.exit(2);
  }
  scopeSourcePaths.push(rel(specAbs));
  const scopes = extractScopes(readFileSync(specAbs, "utf8"));
  for (const key of Object.keys(mergedScopes)) mergedScopes[key].push(...scopes[key]);
}

for (const key of Object.keys(mergedScopes)) mergedScopes[key] = [...new Set(mergedScopes[key])];

const latestScopeMessage =
  scopeMessages.length > 0 ? scopeMessages[scopeMessages.length - 1] : null;

if (!baseline) {
  const latestReport = [...nodeMessages]
    .filter((message) => message.fields.type === "NODE_REPORT")
    .sort((a, b) => String(a.fields.msg_id).localeCompare(String(b.fields.msg_id)))
    .pop();
  if (latestReport) {
    const match = latestReport.raw.match(
      /(?:交付锚点|[Dd]elivery(?:\s+commit|\s+anchor)?)[^`]*`([0-9a-f]{7,40})`/,
    );
    if (match) {
      const parent = git(["rev-parse", `${match[1]}^`], { allowFailure: true });
      if (parent.ok) baseline = parent.stdout.trim();
    }
  }
}

if (!baseline) {
  console.error(
    "error: no --baseline given and no delivery-anchor parent could be derived from the node NODE_REPORT",
  );
  process.exit(2);
}

const resolvedHead = git(["rev-parse", head], { allowFailure: true });
if (!resolvedHead.ok) {
  console.error(`error: could not resolve head ${head}`);
  process.exit(2);
}
const headSha = resolvedHead.stdout.trim();

const changed = git(["diff", "--name-only", `${baseline}..${headSha}`], { allowFailure: true });
const changedPaths = changed.ok
  ? changed.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  : [];

const hardErrors = [];
const deviations = [];
const conflicts = [];
for (const path of changedPaths) {
  const inForbidden = mergedScopes.forbidden.some((entry) => matchesScopeEntry(path, entry));
  const inWritable = mergedScopes.writable.some((entry) => matchesScopeEntry(path, entry));
  if (inForbidden && inWritable) {
    conflicts.push(path);
  } else if (inForbidden) {
    hardErrors.push(path);
  } else if (!inWritable) {
    deviations.push(path);
  }
}

const taskPackagePath = [
  join(TASKS_DIR, `TASK-PACKAGE-${node}.md`),
  ...scopeMessages.filter((message) => message.fields.type === "TASK_PACKAGE").map((m) => m.path),
].find((path) => existsSync(path));
const nodeDir = join(DEV_DIR, node);
const acceptancePath = join(nodeDir, "ACCEPTANCE.md");
const factoryProofPath = join(PROJECT_ROOT, "docs", "construction", "proof", `${node}.md`);
const latestReport = [...nodeMessages]
  .filter((message) => message.fields.type === "NODE_REPORT")
  .sort((a, b) => String(a.fields.msg_id).localeCompare(String(b.fields.msg_id)))
  .pop();

console.log(ADVISORY);
console.log(`node: ${node}`);
console.log(`baseline: ${baseline}`);
console.log(`head: ${headSha}`);
console.log(
  `scope sources: ${scopeSourcePaths.length === 0 ? "(none found)" : scopeSourcePaths.join(", ")}`,
);
console.log(
  `latest protocol package/ruling: ${latestScopeMessage ? `${rel(latestScopeMessage.path)} (msg_id ${latestScopeMessage.fields.msg_id})` : "(none)"}`,
);
console.log("");
console.log("--- Extracted scope entries ---");
for (const key of ["writable", "forbidden", "readonly"]) {
  console.log(
    `${key}: ${mergedScopes[key].length === 0 ? "(none)" : mergedScopes[key].join(", ")}`,
  );
}
console.log("");
console.log(
  `--- Changed paths (git diff --name-only ${baseline}..${headSha}) — ${changedPaths.length} path(s) ---`,
);
for (const path of changedPaths) {
  const tag = hardErrors.includes(path)
    ? "FORBIDDEN_PATH_HIT"
    : deviations.includes(path)
      ? "POSSIBLE_SCOPE_DEVIATION"
      : conflicts.includes(path)
        ? "FORBIDDEN+BUT_WRITABLE (amendment resolves in favour of Writable)"
        : "writable-match";
  console.log(`  ${path}  [${tag}]`);
}
console.log("");
if (hardErrors.length > 0) {
  console.log(`HARD ERROR FORBIDDEN_PATH_HIT (${hardErrors.length}):`);
  for (const path of hardErrors) console.log(`  ${path}`);
} else {
  console.log(
    "hard errors: none (no changed path exactly equals/nests under an extracted Forbidden entry)",
  );
}
if (deviations.length > 0) {
  console.log(`POSSIBLE_SCOPE_DEVIATION (${deviations.length}) — advisory, NOT a conclusion:`);
  for (const path of deviations) console.log(`  ${path}`);
} else {
  console.log("possible scope deviations: none");
}
console.log("");
console.log("--- Audit Summary References ---");
console.log(`node: ${node}`);
console.log(`baseline_sha: ${baseline}`);
console.log(`head_sha: ${headSha}`);
console.log(`task_package_path: ${taskPackagePath ? rel(taskPackagePath) : "(not found)"}`);
console.log(`acceptance_path: ${existsSync(acceptancePath) ? rel(acceptancePath) : "(not found)"}`);
console.log(
  `proof_path: ${existsSync(factoryProofPath) ? rel(factoryProofPath) : existsSync(FACTORY_DIR) ? "(not yet written)" : "(n/a)"}`,
);
console.log(`node_report_path: ${latestReport ? rel(latestReport.path) : "(not found)"}`);
console.log(ADVISORY);

process.exit(hardErrors.length > 0 ? 1 : 0);
