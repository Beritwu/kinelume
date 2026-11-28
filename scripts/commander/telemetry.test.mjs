// Workflow Fact Plane regression tests adapted for svgvideo (Video Master).
// Zero external dependencies: Node built-in `node:test` / `node:assert` only.
//
// Run with:
//   node --test scripts/commander/telemetry.test.mjs

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  PROJECT_ROOT,
  classifyNodeFamily,
  isLifecycleNode,
  loadMessages,
  matchesScopeEntry,
  parseFactoryIndex,
  parseLedger,
  parseMessageFrontmatter,
} from "./lib/ledger.mjs";

const TELEMETRY = join(PROJECT_ROOT, "scripts", "commander", "telemetry.mjs");
const PROBE_STATE = join(PROJECT_ROOT, "scripts", "commander", "probe-state.mjs");

function runNodeJson(script, args = []) {
  const out = execFileSync(process.execPath, [script, ...args], {
    cwd: PROJECT_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out);
}

test("real svgvideo LEDGER and message files parse cleanly without LEDGER.md collision", () => {
  const rows = parseLedger();
  assert.ok(rows.length >= 1, "LEDGER must contain at least initialized row 0001");
  assert.equal(rows[0].seq, "0001");
  assert.equal(rows[0].node, "PROTOCOL");

  const messages = loadMessages();
  assert.ok(messages.length >= 1, "specs/comms must contain at least message 0001");
  assert.ok(!messages.some((m) => m.file === "LEDGER.md"), "LEDGER.md must not load as a message");
});

test("UTF-8 BOM-prefixed message frontmatter parses with zero missing fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "svgvideo-ledger-test-"));
  try {
    const bomPath = join(dir, "0002-COMMANDER-to-Worker-TASK_PACKAGE-FP44.md");
    const content =
      "\ufeff---\n" +
      'msg_id: "0002"\n' +
      "type: TASK_PACKAGE\n" +
      "from: COMMANDER\n" +
      "to: Worker\n" +
      "node: FP44\n" +
      'in_reply_to: "0001"\n' +
      'created_at: "2026-11-14T23:30:00+08:00"\n' +
      "requires_response: true\n" +
      "---\n\nBody.\n";
    writeFileSync(bomPath, content, "utf8");
    const parsed = parseMessageFrontmatter(bomPath);
    assert.deepEqual(parsed.missing, []);
    assert.equal(parsed.fields.msg_id, "0002");
    assert.equal(parsed.fields.node, "FP44");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("svgvideo node families and lifecycle heuristics classify FPxx, Nxx, and PROTOCOL", () => {
  assert.equal(classifyNodeFamily("FP44").family, "FP");
  assert.equal(classifyNodeFamily("FP50-FIX-02").family, "FP-FIX");
  assert.equal(classifyNodeFamily("N05-04").family, "N");
  assert.equal(classifyNodeFamily("N05-FIX-01").family, "N-FIX");

  assert.equal(isLifecycleNode("FP44").isLifecycle, true);
  assert.equal(isLifecycleNode("N08-06").isLifecycle, true);
  assert.equal(isLifecycleNode("PROTOCOL").isLifecycle, false);
  assert.equal(isLifecycleNode("ACR-FACTORY-FP50-001").isLifecycle, false);
});

test("VM-FACTORY-001/INDEX.md main and corrective tables parse real repository state", () => {
  const factory = parseFactoryIndex();
  assert.equal(factory.present, true);
  assert.ok(factory.mainNodes.length >= 50, "VM-FACTORY-001 main table has 50+ FP nodes");
  assert.ok(factory.correctiveNodes.length >= 10, "VM-FACTORY-001 corrective table is populated");
});

test("probe-state and telemetry aggregate run cleanly in --json mode", () => {
  const state = runNodeJson(PROBE_STATE, ["--json"]);
  assert.equal(state.tool, "probe-state");
  assert.equal(state.vmFactory001.present, true);
  assert.deepEqual(state.projectIndex.warnings, []);

  const agg = runNodeJson(TELEMETRY, ["aggregate", "--json"]);
  assert.equal(agg.tool, "telemetry-aggregate");
  assert.equal(agg.scope.deduped_message_file_count, loadMessages().length);
  assert.match(agg.metadata.definitions.audit_retry_rate, /NOT the rate of failure-then-retry/i);
});

test("matchesScopeEntry supports directory prefixes and globs", () => {
  assert.equal(matchesScopeEntry("packages/core/src/index.ts", "packages/core"), true);
  assert.equal(matchesScopeEntry("packages/core-extra/src/index.ts", "packages/core"), false);
  assert.equal(
    matchesScopeEntry("apps/mcp-server/test/fp50/a.test.ts", "apps/mcp-server/**"),
    true,
  );
});
