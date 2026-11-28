/**
 * Workflow Fact Plane — shared, zero-dependency LEDGER / message frontmatter
 * parsing helpers adapted for svgvideo (Video Master).
 *
 * Zero npm dependencies: Node built-ins only.
 *
 * Every heuristic here is explicitly labelled `heuristic: true`: this module
 * reports mechanical facts, it never decides authority, severity or the next
 * action.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LIB_DIR = dirname(fileURLToPath(import.meta.url));

/** Repository root, resolved from this file's real location. */
export const PROJECT_ROOT = resolve(LIB_DIR, "..", "..", "..");

export const COMMS_DIR = join(PROJECT_ROOT, "specs", "comms");
export const TASKS_DIR = join(PROJECT_ROOT, "specs", "tasks");
export const DEV_DIR = join(PROJECT_ROOT, "specs", "dev");
export const LEDGER_PATH = join(COMMS_DIR, "LEDGER.md");
export const PROJECT_INDEX_PATH = join(PROJECT_ROOT, "specs", "PROJECT_INDEX.md");
export const FACTORY_DIR = join(PROJECT_ROOT, "docs", "construction", "VM-FACTORY-001");
export const FACTORY_INDEX_PATH = join(FACTORY_DIR, "INDEX.md");
export const FACTORY_STATUS_PATH = join(FACTORY_DIR, "STATUS.md");

/** The eight mandatory frontmatter fields of every protocol message. */
export const REQUIRED_FRONTMATTER_FIELDS = [
  "msg_id",
  "type",
  "from",
  "to",
  "node",
  "in_reply_to",
  "created_at",
  "requires_response",
];

/** Governance / meta pseudo-nodes kept out of the product lifecycle-node category. */
export const GOVERNANCE_NODE_IDS = new Set(["PROTOCOL", "BASELINE", "AUDIT-GOVERNANCE"]);

/** Milestone pseudo-nodes kept out of the lifecycle-node category. */
export const MILESTONE_NODE_IDS = new Set(["VM-FACTORY-001", "VM-V2-RELEASE"]);

/**
 * Run `git` and return `{ ok, stdout, stderr, status }`. Never throws unless
 * `allowFailure` is false (the default for callers that require success).
 */
export function git(args, { cwd = PROJECT_ROOT, allowFailure = false } = {}) {
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    return { ok: true, stdout, stderr: "", status: 0 };
  } catch (error) {
    const result = {
      ok: false,
      stdout: typeof error.stdout === "string" ? error.stdout : String(error.stdout ?? ""),
      stderr: typeof error.stderr === "string" ? error.stderr : String(error.stderr ?? ""),
      status: typeof error.status === "number" ? error.status : 1,
    };
    if (!allowFailure) {
      throw new Error(
        `git ${args.join(" ")} failed (status ${result.status}): ${result.stderr.trim()}`,
      );
    }
    return result;
  }
}

/** True when `path` really exists as a directory. */
export function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Parse the append-only pipe-table LEDGER into real records:
 * `{ seq, type, from, to, node, replyTo, status, subject }[]`.
 *
 * Only well-formed data rows (four-digit `Seq`) are returned; the header and
 * separator lines are skipped.
 */
export function parseLedgerText(text) {
  const rows = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("|")) continue;
    const inner = line.replace(/^\|/, "").replace(/\|$/, "");
    const parts = inner.split("|").map((part) => part.trim());
    if (parts.length < 8) continue;
    const [seq, type, from, to, node, replyTo, status] = parts;
    if (!/^\d{4}$/.test(seq)) continue;
    rows.push({
      seq,
      type,
      from,
      to,
      node,
      replyTo,
      status,
      subject: parts.slice(7).join(" | ").trim(),
    });
  }
  return rows;
}

/** Read and parse the real `specs/comms/LEDGER.md`. */
export function parseLedger(path = LEDGER_PATH) {
  return parseLedgerText(readFileSync(path, "utf8"));
}

/**
 * Parse a message file's YAML frontmatter. Reports the fields that are
 * missing from `REQUIRED_FRONTMATTER_FIELDS`.
 */
export function parseMessageFrontmatter(path) {
  const raw = readFileSync(path, "utf8");
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const fields = {};
  if (match) {
    for (const line of match[1].split(/\r?\n/)) {
      const entry = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/);
      if (!entry) continue;
      let value = entry[2].trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      fields[entry[1]] = value;
    }
  }
  const missing = REQUIRED_FRONTMATTER_FIELDS.filter((field) => !(field in fields));
  return { path, raw, fields, missing };
}

/**
 * Lifecycle-node heuristic for svgvideo (`FPxx`, `Nxx`, `DEV-*`, `VM-*`, `ST-*`,
 * or an existing `specs/dev/<N>/` directory). Governance threads (`PROTOCOL`,
 * `*-CR`) and milestones are excluded.
 */
export function isLifecycleNode(nodeId, { devDir = DEV_DIR } = {}) {
  const id = String(nodeId ?? "").trim();
  if (!id || id === "—" || id === "-" || id === "ALL") {
    return { isLifecycle: false, heuristic: true, reason: "empty / dash / ALL" };
  }
  if (GOVERNANCE_NODE_IDS.has(id)) {
    return { isLifecycle: false, heuristic: true, reason: "governance pseudo-node" };
  }
  if (MILESTONE_NODE_IDS.has(id)) {
    return { isLifecycle: false, heuristic: true, reason: "milestone pseudo-node" };
  }
  if (/-CR$/.test(id) || /^ACR-/.test(id)) {
    return { isLifecycle: false, heuristic: true, reason: "administrative ACR / -CR thread" };
  }
  if (isDirectory(join(devDir, id))) {
    return { isLifecycle: true, heuristic: true, reason: `specs/dev/${id}/ exists` };
  }
  if (/^(FP\d{2}|N\d{2}|DEV-|VM-|ST-|V2-)/.test(id)) {
    return { isLifecycle: true, heuristic: true, reason: "svgvideo node prefix" };
  }
  return { isLifecycle: false, heuristic: true, reason: "no heuristic rule matched" };
}

/**
 * Terminal-ruling heuristic: checks Subject text for `DONE` / `FROZEN`.
 * Always marked `heuristic: true`.
 */
export function isTerminalRuling(subjectText) {
  const terminal = /\bDONE\b(?:\s*[/，,]\s*FROZEN)?/i.test(String(subjectText ?? ""));
  return { terminal, heuristic: true };
}

/** Sorted real `NNNN-*.md` message files in `specs/comms/`. */
export function listCommsMessageFiles(dir = COMMS_DIR) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^\d{4}-.*\.md$/.test(name))
    .sort();
}

/** Message files (comms + tasks) that begin with the given four-digit seq or declare `msg_id: seq`. */
export function findMessageFilesForSeq(seq, { commsDir = COMMS_DIR, tasksDir = TASKS_DIR } = {}) {
  const padded = String(seq).padStart(4, "0");
  const prefix = `${padded}-`;
  const found = [];
  for (const dir of [commsDir, tasksDir]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".md")) continue;
      const fullPath = join(dir, name);
      if (name.startsWith(prefix)) {
        found.push(fullPath);
        continue;
      }
      try {
        const parsed = parseMessageFrontmatter(fullPath);
        if (parsed.fields.msg_id === padded) found.push(fullPath);
      } catch {
        // ignore unreadable candidate
      }
    }
  }
  return found;
}

/**
 * Read every message file (comms + tasks) with real YAML frontmatter.
 * Non-message files such as `LEDGER.md` are excluded.
 */
export function loadMessages({ commsDir = COMMS_DIR, tasksDir = TASKS_DIR } = {}) {
  const messages = [];
  for (const dir of [commsDir, tasksDir]) {
    if (!existsSync(dir)) continue;
    const names = readdirSync(dir)
      .filter((name) => name.endsWith(".md") && name !== "LEDGER.md")
      .sort();
    for (const name of names) {
      const path = join(dir, name);
      const file = parseMessageFrontmatter(path);
      messages.push({ path, file: name, dir, ...file });
    }
  }
  return messages;
}

/** Normalize a repo-relative path to forward slashes without a leading `./`. */
export function normalizePath(relPath) {
  return String(relPath ?? "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "")
    .trim();
}

/** Directory-prefix and glob (`**`, `*`) scope matching. */
export function matchesScopeEntry(relPath, entry) {
  const path = normalizePath(relPath);
  const scope = normalizePath(entry);
  if (!path || !scope) return false;
  if (scope.includes("*")) {
    return globToRegExp(scope).test(path);
  }
  return path === scope || path.startsWith(`${scope}/`);
}

/** Explicit enumerable node-family rule table for svgvideo (Video Master). */
export const NODE_FAMILY_RULES = [
  { family: "FP-FIX", pattern: "^FP\\d{2}-FIX-", test: (id) => /^FP\d{2}-FIX-/.test(id) },
  { family: "FP", pattern: "^FP\\d{2}", test: (id) => /^FP\d{2}/.test(id) },
  {
    family: "N-FIX",
    pattern: "^N\\d{2}(?:-\\d{2})?-FIX-",
    test: (id) => /^N\d{2}(?:-\d{2})?-FIX-/.test(id),
  },
  { family: "N", pattern: "^N\\d{2}", test: (id) => /^N\d{2}/.test(id) },
  { family: "ST", pattern: "^ST-", test: (id) => /^ST-/.test(id) },
  { family: "VM-V2", pattern: "^(VM-V2|V2)-", test: (id) => /^(VM-V2|V2)-/.test(id) },
  { family: "DEV", pattern: "^DEV-", test: (id) => /^DEV-/.test(id) },
];

export function classifyNodeFamily(nodeId) {
  const id = String(nodeId ?? "").trim();
  if (!id) return { nodeId: id, family: "other", rule: null, heuristic: true };
  for (const rule of NODE_FAMILY_RULES) {
    if (rule.test(id)) {
      return { nodeId: id, family: rule.family, rule: rule.pattern, heuristic: true };
    }
  }
  return { nodeId: id, family: "other", rule: null, heuristic: true };
}

export const TIME_PROVENANCE_TOLERANCE_MINUTES = 10;

export function buildCommitTimeIndex({ cwd = PROJECT_ROOT } = {}) {
  const result = git(["log", "--format=%x01%cI", "--name-only", "--", "specs/"], {
    cwd,
    allowFailure: true,
  });
  const index = new Map();
  if (!result.ok) return index;
  let commitTime = null;
  for (const rawLine of result.stdout.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (line.charCodeAt(0) === 1) {
      commitTime = line.slice(1).trim();
      continue;
    }
    const path = line.trim();
    if (!path || !commitTime) continue;
    const key = normalizePath(path);
    if (!index.has(key)) index.set(key, commitTime);
  }
  return index;
}

export function checkTimeProvenance(declaredCreatedAt, path, options = {}) {
  const {
    toleranceMinutes = TIME_PROVENANCE_TOLERANCE_MINUTES,
    commitTime = undefined,
    commitTimeIndex = null,
    cwd = PROJECT_ROOT,
  } = options;
  const requested = String(path ?? "");
  const relPath = normalizePath(
    isAbsolute(requested) ? relative(PROJECT_ROOT, requested) : requested,
  );
  const declaredText =
    declaredCreatedAt === undefined || declaredCreatedAt === null
      ? null
      : String(declaredCreatedAt).trim();
  const declaredMs = declaredText === null ? Number.NaN : Date.parse(declaredText);
  const dateOnly = declaredText !== null && /^\d{4}-\d{2}-\d{2}$/.test(declaredText);

  let resolvedCommitTime = commitTime ?? null;
  if (!resolvedCommitTime && commitTimeIndex && commitTimeIndex.has(relPath)) {
    resolvedCommitTime = commitTimeIndex.get(relPath);
  }
  if (!resolvedCommitTime) {
    const result = git(["log", "--format=%cI", "-1", "--", relPath], { cwd, allowFailure: true });
    resolvedCommitTime = result.ok && result.stdout.trim() ? result.stdout.trim() : null;
  }

  const base = {
    path: relPath,
    declaredCreatedAt: declaredText,
    commitTime: resolvedCommitTime,
    toleranceMinutes,
    dateOnlyDeclared: dateOnly,
    heuristic: true,
  };

  if (declaredText === null || Number.isNaN(declaredMs)) {
    return { ...base, status: "UNPARSEABLE_DECLARED", deltaMinutes: null, absDeltaMinutes: null };
  }
  const commitMs = resolvedCommitTime === null ? Number.NaN : Date.parse(resolvedCommitTime);
  if (Number.isNaN(commitMs)) {
    return { ...base, status: "NO_COMMIT_TIME", deltaMinutes: null, absDeltaMinutes: null };
  }
  const deltaMinutes = Math.round(((declaredMs - commitMs) / 60000) * 10) / 10;
  const absDeltaMinutes = Math.abs(deltaMinutes);
  const status = absDeltaMinutes > toleranceMinutes ? "TIME_PROVENANCE_SUSPECT" : "OK";
  return { ...base, status, deltaMinutes, absDeltaMinutes };
}

/** Parse VM-FACTORY-001/INDEX.md main & corrective tables for quick inspection. */
export function parseFactoryIndex(path = FACTORY_INDEX_PATH) {
  if (!existsSync(path)) return { present: false, mainNodes: [], correctiveNodes: [] };
  const text = readFileSync(path, "utf8");
  const mainNodes = [];
  const correctiveNodes = [];
  let section = "none";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^##\s+Node table\b/i.test(line)) {
      section = "main";
      continue;
    }
    if (/^##\s+Corrective nodes\b/i.test(line)) {
      section = "corrective";
      continue;
    }
    if (/^##\s+/.test(line)) {
      section = "other";
      continue;
    }
    if (!line.startsWith("|")) continue;
    const cols = line
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split("|")
      .map((c) => c.trim());
    if (cols.length < 3 || cols[0] === "Node" || /^-+$/.test(cols[0])) continue;
    if (section === "main" && cols.length >= 6) {
      mainNodes.push({
        node: cols[0],
        status: cols[1],
        objective: cols[2],
        hardPreconditions: cols[3],
        softPreconditions: cols[4],
        gate: cols[5],
      });
    } else if (section === "corrective" && cols.length >= 4) {
      correctiveNodes.push({
        node: cols[0],
        status: cols[1],
        targetNode: cols[2],
        documents: cols[3],
      });
    }
  }
  return { present: true, mainNodes, correctiveNodes };
}

/** Convert a `/`-separated glob (`**`, `*`) into an anchored RegExp. */
export function globToRegExp(pattern) {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        source += ".*";
        i += 1;
      } else {
        source += "[^/]*";
      }
    } else if ("\\^$.|?+()[]{}".includes(char)) {
      source += `\\${char}`;
    } else {
      source += char;
    }
  }
  return new RegExp(`^${source}$`);
}
