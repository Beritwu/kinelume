#!/usr/bin/env node
/**
 * Workflow Fact Plane — Construction State Probe for svgvideo (Video Master).
 *
 * Reconstructs, from the real LEDGER + `specs/PROJECT_INDEX.md` +
 * `docs/construction/VM-FACTORY-001/INDEX.md` + Git + node records, what the
 * repository currently says: HEAD/branch/integration-head/dirty count, the
 * latest LEDGER record, real message-file existence, active VM-FACTORY-001
 * nodes (`ACTIVE` / `BLOCKED` / `READY`), and lifecycle candidates.
 *
 * Zero npm dependencies. Read-only.
 *
 * Usage: node scripts/commander/probe-state.mjs [--json]
 */

import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import {
  DEV_DIR,
  GOVERNANCE_NODE_IDS,
  MILESTONE_NODE_IDS,
  PROJECT_INDEX_PATH,
  PROJECT_ROOT,
  findMessageFilesForSeq,
  git,
  isLifecycleNode,
  isTerminalRuling,
  parseFactoryIndex,
  parseLedger,
} from "./lib/ledger.mjs";

const args = process.argv.slice(2);
const asJson = args.includes("--json");

function safeRead(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function rel(path) {
  return relative(PROJECT_ROOT, path).replace(/\\/g, "/");
}

function truncate(text, max = 160) {
  const value = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function buildState() {
  const ledger = parseLedger();
  const maxSeq = ledger.reduce((max, row) => Math.max(max, Number(row.seq)), 0);
  const latestLedgerRecord = ledger.length > 0 ? ledger[ledger.length - 1] : null;

  const head = git(["rev-parse", "HEAD"], { allowFailure: true });
  const branch = git(["rev-parse", "--abbrev-ref", "HEAD"], { allowFailure: true });
  const integrationHead = git(["rev-parse", "construction/integration"], { allowFailure: true });
  const porcelain = git(["status", "--porcelain"], { allowFailure: true });
  const headSha = head.ok ? head.stdout.trim() : "UNKNOWN";
  const branchName = branch.ok ? branch.stdout.trim() : "UNKNOWN";
  const integrationSha = integrationHead.ok ? integrationHead.stdout.trim() : null;
  const dirtyLines = porcelain.ok
    ? porcelain.stdout.split(/\r?\n/).filter((line) => line.length > 0)
    : [];

  const lifecycleRowsByNode = new Map();
  const governanceRowsByNode = new Map();
  const milestoneRowsByNode = new Map();
  const adminRowsByNode = new Map();
  const unclassifiedRowsByNode = new Map();

  for (const row of ledger) {
    const node = row.node;
    if (GOVERNANCE_NODE_IDS.has(node)) {
      if (!governanceRowsByNode.has(node)) governanceRowsByNode.set(node, []);
      governanceRowsByNode.get(node).push(row);
      continue;
    }
    if (MILESTONE_NODE_IDS.has(node)) {
      if (!milestoneRowsByNode.has(node)) milestoneRowsByNode.set(node, []);
      milestoneRowsByNode.get(node).push(row);
      continue;
    }
    if (/-CR$/.test(node) || /^ACR-/.test(node)) {
      if (!adminRowsByNode.has(node)) adminRowsByNode.set(node, []);
      adminRowsByNode.get(node).push(row);
      continue;
    }
    const classification = isLifecycleNode(node);
    if (classification.isLifecycle) {
      if (!lifecycleRowsByNode.has(node)) lifecycleRowsByNode.set(node, []);
      lifecycleRowsByNode.get(node).push(row);
    } else if (node && node !== "—" && node !== "-") {
      if (!unclassifiedRowsByNode.has(node)) unclassifiedRowsByNode.set(node, []);
      unclassifiedRowsByNode.get(node).push(row);
    }
  }

  let lastTerminalRulingSeq = 0;
  for (const row of ledger) {
    if (row.type !== "NODE_RULING") continue;
    if (isTerminalRuling(row.subject).terminal) {
      lastTerminalRulingSeq = Math.max(lastTerminalRulingSeq, Number(row.seq));
    }
  }

  const postTerminalRows = ledger.filter((row) => Number(row.seq) > lastTerminalRulingSeq);
  const activeCandidates = [];
  for (const [node, rows] of lifecycleRowsByNode) {
    const rowsInWindow = rows.filter((row) => Number(row.seq) > lastTerminalRulingSeq);
    if (rowsInWindow.length === 0) continue;
    const lastRow = rowsInWindow[rowsInWindow.length - 1];
    const messageFiles = [];
    for (const row of rowsInWindow) {
      for (const file of findMessageFilesForSeq(row.seq)) messageFiles.push(rel(file));
    }
    const devDir = join(DEV_DIR, node);
    const indexFile = join(devDir, "INDEX.md");
    const indexText = existsSync(indexFile) ? safeRead(indexFile) : null;
    let indexStatusLine = null;
    let indexNextLines = [];
    if (indexText !== null) {
      const lines = indexText.split(/\r?\n/);
      const statusIndex = lines.findIndex(
        (line) => /^Status:\s*\*\*/.test(line) || /^Status:/.test(line),
      );
      if (statusIndex >= 0) indexStatusLine = lines[statusIndex].trim();
      indexNextLines = lines.filter((line) => /下一步|Next:/.test(line)).map((line) => line.trim());
    }
    activeCandidates.push({
      node,
      latestRecord: {
        seq: lastRow.seq,
        type: lastRow.type,
        status: lastRow.status,
        subject: truncate(lastRow.subject),
      },
      ledgerRows: rowsInWindow.map((row) => ({
        seq: row.seq,
        type: row.type,
        status: row.status,
        subject: truncate(row.subject, 120),
      })),
      messageFiles,
      devDirExists: existsSync(devDir),
      indexStatusLineRaw: indexStatusLine,
      indexNextLinesRaw: indexNextLines,
      heuristic: true,
    });
  }

  const factoryIndex = parseFactoryIndex();
  const factorySummary = {
    present: factoryIndex.present,
    mainCounts: {},
    correctiveCounts: {},
    inFlightNodes: [],
  };
  if (factoryIndex.present) {
    for (const row of factoryIndex.mainNodes) {
      factorySummary.mainCounts[row.status] = (factorySummary.mainCounts[row.status] ?? 0) + 1;
      if (["READY", "ACTIVE", "BLOCKED"].includes(row.status)) {
        factorySummary.inFlightNodes.push({
          table: "main",
          node: row.node,
          status: row.status,
          summary: truncate(row.objective, 120),
        });
      }
    }
    for (const row of factoryIndex.correctiveNodes) {
      factorySummary.correctiveCounts[row.status] =
        (factorySummary.correctiveCounts[row.status] ?? 0) + 1;
      if (["READY", "ACTIVE", "BLOCKED"].includes(row.status)) {
        factorySummary.inFlightNodes.push({
          table: "corrective",
          node: row.node,
          status: row.status,
          summary: truncate(row.targetNode, 120),
        });
      }
    }
  }

  const warnings = [];
  const indexText = safeRead(PROJECT_INDEX_PATH);
  let indexSourceOfTruth = null;
  if (indexText !== null) {
    const rangeMatch =
      indexText.match(/(\d{4})\s*-\s*(\d{4})\s*\(rows\s+\d+\)/) ||
      indexText.match(/rows\s+(\d+)\s*-\s*(\d+)/);
    if (rangeMatch) {
      indexSourceOfTruth = {
        from: Number(rangeMatch[1]),
        to: Number(rangeMatch[2]),
        raw: rangeMatch[0],
      };
      if (maxSeq > Number(rangeMatch[2])) {
        warnings.push(
          `PROJECT_INDEX 叙事可能滞后: '${rangeMatch[0]}' 的上界 ${rangeMatch[2]} < LEDGER 实际最大行号 ${maxSeq}`,
        );
      }
    }
  }

  const nextActionCandidates = [];
  if (activeCandidates.length === 0) {
    nextActionCandidates.push({
      kind: "no_post_terminal_lifecycle_activity_in_ledger",
      evidence: [
        latestLedgerRecord
          ? `LEDGER latest record: seq ${latestLedgerRecord.seq} (${latestLedgerRecord.type}, node ${latestLedgerRecord.node})`
          : "LEDGER latest record: none",
        factorySummary.inFlightNodes.length > 0
          ? `VM-FACTORY-001 INDEX in-flight/blocked nodes (${factorySummary.inFlightNodes.length}): ${factorySummary.inFlightNodes.map((n) => `${n.node}[${n.status}]`).join(", ")}`
          : "VM-FACTORY-001 INDEX: no READY/ACTIVE/BLOCKED nodes",
      ],
      interpretation: "UNKNOWN",
    });
  } else {
    for (const candidate of activeCandidates) {
      nextActionCandidates.push({
        kind: "lifecycle_node_with_post_terminal_activity",
        node: candidate.node,
        evidence: [
          ...candidate.ledgerRows.map(
            (row) => `LEDGER row ${row.seq} (${row.type}, status ${row.status}): ${row.subject}`,
          ),
          ...candidate.messageFiles.map((file) => `message file: ${file}`),
        ],
        interpretation: "UNKNOWN",
      });
    }
  }

  return {
    tool: "probe-state",
    head: headSha,
    branch: branchName,
    integrationHead: integrationSha,
    dirtyPathLineCount: dirtyLines.length,
    ledger: {
      maxSeq,
      rowCount: ledger.length,
      latestRecord: latestLedgerRecord
        ? {
            seq: latestLedgerRecord.seq,
            type: latestLedgerRecord.type,
            from: latestLedgerRecord.from,
            to: latestLedgerRecord.to,
            node: latestLedgerRecord.node,
            status: latestLedgerRecord.status,
            subject: truncate(latestLedgerRecord.subject),
          }
        : null,
      lastTerminalRulingSeq,
      lastTerminalRulingHeuristic: true,
    },
    projectIndex: { sourceOfTruth: indexSourceOfTruth, warnings },
    vmFactory001: factorySummary,
    categories: {
      lifecycleNodesInLedger: [...lifecycleRowsByNode.keys()],
      governanceNodesInLedger: [...governanceRowsByNode.keys()],
      administrativeThreads: [...adminRowsByNode.entries()].map(([node, rows]) => ({
        thread: node,
        ledgerRowCount: rows.length,
        latestSeq: rows[rows.length - 1].seq,
        latestType: rows[rows.length - 1].type,
      })),
      unclassifiedNodeValues: [...unclassifiedRowsByNode.keys()],
    },
    activeLifecycleCandidates: activeCandidates,
    postTerminalRows: postTerminalRows.map((row) => ({
      seq: row.seq,
      type: row.type,
      node: row.node,
      subject: truncate(row.subject, 120),
    })),
    nextActionCandidates,
    disclaimer:
      "Mechanical facts only. All terminal/active classifications are labelled heuristics; this tool does not decide severity or the next action.",
  };
}

function printHuman(state) {
  const line = "=".repeat(72);
  console.log(line);
  console.log("Construction State Probe — svgvideo (Video Master) mechanical facts");
  console.log(line);
  console.log(`HEAD:                   ${state.head}`);
  console.log(`branch:                 ${state.branch}`);
  console.log(`construction/integration: ${state.integrationHead ?? "(not found)"}`);
  console.log(`dirty paths:            ${state.dirtyPathLineCount}`);
  if (state.ledger.latestRecord) {
    const latest = state.ledger.latestRecord;
    console.log(
      `LEDGER latest record:   seq ${latest.seq} | ${latest.type} | ${latest.from} -> ${latest.to} | node ${latest.node} | ${latest.subject}`,
    );
  }
  for (const warning of state.projectIndex.warnings) console.log(`WARNING: ${warning}`);

  if (state.vmFactory001.present) {
    console.log("\n--- VM-FACTORY-001 INDEX summary ---");
    console.log(`main table counts:       ${JSON.stringify(state.vmFactory001.mainCounts)}`);
    console.log(`corrective table counts: ${JSON.stringify(state.vmFactory001.correctiveCounts)}`);
    for (const item of state.vmFactory001.inFlightNodes) {
      console.log(`  [${item.status}] (${item.table}) ${item.node}: ${item.summary}`);
    }
  }

  console.log("\n--- Active LEDGER lifecycle candidates ---");
  if (state.activeLifecycleCandidates.length === 0) {
    console.log("(none in specs/comms/LEDGER.md)");
  }
  for (const candidate of state.activeLifecycleCandidates) {
    console.log(`node ${candidate.node}:`);
    for (const row of candidate.ledgerRows) {
      console.log(`  row ${row.seq} | ${row.type} | status ${row.status} | ${row.subject}`);
    }
  }

  console.log("\n--- next_action_candidates (evidence-backed; NOT an authoritative decision) ---");
  for (const candidate of state.nextActionCandidates) {
    console.log(
      `candidate kind: ${candidate.kind}${candidate.node ? ` | node ${candidate.node}` : ""}`,
    );
    for (const evidence of candidate.evidence) console.log(`  evidence: ${evidence}`);
    console.log(`  interpretation: ${candidate.interpretation}`);
  }
  console.log(`\n${state.disclaimer}`);
}

const state = buildState();
if (asJson) {
  console.log(JSON.stringify(state, null, 2));
} else {
  printHuman(state);
}
