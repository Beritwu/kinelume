#!/usr/bin/env node
/**
 * Workflow Fact Plane — real `record`/`report` local-loop self-test for svgvideo.
 *
 * Records runtime events (`executor_start`, `audit_start`) into
 * `.git/svgvideo-workflow/telemetry.jsonl`, asserts `git status --porcelain`
 * is byte-for-byte unchanged around the writes, and replays them via `report`.
 *
 * Usage: node scripts/commander/selftest.mjs
 */

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const TELEMETRY = join(SCRIPT_DIR, "telemetry.mjs");
const TEST_NODE = "SVGVIDEO-SELFTEST";

let failures = 0;
function check(name, pass, detail) {
  const status = pass ? "PASS" : "FAIL";
  if (!pass) failures += 1;
  console.log(`[${status}] ${name}${detail ? `: ${detail}` : ""}`);
}

function trackedStatus() {
  return execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" });
}

function runTelemetry(telemetryArgs) {
  return execFileSync(process.execPath, [TELEMETRY, ...telemetryArgs], { encoding: "utf8" });
}

console.log(`selftest: real record/report local loop for node ${TEST_NODE}`);

const before = trackedStatus();
runTelemetry([
  "record",
  "--event",
  "executor_start",
  "--node",
  TEST_NODE,
  "--extra",
  '{"source":"selftest"}',
]);
runTelemetry([
  "record",
  "--event",
  "audit_start",
  "--node",
  TEST_NODE,
  "--extra",
  '{"source":"selftest"}',
]);
const after = trackedStatus();

check(
  "tracked git status --porcelain byte-identical around record",
  before === after,
  before === after ? "0 byte difference" : "output changed",
);

const reportJson = JSON.parse(runTelemetry(["report", "--node", TEST_NODE, "--json"]));
const events = (reportJson.localRecords?.records ?? []).map((record) => record.event);
check(
  "report replays recorded executor_start",
  events.includes("executor_start"),
  `events: ${events.join(", ")}`,
);
check(
  "report replays recorded audit_start",
  events.includes("audit_start"),
  `events: ${events.join(", ")}`,
);
check(
  "report labels local records as local-only",
  /local-only/.test(reportJson.localRecords?.label ?? ""),
  reportJson.localRecords?.label ?? "(missing label)",
);

console.log(`selftest result: ${failures === 0 ? "PASS" : `FAIL (${failures} check(s))`}`);
process.exit(failures === 0 ? 0 : 1);
