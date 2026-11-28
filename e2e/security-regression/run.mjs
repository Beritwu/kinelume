#!/usr/bin/env node
// N10-04-e2e-security-invariant-regression — tiered test runner.
//
// Authority: docs/construction/N10-integration-closure/
//   N10-04-e2e-security-invariant-regression.md §10/§11 — the suite must report
//   the ARCHITECTURE.md §3.1 priority tiers separately, and the blocking tier
//   (I-1, I-2, I-5, I-13) must be 100% green for the node to be DONE.
//
// Usage: node e2e/security-regression/run.mjs
// It invokes the dedicated Vitest project once per tier and prints a summary.
// Exit code is non-zero only when a BLOCKING tier test fails; compliance and
// capability failures are reported (and must be recorded) but are not the
// node's gating signal by themselves (node §12).
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const vitestBin = resolve(repoRoot, "node_modules", "vitest", "vitest.mjs");

const TIERS = [
  {
    id: "blocking",
    label: "BLOCKING (I-1, I-2, I-5, I-13) — must be 100% green",
    dir: "e2e/security-regression/blocking",
    gating: true,
  },
  {
    id: "compliance",
    label: "COMPLIANCE (I-3, I-4, I-6, I-8, I-14)",
    dir: "e2e/security-regression/compliance",
    gating: false,
  },
  {
    id: "capability",
    label: "CAPABILITY-CONDITIONAL (I-7, I-9, I-10, I-11, I-12)",
    dir: "e2e/security-regression/capability",
    gating: false,
  },
];

const results = [];
for (const tier of TIERS) {
  console.log(`\n=== ${tier.label} ===\n`);
  const outcome = spawnSync(
    process.execPath,
    [vitestBin, "run", "--config", "e2e/security-regression/vitest.config.ts", tier.dir],
    { cwd: repoRoot, stdio: "inherit" },
  );
  results.push({ ...tier, status: outcome.status === 0 ? "PASS" : "FAIL" });
}

console.log("\n=== N10-04 security-regression tier summary ===");
for (const result of results) {
  console.log(`${result.status.padEnd(4)}  ${result.label}`);
}

const blockingFailed = results.some((result) => result.gating && result.status !== "PASS");
if (blockingFailed) {
  console.error("\nBLOCKING tier failed: the node may not be marked DONE (node §11.5/§12).");
  process.exitCode = 1;
}
