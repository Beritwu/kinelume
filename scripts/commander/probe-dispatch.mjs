#!/usr/bin/env node
/**
 * Workflow Fact Plane — Dispatch Completion Probe for svgvideo (Video Master).
 *
 * Verifies whether a node execution produced a commit plus a matching
 * `NODE_REPORT`, using a delivery-anchor cross-check and dirty-path delta
 * comparison. Reports `NOT_APPLICABLE` when HEAD has no new `NODE_REPORT` row
 * for `<NODE>` since `--baseline`.
 *
 * Zero npm dependencies. Read-only.
 *
 * Usage:
 *   node scripts/commander/probe-dispatch.mjs --node <NODE> --baseline <SHA> \
 *     [--baseline-dirty-file <path>] [--json]
 */

import { existsSync, readFileSync } from "node:fs";

import {
  LEDGER_PATH,
  findMessageFilesForSeq,
  git,
  parseLedgerText,
  parseMessageFrontmatter,
} from "./lib/ledger.mjs";

const args = process.argv.slice(2);
const jsonMode = args.includes("--json");

function readArg(name, { required = false } = {}) {
  const index = args.indexOf(name);
  if (index === -1 || index === args.length - 1) {
    if (required) {
      console.error(`error: missing required ${name} <value>`);
      process.exit(2);
    }
    return null;
  }
  return args[index + 1];
}

const node = readArg("--node", { required: true });
const baseline = readArg("--baseline", { required: true });
const baselineDirtyFile = readArg("--baseline-dirty-file");

function ledgerAtRef(ref) {
  const result = git(["show", `${ref}:specs/comms/LEDGER.md`], { allowFailure: true });
  if (!result.ok) return null;
  return parseLedgerText(result.stdout);
}

function lineSet(text) {
  return new Set(
    String(text ?? "")
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0),
  );
}

const checks = [];
function addCheck(name, pass, detail) {
  checks.push({ name, status: pass ? "PASS" : "FAIL", detail });
}

const headResult = git(["rev-parse", "HEAD"], { allowFailure: true });
if (!headResult.ok) {
  console.error("error: git rev-parse HEAD failed");
  process.exit(2);
}
const headSha = headResult.stdout.trim();

const baselineRows = ledgerAtRef(baseline);
if (baselineRows === null) {
  console.error(
    `error: could not read specs/comms/LEDGER.md at baseline ${baseline} (is the SHA known?)`,
  );
  process.exit(2);
}
const baselineSeqs = new Set(baselineRows.map((row) => row.seq));

const currentLedgerText = readFileSync(LEDGER_PATH, "utf8");
const currentRows = parseLedgerText(currentLedgerText);

const newNodeReports = currentRows.filter(
  (row) => row.type === "NODE_REPORT" && row.node === node && !baselineSeqs.has(row.seq),
);

const result = {
  tool: "probe-dispatch",
  node,
  baseline,
  head: headSha,
  changed: headSha !== baseline,
  newNodeReportRows: newNodeReports.map((row) => ({
    seq: row.seq,
    status: row.status,
    subject: row.subject,
  })),
  status: null,
  checks,
};

if (newNodeReports.length === 0) {
  result.status = "NOT_APPLICABLE";
  result.reason =
    `HEAD is not a Worker protocol-exit commit for node ${node}: no NODE_REPORT LEDGER row for ${node} ` +
    `exists in ${baseline}..HEAD. This probe does not apply to the current change; no PASS/FAIL judgement is made.`;
} else {
  addCheck("commit_produced", headSha !== baseline, `baseline ${baseline} -> HEAD ${headSha}`);

  const dirtyBaseline =
    baselineDirtyFile && existsSync(baselineDirtyFile)
      ? lineSet(readFileSync(baselineDirtyFile, "utf8"))
      : null;
  if (dirtyBaseline === null) {
    addCheck(
      "dirty_delta_available",
      false,
      `baseline dirty file ${baselineDirtyFile ?? "(not provided)"} not readable; dirty delta cannot be established`,
    );
  } else {
    const currentDirty = git(["status", "--porcelain"], { allowFailure: true });
    if (!currentDirty.ok) {
      addCheck("dirty_delta_available", false, "git status --porcelain failed");
    } else {
      const current = lineSet(currentDirty.stdout);
      const newDirty = [...current].filter((line) => !dirtyBaseline.has(line));
      addCheck(
        "no_new_dirty_paths",
        newDirty.length === 0,
        newDirty.length === 0
          ? "no dirty path appeared that was absent from the dispatch baseline dirty set"
          : `new dirty paths: ${newDirty.join(" | ")}`,
      );
    }
  }

  for (const row of newNodeReports) {
    const candidates = findMessageFilesForSeq(row.seq);
    const messageFile = candidates.find((path) => {
      try {
        const parsed = parseMessageFrontmatter(path);
        return parsed.fields.type === "NODE_REPORT" && parsed.fields.node === node;
      } catch {
        return false;
      }
    });

    if (!messageFile) {
      addCheck(
        `report_message_file_seq_${row.seq}`,
        false,
        `no NODE_REPORT message file found for seq ${row.seq}`,
      );
      continue;
    }

    let parsed;
    try {
      parsed = parseMessageFrontmatter(messageFile);
    } catch (error) {
      addCheck(
        `report_message_file_seq_${row.seq}`,
        false,
        `could not parse ${messageFile}: ${String(error)}`,
      );
      continue;
    }

    addCheck(
      `frontmatter_msg_id_matches_ledger_seq_${row.seq}`,
      parsed.fields.msg_id === row.seq,
      `frontmatter msg_id=${parsed.fields.msg_id ?? "(missing)"} vs LEDGER seq ${row.seq}`,
    );

    const anchorMatch = parsed.raw.match(
      /(?:交付锚点|[Dd]elivery(?:\s+commit|\s+anchor)?)[^`]*`([0-9a-f]{7,40})`/,
    );
    if (!anchorMatch) {
      addCheck(
        `delivery_anchor_declared_seq_${row.seq}`,
        false,
        "no delivery anchor (`交付锚点` / `delivery anchor` / `Delivery commit`) SHA found in the NODE_REPORT body",
      );
      continue;
    }
    const anchor = anchorMatch[1];
    const ancestor = git(["merge-base", "--is-ancestor", anchor, "HEAD"], { allowFailure: true });
    addCheck(
      `delivery_anchor_reachable_seq_${row.seq}`,
      ancestor.ok,
      `git merge-base --is-ancestor ${anchor} HEAD -> exit ${ancestor.status}`,
    );
    const afterBaseline = git(["merge-base", "--is-ancestor", baseline, anchor], {
      allowFailure: true,
    });
    addCheck(
      `delivery_anchor_after_baseline_seq_${row.seq}`,
      afterBaseline.ok,
      `git merge-base --is-ancestor ${baseline} ${anchor} -> exit ${afterBaseline.status}`,
    );
  }

  result.status = checks.every((check) => check.status === "PASS") ? "PASS" : "FAIL";
}

if (jsonMode) {
  console.log(JSON.stringify(result, null, 2));
} else {
  const line = "=".repeat(72);
  console.log(line);
  console.log(`Dispatch Completion Probe — node ${node}`);
  console.log(line);
  console.log(`baseline: ${baseline}`);
  console.log(`HEAD:     ${headSha}`);
  console.log(
    `LEDGER NODE_REPORT rows for ${node} new in ${baseline}..HEAD: ${newNodeReports.length}`,
  );
  for (const row of newNodeReports) console.log(`  - seq ${row.seq}: ${row.subject}`);
  console.log("");
  if (result.status === "NOT_APPLICABLE") {
    console.log("RESULT: NOT_APPLICABLE");
    console.log(result.reason);
  } else {
    for (const check of checks) console.log(`  [${check.status}] ${check.name}: ${check.detail}`);
    console.log("");
    console.log(`RESULT: ${result.status}`);
  }
}

process.exit(result.status === "FAIL" ? 1 : 0);
