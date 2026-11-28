#!/usr/bin/env node
// FP51 §6 item 5 (b) — required-evidence checker.
//
// Usage:
//   node scripts/check-required-evidence.mjs <node-id> <report...>
//
// Reads docs/construction/VM-FACTORY-001/REQUIRED-EVIDENCE.json and one or more
// test reports (a Vitest `--reporter=json` JSON file, or a node:test TAP file)
// and exits:
//   0  every required suite for <node-id> is present, has no skipped/todo test,
//      meets its `minPassed`, and ran with all of its gating env vars set;
//   1  a required suite is absent, skipped, short, or its gate env was unset
//      (also: the node id is unknown to the manifest);
//   2  usage error (no report argument) — it can never pass vacuously.
//
// The checker verifies the REPORT only; the manifest lists which suites each
// node must show executed.
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const manifestPath =
  typeof process.env.REQUIRED_EVIDENCE_MANIFEST === "string" &&
  process.env.REQUIRED_EVIDENCE_MANIFEST.length > 0
    ? resolve(process.env.REQUIRED_EVIDENCE_MANIFEST)
    : resolve(repoRoot, "docs", "construction", "VM-FACTORY-001", "REQUIRED-EVIDENCE.json");

function usage(message) {
  process.stderr.write(`check-required-evidence: ${message}\n`);
  process.stderr.write(
    "usage: node scripts/check-required-evidence.mjs <node-id> <report...>\n" +
      "  produce a report with, e.g.:\n" +
      "    pnpm vitest run --reporter=json --outputFile=report.json <file>\n" +
      "    node --test --test-reporter=tap e2e/happy-path/happy-path.e2e.test.mjs > report.tap\n",
  );
  process.exit(2);
}

const [, , nodeId, ...reportPaths] = process.argv;
if (nodeId === undefined || nodeId.length === 0) {
  usage("a node id is required");
}
if (reportPaths.length === 0) {
  usage("at least one report file is required (a report is never assumed)");
}
if (!existsSync(manifestPath)) {
  process.stderr.write(`check-required-evidence: manifest not found at ${manifestPath}\n`);
  process.exit(1);
}

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const suiteById = new Map((manifest.suites ?? []).map((suite) => [suite.id, suite]));
const requiredIds = manifest.nodes?.[nodeId];
if (!Array.isArray(requiredIds)) {
  process.stderr.write(
    `check-required-evidence: node ${nodeId} is not listed in REQUIRED-EVIDENCE.json ` +
      `(nodes: ${Object.keys(manifest.nodes ?? {}).join(", ") || "none"})\n`,
  );
  process.exit(1);
}

const normalize = (value) => value.replace(/\\/g, "/");

/** Parse a Vitest JSON report into a map of normalized file path -> counts. */
function parseVitestReport(text) {
  const parsed = JSON.parse(text);
  const files = new Map();
  const results = parsed.testResults ?? parsed.testResults ?? [];
  for (const result of results) {
    const name = normalize(String(result.name ?? result.file ?? ""));
    let passed = 0;
    let failed = 0;
    let skipped = 0;
    let todo = 0;
    for (const assertion of result.assertionResults ?? []) {
      const status = assertion.status ?? assertion.state;
      if (status === "passed") passed += 1;
      else if (status === "failed") failed += 1;
      else if (status === "todo") todo += 1;
      else skipped += 1;
    }
    files.set(name, { passed, failed, skipped, todo });
  }
  return files;
}

/** Parse a node:test TAP stream into a single aggregate (the e2e file). */
function parseTapReport(text, suiteFile) {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  let todo = 0;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const tap = /^(ok|not ok)\s+\d+\s+-\s+(.*)$/.exec(line);
    if (tap === null) continue;
    const name = tap[2] ?? "";
    if (/#\s*SKIP\b/i.test(name)) skipped += 1;
    else if (/#\s*TODO\b/i.test(name)) todo += 1;
    else if (tap[1] === "ok") passed += 1;
    else failed += 1;
  }
  return new Map([[normalize(suiteFile), { passed, failed, skipped, todo }]]);
}

const parsedFiles = new Map();
for (const reportPath of reportPaths) {
  const text = readFileSync(reportPath, "utf8");
  let parsed;
  try {
    parsed = parseVitestReport(text);
  } catch {
    parsed = parseTapReport(text, "");
  }
  for (const [file, counts] of parsed) {
    if (file.length === 0) {
      // TAP has no file name of its own; attach to every required node:test
      // suite's file below by re-keying at lookup time.
      parsedFiles.set("\u0000tap", counts);
    } else {
      parsedFiles.set(file, counts);
    }
  }
}

function countsFor(file, kind) {
  const wanted = normalize(file);
  for (const [name, counts] of parsedFiles) {
    if (name === "\u0000tap") {
      if (kind === "node-test") return counts;
      continue;
    }
    if (name === wanted || name.endsWith(wanted) || wanted.endsWith(name)) return counts;
  }
  return undefined;
}

const problems = [];
for (const suiteId of requiredIds) {
  const suite = suiteById.get(suiteId);
  if (suite === undefined) {
    problems.push(`suite ${suiteId}: listed for ${nodeId} but absent from "suites"`);
    continue;
  }
  const unset = (suite.env ?? []).filter((name) => {
    const value = process.env[name];
    return value === undefined || value.length === 0;
  });
  if (unset.length > 0) {
    problems.push(`${suite.id}: gating env unset (${unset.join(", ")})`);
  }
  const counts = countsFor(suite.file, suite.kind);
  if (counts === undefined) {
    problems.push(`${suite.id}: no report entry for ${suite.file} (suite did not run)`);
    continue;
  }
  if (counts.skipped > 0 || counts.todo > 0) {
    problems.push(
      `${suite.id}: ${suite.file} has skipped=${counts.skipped} todo=${counts.todo} (must be 0)`,
    );
  }
  const minPassed = suite.minPassed ?? 1;
  if (counts.passed < minPassed) {
    problems.push(
      `${suite.id}: ${suite.file} passed=${counts.passed} < minPassed=${minPassed}`,
    );
  }
}

if (problems.length > 0) {
  process.stderr.write(`check-required-evidence: ${nodeId} FAILED\n`);
  for (const problem of problems) process.stderr.write(`  - ${problem}\n`);
  process.exit(1);
}

process.stdout.write(
  `check-required-evidence: ${nodeId} OK (${requiredIds.length} required suite(s), ` +
    `skipped=0, reports=${reportPaths.map((p) => normalize(p)).join(",")})\n`,
);
process.exit(0);
