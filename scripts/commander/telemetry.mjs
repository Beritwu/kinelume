#!/usr/bin/env node
/**
 * Workflow Fact Plane — Workflow Telemetry for svgvideo (Video Master).
 *
 * `report` is a pure replay: it scans `specs/comms/*.md` and `specs/tasks/*.md`,
 * reconstructs each node's stage timeline, and counts fix rounds / executor
 * queries. It NEVER writes a tracked file.
 *
 * `record` writes only to `.git/svgvideo-workflow/telemetry.jsonl` —
 * repository-internal state that never appears in `git status` or `git diff`.
 *
 * `aggregate` produces read-only cross-node empirical statistics.
 *
 * Zero npm dependencies.
 *
 * Usage:
 *   node scripts/commander/telemetry.mjs report [--node <NODE>] [--json]
 *   node scripts/commander/telemetry.mjs record --event <executor_start|audit_start> --node <NODE> [--extra <json>]
 *   node scripts/commander/telemetry.mjs aggregate [--json] [--prefix <P>] [--family <F>] [--since-seq <N>] [--until-seq <N>]
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";

import {
  COMMS_DIR,
  DEV_DIR,
  PROJECT_ROOT,
  TIME_PROVENANCE_TOLERANCE_MINUTES,
  buildCommitTimeIndex,
  checkTimeProvenance,
  classifyNodeFamily,
  git,
  isLifecycleNode,
  isTerminalRuling,
  listCommsMessageFiles,
  loadMessages,
  parseLedger,
} from "./lib/ledger.mjs";

const args = process.argv.slice(2);
const subcommand = args[0];

function readArg(name) {
  const index = args.indexOf(name);
  if (index === -1 || index === args.length - 1) return null;
  return args[index + 1];
}

function rel(path) {
  return relative(PROJECT_ROOT, path).replace(/\\/g, "/");
}

const GIT_DIR_RESULT = git(["rev-parse", "--git-dir"], { allowFailure: true });
const RAW_GIT_DIR = GIT_DIR_RESULT.ok ? GIT_DIR_RESULT.stdout.trim() : ".git";
const GIT_DIR = isAbsolute(RAW_GIT_DIR) ? RAW_GIT_DIR : join(PROJECT_ROOT, RAW_GIT_DIR);
const TELEMETRY_FILE = join(GIT_DIR, "svgvideo-workflow", "telemetry.jsonl");

function dedupeMessages() {
  const byKey = new Map();
  for (const message of loadMessages()) {
    const key = message.path;
    if (!byKey.has(key)) byKey.set(key, message);
  }
  return [...byKey.values()];
}

function numeric(value) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}

function buildTimeline() {
  const messages = dedupeMessages();
  const nodes = new Map();
  for (const message of messages) {
    const node = message.fields.node;
    if (!node || node === "—" || node === "-") continue;
    if (!nodes.has(node)) {
      nodes.set(node, {
        node,
        issued: [],
        reports: [],
        verdicts: [],
        rulings: [],
        fixRounds: [],
        executorQueries: [],
      });
    }
    const entry = nodes.get(node);
    const item = {
      seq: message.fields.msg_id ?? null,
      created_at: message.fields.created_at ?? null,
      file: rel(message.path),
      verdict: message.fields.verdict ?? message.fields.ruling ?? null,
    };
    switch (message.fields.type) {
      case "TASK_PACKAGE":
      case "SCOPE_RULING":
        entry.issued.push(item);
        break;
      case "NODE_REPORT":
        entry.reports.push(item);
        break;
      case "AUDIT_VERDICT":
        entry.verdicts.push(item);
        break;
      case "NODE_RULING":
        entry.rulings.push(item);
        break;
      case "FIX_PACKAGE":
        entry.fixRounds.push(item);
        break;
      case "EXECUTOR_QUERY":
        entry.executorQueries.push(item);
        break;
      default:
        break;
    }
  }
  for (const entry of nodes.values()) {
    for (const key of [
      "issued",
      "reports",
      "verdicts",
      "rulings",
      "fixRounds",
      "executorQueries",
    ]) {
      entry[key].sort((a, b) => numeric(a.seq) - numeric(b.seq));
    }
  }
  return [...nodes.values()].sort((a, b) => a.node.localeCompare(b.node));
}

function readLocalRecords() {
  if (!existsSync(TELEMETRY_FILE)) return [];
  const raw = readFileSync(TELEMETRY_FILE, "utf8");
  const records = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      records.push(JSON.parse(trimmed));
    } catch {
      records.push({ ts: null, event: "UNPARSEABLE", node: null, raw: trimmed });
    }
  }
  return records;
}

function formatItem(item) {
  const verdict = item.verdict ? `${item.verdict} ` : "";
  return `seq ${item.seq ?? "----"} @ ${item.created_at ?? "UNKNOWN"} (${verdict}${item.file})`;
}

function report() {
  const nodeFilter = readArg("--node");
  const jsonMode = args.includes("--json");
  const timelines = buildTimeline().filter((entry) => !nodeFilter || entry.node === nodeFilter);
  const localRecords = readLocalRecords().filter(
    (recordEntry) => !nodeFilter || recordEntry.node === nodeFilter,
  );

  const payload = {
    tool: "telemetry-report",
    replaySource:
      "specs/comms/*.md + specs/tasks/*.md frontmatter (read-only replay; no tracked writes)",
    nodeFilter: nodeFilter ?? null,
    nodes: timelines.map((entry) => ({
      node: entry.node,
      issued_at: entry.issued[0] ?? null,
      issued_all: entry.issued,
      report_at: entry.reports[0] ?? null,
      reports: entry.reports,
      verdict_at: entry.verdicts[0] ?? null,
      verdicts: entry.verdicts,
      ruling_at: entry.rulings[0] ?? null,
      rulings: entry.rulings,
      fix_round: entry.fixRounds.length,
      executor_query: entry.executorQueries.length,
      fixRounds: entry.fixRounds,
      executorQueries: entry.executorQueries,
    })),
    localRecords: {
      source: rel(TELEMETRY_FILE),
      label: "local-only, 不跨窗口共享 / not shared across clones",
      records: localRecords,
    },
    limitation:
      "Token/cost values are NOT collected automatically; they appear only when supplied manually via record --extra.",
  };

  if (jsonMode) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log("=".repeat(72));
  console.log("Workflow Telemetry — pure replay of existing protocol messages (read-only)");
  console.log("=".repeat(72));
  for (const entry of payload.nodes) {
    console.log(`\nnode ${entry.node}`);
    console.log(`  issued_at:  ${entry.issued_at ? formatItem(entry.issued_at) : "UNKNOWN"}`);
    console.log(`  report_at:  ${entry.report_at ? formatItem(entry.report_at) : "UNKNOWN"}`);
    console.log(`  verdict_at: ${entry.verdict_at ? formatItem(entry.verdict_at) : "UNKNOWN"}`);
    console.log(`  ruling_at:  ${entry.ruling_at ? formatItem(entry.ruling_at) : "UNKNOWN"}`);
    console.log(`  fix_round: ${entry.fix_round}; executor_query: ${entry.executor_query}`);
  }
  console.log("\n--- local runtime records (local-only, never tracked) ---");
  console.log(`source: ${payload.localRecords.source}`);
  if (payload.localRecords.records.length === 0) {
    console.log("(no local records)");
  }
  for (const rec of payload.localRecords.records) {
    console.log(
      `  ${rec.ts ?? "UNKNOWN"} | ${rec.event} | node ${rec.node ?? "-"}${rec.extra ? ` | extra ${JSON.stringify(rec.extra)}` : ""}`,
    );
  }
  console.log(`\n${payload.limitation}`);
}

function record() {
  const event = readArg("--event");
  const node = readArg("--node");
  const extraRaw = readArg("--extra");
  if (!event || !["executor_start", "audit_start"].includes(event)) {
    console.error("error: --event must be one of executor_start | audit_start");
    process.exit(2);
  }
  if (!node) {
    console.error("error: --node <NODE> is required");
    process.exit(2);
  }
  let extra = null;
  if (extraRaw) {
    try {
      extra = JSON.parse(extraRaw);
    } catch (error) {
      console.error(`error: --extra is not valid JSON: ${String(error)}`);
      process.exit(2);
    }
  }
  const entry = { ts: new Date().toISOString(), event, node };
  if (extra !== null) entry.extra = extra;
  mkdirSync(dirname(TELEMETRY_FILE), { recursive: true });
  appendFileSync(TELEMETRY_FILE, `${JSON.stringify(entry)}\n`, "utf8");
  console.log(`recorded ${event} for node ${node} -> ${rel(TELEMETRY_FILE)}`);
  console.log("local-only, never a tracked file.");
}

function round(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function asSeq(value) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function minSeq(items) {
  let min = null;
  for (const item of items) {
    const seq = asSeq(item.seq);
    if (seq === null) continue;
    if (min === null || seq < min) min = seq;
  }
  return min;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const rank = Math.ceil(p * sorted.length);
  const index = Math.min(Math.max(rank - 1, 0), sorted.length - 1);
  return sorted[index];
}

function distribution(values) {
  const nums = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (nums.length === 0) {
    return {
      count: 0,
      min: null,
      mean: null,
      median: null,
      p75: null,
      p90: null,
      max: null,
      total: 0,
    };
  }
  const total = nums.reduce((a, b) => a + b, 0);
  return {
    count: nums.length,
    min: nums[0],
    mean: round(total / nums.length),
    median: percentile(nums, 0.5),
    p75: percentile(nums, 0.75),
    p90: percentile(nums, 0.9),
    max: nums[nums.length - 1],
    total,
  };
}

function classifyFirstPassClosure(entry) {
  if (entry.issued_seq === null || entry.first_report_seq === null) return "UNCLASSIFIED";
  const firstVerdict = entry.verdicts.find(
    (verdict) => verdict.seq !== null && verdict.seq > entry.first_report_seq,
  );
  if (!firstVerdict) return "NO_AUDIT_VERDICT";
  if (firstVerdict.verdict !== "PASS") {
    return firstVerdict.verdict === null ? "UNCLASSIFIED" : "NOT_CLOSED";
  }
  const fixInWindow = entry.fix_package_seqs.some(
    (seq) => seq > entry.issued_seq && seq < firstVerdict.seq,
  );
  return fixInWindow ? "NOT_CLOSED" : "CLOSED";
}

function buildAggregate() {
  const messages = dedupeMessages();
  const timelines = buildTimeline();
  const timelineByNode = new Map(timelines.map((entry) => [entry.node, entry]));
  const ledgerRows = parseLedger();
  const commitTimeIndex = buildCommitTimeIndex();

  const messagesByNode = new Map();
  for (const message of messages) {
    const node = message.fields.node;
    if (!node || node === "—" || node === "-") continue;
    if (!messagesByNode.has(node)) messagesByNode.set(node, []);
    messagesByNode.get(node).push(message);
  }

  const devDirectories = existsSync(DEV_DIR)
    ? readdirSync(DEV_DIR, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];

  const nodeIds = new Set();
  for (const node of messagesByNode.keys()) {
    if (isLifecycleNode(node).isLifecycle) nodeIds.add(node);
  }
  for (const row of ledgerRows) {
    if (row.node && isLifecycleNode(row.node).isLifecycle) nodeIds.add(row.node);
  }
  for (const dir of devDirectories) nodeIds.add(dir);

  const nodes = [];
  for (const node of [...nodeIds].sort((a, b) => a.localeCompare(b))) {
    const timeline = timelineByNode.get(node);
    const nodeMessages = messagesByNode.get(node) ?? [];
    const nodeRows = ledgerRows.filter((row) => row.node === node);
    const issuedItems = timeline ? timeline.issued : [];
    const reportItems = timeline ? timeline.reports : [];
    const fixItems = timeline ? timeline.fixRounds : [];
    const queryItems = timeline ? timeline.executorQueries : [];
    const rulingRows = nodeRows.filter((row) => row.type === "NODE_RULING");

    const verdicts = nodeMessages
      .filter((message) => message.fields.type === "AUDIT_VERDICT")
      .map((message) => ({
        seq: asSeq(message.fields.msg_id),
        verdict: message.fields.verdict ?? null,
        file: rel(message.path),
      }))
      .sort((a, b) => (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER));

    const issuedSeq = minSeq(issuedItems);
    const firstReportSeq = minSeq(reportItems);
    const fixPackageSeqs = fixItems.map((item) => asSeq(item.seq)).filter((seq) => seq !== null);
    const querySeqs = queryItems.map((item) => asSeq(item.seq)).filter((seq) => seq !== null);

    const entry = {
      node,
      family: classifyNodeFamily(node).family,
      terminal: rulingRows.some((row) => isTerminalRuling(row.subject).terminal),
      dev_directory_exists: devDirectories.includes(node),
      issued_seq: issuedSeq,
      first_report_seq: firstReportSeq,
      report_count: reportItems.length,
      verdicts,
      first_verdict: verdicts.length > 0 ? verdicts[0].verdict : null,
      audit_verdict_count: verdicts.length,
      ruling_count: rulingRows.length,
      fix_package_count: fixItems.length,
      fix_package_seqs: fixPackageSeqs,
      executor_query_count: queryItems.length,
      executor_query_seqs: querySeqs,
      protocol_message_count: nodeMessages.length,
    };
    entry.first_pass_closure = classifyFirstPassClosure(entry);
    entry.pass_after_retry =
      verdicts.length >= 2 &&
      verdicts[0].verdict != null &&
      verdicts[0].verdict !== "PASS" &&
      verdicts.slice(1).some((v) => v.verdict === "PASS");
    nodes.push(entry);
  }

  return { messages, ledgerRows, commitTimeIndex, devDirectories, nodes };
}

function buildTimeProvenance(messages, commitTimeIndex) {
  const suspects = [];
  let ok = 0;
  let noCommitTime = 0;
  let unparseable = 0;
  let missingDeclared = 0;
  for (const message of messages) {
    const declared = message.fields.created_at;
    if (!declared) {
      missingDeclared += 1;
      continue;
    }
    const result = checkTimeProvenance(declared, message.path, {
      commitTimeIndex,
      toleranceMinutes: TIME_PROVENANCE_TOLERANCE_MINUTES,
    });
    if (result.status === "OK") ok += 1;
    else if (result.status === "TIME_PROVENANCE_SUSPECT") {
      suspects.push({
        seq: message.fields.msg_id ?? null,
        node: message.fields.node ?? null,
        file: rel(message.path),
        declaredCreatedAt: result.declaredCreatedAt,
        commitTime: result.commitTime,
        deltaMinutes: result.deltaMinutes,
      });
    } else if (result.status === "NO_COMMIT_TIME") noCommitTime += 1;
    else unparseable += 1;
  }
  return {
    toleranceMinutes: TIME_PROVENANCE_TOLERANCE_MINUTES,
    checked: ok + suspects.length,
    ok,
    suspect_count: suspects.length,
    no_commit_time: noCommitTime,
    unparseable_declared: unparseable,
    missing_declared: missingDeclared,
    suspects,
  };
}

function aggregate() {
  const prefix = readArg("--prefix");
  const family = readArg("--family");
  const sinceSeq = asSeq(readArg("--since-seq"));
  const untilSeq = asSeq(readArg("--until-seq"));

  const built = buildAggregate();
  const entries = built.nodes.filter((entry) => {
    if (prefix && !entry.node.startsWith(prefix)) return false;
    if (family && entry.family !== family) return false;
    if (sinceSeq !== null && (entry.issued_seq === null || entry.issued_seq < sinceSeq))
      return false;
    if (untilSeq !== null && (entry.issued_seq === null || entry.issued_seq > untilSeq))
      return false;
    return true;
  });

  const withAudit = entries.filter((entry) => entry.audit_verdict_count > 0);
  const withMultipleAudits = withAudit.filter((entry) => entry.audit_verdict_count > 1);
  const rate = withAudit.length > 0 ? round(withMultipleAudits.length / withAudit.length, 4) : null;

  return {
    tool: "telemetry-aggregate",
    metadata: {
      generatedFrom:
        "specs/comms/*.md + specs/tasks/*.md frontmatter + specs/comms/LEDGER.md (read-only)",
      definitions: {
        audit_retry_rate:
          "nodes_with_multiple_audits / nodes_with_at_least_one_audit_verdict; NOT the rate of failure-then-retry (a multi-phase clean PASS node is also counted).",
        multiple_audit_rate:
          "neutral alias of audit_retry_rate; does not assert extra audits followed a failure.",
      },
    },
    scope: {
      filters: {
        prefix: prefix ?? null,
        family: family ?? null,
        since_seq: sinceSeq,
        until_seq: untilSeq,
      },
      total_nodes: entries.length,
      deduped_message_file_count: built.messages.length,
      comms_message_file_count: listCommsMessageFiles().length,
      ledger_row_count: built.ledgerRows.length,
      dev_directory_count: built.devDirectories.length,
      comms_dir_exists: existsSync(COMMS_DIR),
    },
    nodes: entries,
    audit: {
      nodes_with_multiple_audits: withMultipleAudits.length,
      audit_retry_rate: rate,
      multiple_audit_rate: rate,
    },
    protocol_steps: {
      protocol_message_count: distribution(entries.map((e) => e.protocol_message_count)),
    },
    time_provenance: buildTimeProvenance(built.messages, built.commitTimeIndex),
  };
}

if (subcommand === "report") {
  report();
} else if (subcommand === "record") {
  record();
} else if (subcommand === "aggregate") {
  const payload = aggregate();
  if (args.includes("--json")) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(JSON.stringify(payload.scope, null, 2));
  }
} else {
  console.log("usage:");
  console.log("  node scripts/commander/telemetry.mjs report [--node <NODE>] [--json]");
  console.log(
    "  node scripts/commander/telemetry.mjs record --event <executor_start|audit_start> --node <NODE> [--extra <json>]",
  );
  console.log("  node scripts/commander/telemetry.mjs aggregate [--json]");
  process.exit(subcommand ? 2 : 0);
}
