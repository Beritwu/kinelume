// FP53-cas-reachability-gc (ACR-SCENE-STUDIO-001 §2.3): Conservative CAS
// reachability query, read-only dry-run report, and host-only garbage collector
// for unreachable canonical MotionScene v1 objects older than the grace period.
//
// Host-only rule: `collectUnreachableCas` and `runCasDryRun` MUST NEVER be
// imported by `AgentFacade`, MCP tool handlers, or Workbench operations.
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  type Dirent,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { ProjectStoreConnection } from "../connection.js";
import { LATEST_SCHEMA_VERSION } from "../migrations/index.js";
import { CAS_HASH_PATTERN } from "./hash.js";
import {
  CAS_HOLDER_CLASSIFICATION,
  type CasColumnClassification,
} from "./holder-classification.js";
import { computeCanonicalCasPath } from "./paths.js";
import { isCanonicalMotionSceneBytes } from "./scene-recognizer.js";

/** Owner-approved 7-day minimum grace period (604,800,000 ms). */
export const DEFAULT_CAS_GC_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export type CasGcErrorCode =
  | "cas-gc-unclassified-holder"
  | "cas-gc-lock-unavailable"
  | "cas-gc-path-unsafe"
  | "cas-gc-grace-too-short";

export class CasGcError extends Error {
  public readonly code: CasGcErrorCode;

  public constructor(code: CasGcErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "CasGcError";
    this.code = code;
  }
}

export type CasObjectDispositionKind =
  | "reachable"
  | "unreachable-younger-than-grace"
  | "unreachable-unrecognised"
  | "unreachable-recognised-collectable";

export interface CasObjectDisposition {
  readonly contentHash: string;
  readonly sizeBytes: number;
  readonly createdAt: string;
  readonly disposition: CasObjectDispositionKind;
  /** First holder found when `disposition === "reachable"`, e.g. `shot_scene_bindings.scene_ref`. */
  readonly firstHolder?: string;
}

export interface UnclassifiedColumn {
  readonly table: string;
  readonly column: string;
  readonly declaredType: string;
}

export interface CasReachabilityReport {
  readonly evaluatedAt: string;
  readonly graceMs: number;
  readonly reachableCount: number;
  readonly collectableCount: number;
  readonly unrecognisedUnreachableCount: number;
  readonly youngerThanGraceCount: number;
  readonly reclaimableBytes: number;
  readonly unclassifiedColumns: readonly UnclassifiedColumn[];
  readonly objects: readonly CasObjectDisposition[];
  /** Present on host `runCasDryRun` / `collectUnreachableCas` when scanning `casRoot`. */
  readonly unindexedCanonicalFiles: readonly string[];
  /** Leftover `.tmp-*` files under `casRoot`. */
  readonly tempFiles: readonly string[];
}

export interface CasCollectReport extends CasReachabilityReport {
  readonly deletedRefs: readonly string[];
  readonly deletedBytes: number;
  readonly deletedTempFiles: readonly string[];
  readonly skippedUnsafeRefs: readonly string[];
}

export interface ComputeCasReachabilityOptions {
  readonly readObject: (contentHash: string) => Uint8Array;
  readonly now?: Date | number | string;
  readonly graceMs?: number;
}

const PREFIXED_TOKEN_RE = /sha256:[0-9a-f]{64}/g;
const BARE_64HEX_RE = /(?<![0-9a-fA-F])[0-9a-f]{64}(?![0-9a-fA-F])/g;
const KNOWN_PROJECT_SCHEMA_VERSIONS = new Set(["0.1", "1.0"]);
const CAS_GC_LOCK_FILENAME = ".cas-gc.lock";

function assertKnownStoreSchemaVersions(connection: ProjectStoreConnection): void {
  const hasSchemaMeta = connection.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
    .get();
  if (hasSchemaMeta === undefined) {
    throw new CasGcError("cas-gc-unclassified-holder", "schema_meta table is missing");
  }
  const metaRow = connection.db
    .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_meta")
    .get() as { readonly version: number } | undefined;
  const liveVersion = metaRow?.version ?? 0;
  if (liveVersion !== LATEST_SCHEMA_VERSION) {
    throw new CasGcError(
      "cas-gc-unclassified-holder",
      `schema_meta version (${liveVersion}) does not match expected LATEST_SCHEMA_VERSION (${LATEST_SCHEMA_VERSION})`,
    );
  }

  const hasProjects = connection.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'projects'")
    .get();
  if (hasProjects !== undefined) {
    const projectRows = connection.db
      .prepare("SELECT id, schema_version FROM projects")
      .all() as unknown as { readonly id: string; readonly schema_version: unknown }[];
    for (const row of projectRows) {
      if (
        typeof row.schema_version !== "string" ||
        !KNOWN_PROJECT_SCHEMA_VERSIONS.has(row.schema_version)
      ) {
        throw new CasGcError(
          "cas-gc-unclassified-holder",
          `project ${row.id} has unknown schema_version ${JSON.stringify(row.schema_version)}`,
        );
      }
    }
  }

  const hasRevisions = connection.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'project_revisions'")
    .get();
  if (hasRevisions !== undefined) {
    const revRows = connection.db
      .prepare("SELECT revision_id, snapshot_json FROM project_revisions")
      .all() as unknown as { readonly revision_id: string; readonly snapshot_json: unknown }[];
    for (const rev of revRows) {
      if (typeof rev.snapshot_json !== "string") {
        throw new CasGcError(
          "cas-gc-unclassified-holder",
          `revision ${rev.revision_id} snapshot_json is not a string`,
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rev.snapshot_json);
      } catch {
        throw new CasGcError(
          "cas-gc-unclassified-holder",
          `revision ${rev.revision_id} snapshot_json is malformed JSON`,
        );
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new CasGcError(
          "cas-gc-unclassified-holder",
          `revision ${rev.revision_id} snapshot_json root must be an object`,
        );
      }
      const root = parsed as Record<string, unknown>;
      const nestedProject =
        typeof root["project"] === "object" &&
        root["project"] !== null &&
        !Array.isArray(root["project"])
          ? (root["project"] as Record<string, unknown>)
          : undefined;
      const topVer = root["schemaVersion"];
      const nestedVer = nestedProject?.["schemaVersion"];
      const ver = topVer !== undefined ? topVer : nestedVer;
      if (typeof ver !== "string" || !KNOWN_PROJECT_SCHEMA_VERSIONS.has(ver)) {
        throw new CasGcError(
          "cas-gc-unclassified-holder",
          `revision ${rev.revision_id} snapshot_json has unknown schemaVersion ${JSON.stringify(ver)}`,
        );
      }
    }
  }
}

function acquireCasGcLockfile(casRoot: string): () => void {
  const root = resolve(casRoot);
  mkdirSync(root, { recursive: true });
  let rootSt: ReturnType<typeof lstatSync>;
  try {
    rootSt = lstatSync(root);
  } catch {
    throw new CasGcError("cas-gc-path-unsafe", `casRoot missing: ${root}`);
  }
  if (rootSt.isSymbolicLink() || !rootSt.isDirectory()) {
    throw new CasGcError("cas-gc-path-unsafe", `casRoot is symlink or non-directory: ${root}`);
  }
  const lockPath = join(root, CAS_GC_LOCK_FILENAME);
  let fd: number;
  try {
    fd = openSync(lockPath, "wx");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      throw new CasGcError(
        "cas-gc-lock-unavailable",
        `CAS GC lockfile already held at ${lockPath}`,
      );
    }
    throw new CasGcError(
      "cas-gc-lock-unavailable",
      `failed to create CAS GC lockfile at ${lockPath}: ${(err as Error).message}`,
    );
  }
  try {
    writeFileSync(fd, `${process.pid}:${new Date().toISOString()}\n`, "utf8");
  } catch {
    // non-fatal diagnostic payload
  }
  let released = false;
  return (): void => {
    if (released) return;
    released = true;
    try {
      closeSync(fd);
    } catch {
      // ignore
    }
    try {
      rmSync(lockPath, { force: true });
    } catch {
      // ignore
    }
  };
}

function parseEpochMs(value: Date | number | string | undefined): number {
  if (value === undefined) return Date.now();
  if (typeof value === "number") return value;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Date.now();
}

function quoteIdent(ident: string): string {
  return `"${ident.replaceAll('"', '""')}"`;
}

function extractTokensFromText(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(PREFIXED_TOKEN_RE)) {
    out.push(m[0]);
  }
  for (const m of text.matchAll(BARE_64HEX_RE)) {
    out.push(`sha256:${m[0]}`);
  }
  return out;
}

function enumerateLiveColumns(connection: ProjectStoreConnection): UnclassifiedColumn[] {
  const tables = connection.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name ASC")
    .all() as unknown as { readonly name: string }[];
  const cols: UnclassifiedColumn[] = [];
  for (const t of tables) {
    const info = connection.db
      .prepare(`PRAGMA table_info(${quoteIdent(t.name)})`)
      .all() as unknown as { readonly name: string; readonly type: string }[];
    for (const c of info) {
      cols.push({
        table: t.name,
        column: c.name,
        declaredType: c.type ?? "",
      });
    }
  }
  return cols;
}

function buildClassificationMap(
  entries: readonly CasColumnClassification[],
): Map<string, CasColumnClassification> {
  const map = new Map<string, CasColumnClassification>();
  for (const entry of entries) {
    map.set(`${entry.table}\u0000${entry.column}`, entry);
  }
  return map;
}

/**
 * Pure, read-only conservative reachability query over the entire `project-store`
 * database (`FP53` §6 item 2). Performs zero writes and uses only the caller-passed `now`.
 */
export function computeCasReachability(
  connection: ProjectStoreConnection,
  options: ComputeCasReachabilityOptions,
  classification: readonly CasColumnClassification[] = CAS_HOLDER_CLASSIFICATION,
): CasReachabilityReport {
  const nowMs = parseEpochMs(options.now);
  const graceMs = options.graceMs ?? DEFAULT_CAS_GC_GRACE_MS;
  const classMap = buildClassificationMap(classification);
  const liveCols = enumerateLiveColumns(connection);

  const unclassifiedColumns: UnclassifiedColumn[] = [];
  for (const live of liveCols) {
    if (!classMap.has(`${live.table}\u0000${live.column}`)) {
      unclassifiedColumns.push(live);
    }
  }

  // Universe of registered CAS objects
  const casRows = connection.db
    .prepare(
      "SELECT content_hash, size_bytes, created_at FROM cas_objects ORDER BY content_hash ASC",
    )
    .all() as unknown as {
    readonly content_hash: string;
    readonly size_bytes: number;
    readonly created_at: string;
  }[];
  const universe = new Set(casRows.map((r) => r.content_hash));
  const firstHolder = new Map<string, string>();

  const mark = (candidateRef: string, holderLabel: string): void => {
    if (!CAS_HASH_PATTERN.test(candidateRef)) return;
    if (!firstHolder.has(candidateRef)) {
      firstHolder.set(candidateRef, holderLabel);
    }
  };

  // Group live columns by table (skipping `cas_objects` itself so catalog rows never self-retain)
  const byTable = new Map<string, UnclassifiedColumn[]>();
  for (const col of liveCols) {
    if (col.table === "cas_objects") continue;
    const list = byTable.get(col.table) ?? [];
    list.push(col);
    byTable.set(col.table, list);
  }

  for (const [table, cols] of byTable) {
    const scanCols = cols.filter((col) => {
      const cls = classMap.get(`${col.table}\u0000${col.column}`);
      const upperType = col.declaredType.toUpperCase();
      const isTextOrUntyped =
        upperType === "" ||
        upperType.includes("TEXT") ||
        upperType.includes("CHAR") ||
        upperType.includes("CLOB");
      if (cls === undefined) {
        return isTextOrUntyped;
      }
      if (
        cls.holderClass === "direct-ref" ||
        cls.holderClass === "registry" ||
        cls.holderClass === "embedded-or-polymorphic"
      ) {
        return true;
      }
      // Even `never-ref` TEXT/untyped columns are conservatively scanned per FP53 §3!
      return isTextOrUntyped;
    });

    if (scanCols.length === 0) continue;
    const selectList = scanCols.map((c) => quoteIdent(c.column)).join(", ");
    const rows = connection.db
      .prepare(`SELECT ${selectList} FROM ${quoteIdent(table)}`)
      .all() as unknown as Record<string, unknown>[];

    for (const row of rows) {
      for (const col of scanCols) {
        const val = row[col.column];
        if (typeof val !== "string" || val.length === 0) continue;
        const label = `${table}.${col.column}`;
        const cls = classMap.get(`${table}\u0000${col.column}`);
        if (cls?.holderClass === "direct-ref" || cls?.holderClass === "registry") {
          mark(val, label);
        }
        for (const token of extractTokensFromText(val)) {
          mark(token, label);
        }
      }
    }
  }

  // Transitive scan through reachable CAS objects that decode as UTF-8 JSON
  const queue = [...firstHolder.keys()].filter((ref) => universe.has(ref));
  const visitedTransitive = new Set<string>(queue);
  while (queue.length > 0) {
    const currentRef = queue.shift()!;
    let bytes: Uint8Array;
    try {
      bytes = options.readObject(currentRef);
    } catch {
      continue;
    }
    if (bytes.byteLength === 0 || bytes.byteLength > 4 * 1024 * 1024) {
      continue;
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      continue;
    }
    const trimmed = text.trimStart();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[") && !trimmed.startsWith('"')) {
      continue;
    }
    try {
      JSON.parse(text);
    } catch {
      continue;
    }
    for (const nestedRef of extractTokensFromText(text)) {
      if (nestedRef === currentRef) continue;
      mark(nestedRef, `cas:${currentRef}`);
      if (universe.has(nestedRef) && !visitedTransitive.has(nestedRef)) {
        visitedTransitive.add(nestedRef);
        queue.push(nestedRef);
      }
    }
  }

  const dispositions: CasObjectDisposition[] = [];
  let reachableCount = 0;
  let collectableCount = 0;
  let unrecognisedUnreachableCount = 0;
  let youngerThanGraceCount = 0;
  let reclaimableBytes = 0;

  for (const row of casRows) {
    const holder = firstHolder.get(row.content_hash);
    if (holder !== undefined) {
      reachableCount += 1;
      dispositions.push({
        contentHash: row.content_hash,
        sizeBytes: row.size_bytes,
        createdAt: row.created_at,
        disposition: "reachable",
        firstHolder: holder,
      });
      continue;
    }

    // Unreachable: check positive recognition FIRST so report clearly separates unrecognised vs young Scene orphans
    let isScene = false;
    try {
      const bytes = options.readObject(row.content_hash);
      isScene = isCanonicalMotionSceneBytes(bytes);
    } catch {
      isScene = false;
    }

    if (!isScene) {
      unrecognisedUnreachableCount += 1;
      dispositions.push({
        contentHash: row.content_hash,
        sizeBytes: row.size_bytes,
        createdAt: row.created_at,
        disposition: "unreachable-unrecognised",
      });
      continue;
    }

    const createdMs = Date.parse(row.created_at);
    const ageMs = Number.isFinite(createdMs) ? nowMs - createdMs : -1;
    if (ageMs < graceMs) {
      youngerThanGraceCount += 1;
      dispositions.push({
        contentHash: row.content_hash,
        sizeBytes: row.size_bytes,
        createdAt: row.created_at,
        disposition: "unreachable-younger-than-grace",
      });
      continue;
    }

    collectableCount += 1;
    reclaimableBytes += row.size_bytes;
    dispositions.push({
      contentHash: row.content_hash,
      sizeBytes: row.size_bytes,
      createdAt: row.created_at,
      disposition: "unreachable-recognised-collectable",
    });
  }

  return {
    evaluatedAt: new Date(nowMs).toISOString(),
    graceMs,
    reachableCount,
    collectableCount,
    unrecognisedUnreachableCount,
    youngerThanGraceCount,
    reclaimableBytes,
    unclassifiedColumns,
    objects: dispositions,
    unindexedCanonicalFiles: [],
    tempFiles: [],
  };
}

function samePath(a: string, b: string): boolean {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function verifySafeRemovalPath(casRoot: string, fsRelativePath: string, ref: string): string {
  if (fsRelativePath.length === 0 || isAbsolute(fsRelativePath)) {
    throw new CasGcError("cas-gc-path-unsafe", `unsafe relative path for ${ref}`);
  }
  const segments = fsRelativePath.split(/[\\/]/);
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new CasGcError("cas-gc-path-unsafe", `traversal segment in ${ref}`);
  }
  if (fsRelativePath !== computeCanonicalCasPath(ref)) {
    throw new CasGcError("cas-gc-path-unsafe", `non-canonical relative path for ${ref}`);
  }
  const root = resolve(casRoot);
  const filePath = resolve(root, fsRelativePath);
  if (!filePath.startsWith(root + sep)) {
    throw new CasGcError("cas-gc-path-unsafe", `path escapes casRoot for ${ref}`);
  }
  let realRoot: string;
  try {
    realRoot = realpathSync(root);
  } catch {
    throw new CasGcError("cas-gc-path-unsafe", `casRoot missing for ${ref}`);
  }
  const parent = dirname(filePath);
  const relParent = relative(root, parent);
  let ancestor = root;
  for (const segment of relParent === "" ? [] : relParent.split(sep)) {
    ancestor = join(ancestor, segment);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(ancestor);
    } catch {
      throw new CasGcError("cas-gc-path-unsafe", `missing ancestor ${ancestor} for ${ref}`);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new CasGcError("cas-gc-path-unsafe", `symlink/non-dir ancestor ${ancestor} for ${ref}`);
    }
    const realAnc = realpathSync(ancestor);
    if (!samePath(relative(root, ancestor), relative(realRoot, realAnc))) {
      throw new CasGcError(
        "cas-gc-path-unsafe",
        `reparse/junction ancestor ${ancestor} for ${ref}`,
      );
    }
  }
  if (existsSync(filePath)) {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new CasGcError("cas-gc-path-unsafe", `target ${filePath} is symlink or non-file`);
    }
  }
  return filePath;
}

function scanCasDiskAnomalies(
  connection: ProjectStoreConnection,
  casRoot: string,
): { unindexedCanonicalFiles: string[]; tempFiles: string[] } {
  const root = resolve(casRoot);
  if (!existsSync(root)) {
    return { unindexedCanonicalFiles: [], tempFiles: [] };
  }
  let rootSt: ReturnType<typeof lstatSync>;
  try {
    rootSt = lstatSync(root);
  } catch {
    return { unindexedCanonicalFiles: [], tempFiles: [] };
  }
  if (!rootSt.isDirectory() || rootSt.isSymbolicLink()) {
    return { unindexedCanonicalFiles: [], tempFiles: [] };
  }

  const registeredPaths = new Set(
    (
      connection.db.prepare("SELECT fs_relative_path FROM cas_objects").all() as unknown as {
        fs_relative_path: string;
      }[]
    ).map((r) => r.fs_relative_path.replaceAll("\\", "/")),
  );

  const unindexed: string[] = [];
  const tempFiles: string[] = [];

  const walk = (dir: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = join(dir, ent.name);
      const rel = relative(root, full).replaceAll("\\", "/");
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile()) {
        if (ent.name === CAS_GC_LOCK_FILENAME) {
          continue;
        }
        if (ent.name.startsWith(".tmp-")) {
          tempFiles.push(rel);
        } else if (!registeredPaths.has(rel)) {
          unindexed.push(rel);
        }
      }
    }
  };
  walk(root);
  unindexed.sort();
  tempFiles.sort();
  return { unindexedCanonicalFiles: unindexed, tempFiles };
}

export interface HostCasDryRunOptions extends ComputeCasReachabilityOptions {
  readonly casRoot: string;
  readonly classification?: readonly CasColumnClassification[];
}

/**
 * Host read-only dry-run report (`FP53` §6 item 3). Never modifies the SQLite
 * database or the CAS filesystem tree.
 */
export function runCasDryRun(
  connection: ProjectStoreConnection,
  options: HostCasDryRunOptions,
): CasReachabilityReport {
  const base = computeCasReachability(
    connection,
    options,
    options.classification ?? CAS_HOLDER_CLASSIFICATION,
  );
  const disk = scanCasDiskAnomalies(connection, options.casRoot);
  return {
    ...base,
    unindexedCanonicalFiles: disk.unindexedCanonicalFiles,
    tempFiles: disk.tempFiles,
  };
}

export interface CollectUnreachableCasOptions extends HostCasDryRunOptions {
  /** Optional serialize lock runner (`SerializeLock.run`). */
  readonly runSerialized?: <T>(fn: () => Promise<T> | T) => Promise<T>;
  /** Fault injection hook for deterministic crash/race tests. */
  readonly faultHook?: (
    stage: "before-tx" | "inside-tx-after-mark" | "after-commit-before-unlink",
  ) => void;
  /** Allow custom shorter grace ONLY in explicit counter-proof tests (`allowShortGraceForTesting: true`). */
  readonly allowShortGraceForTesting?: boolean;
}

/**
 * Host-only conservative collector (`FP53` §6 item 4).
 * Refuses fail-closed on any unclassified schema column (`cas-gc-unclassified-holder`),
 * runs inside the single-writer lock + `BEGIN IMMEDIATE`, deletes `cas_objects` rows
 * first, commits, and only then unlinks verified canonical files.
 */
export async function collectUnreachableCas(
  connection: ProjectStoreConnection,
  options: CollectUnreachableCasOptions,
): Promise<CasCollectReport> {
  const graceMs = options.graceMs ?? DEFAULT_CAS_GC_GRACE_MS;
  if (graceMs < DEFAULT_CAS_GC_GRACE_MS && options.allowShortGraceForTesting !== true) {
    throw new CasGcError(
      "cas-gc-grace-too-short",
      `graceMs (${graceMs}) cannot be shorter than the 7-day minimum (${DEFAULT_CAS_GC_GRACE_MS})`,
    );
  }

  const execute = (): CasCollectReport => {
    const releaseLockfile = acquireCasGcLockfile(options.casRoot);
    try {
      options.faultHook?.("before-tx");

      // Fail-closed schema version & snapshot envelope check before any write
      assertKnownStoreSchemaVersions(connection);

      // Pre-flight check before opening a write transaction
      const preReport = computeCasReachability(
        connection,
        options,
        options.classification ?? CAS_HOLDER_CLASSIFICATION,
      );
      if (preReport.unclassifiedColumns.length > 0) {
        const names = preReport.unclassifiedColumns.map((c) => `${c.table}.${c.column}`).join(", ");
        throw new CasGcError(
          "cas-gc-unclassified-holder",
          `live schema contains unclassified columns: ${names}`,
        );
      }

      const nowMs = parseEpochMs(options.now);
      const root = resolve(options.casRoot);
      const quarantined: {
        ref: string;
        canonicalPath: string;
        quarantinePath: string;
        existedOnDisk: boolean;
        sizeBytes: number;
      }[] = [];
      const skippedUnsafeRefs: string[] = [];
      let txReport!: CasReachabilityReport;

      try {
        connection.db.exec("BEGIN IMMEDIATE");
      } catch (error) {
        throw new CasGcError(
          "cas-gc-lock-unavailable",
          `could not acquire BEGIN IMMEDIATE write transaction: ${(error as Error).message}`,
        );
      }

      try {
        assertKnownStoreSchemaVersions(connection);
        txReport = computeCasReachability(
          connection,
          { ...options, now: nowMs, graceMs },
          options.classification ?? CAS_HOLDER_CLASSIFICATION,
        );
        if (txReport.unclassifiedColumns.length > 0) {
          const names = txReport.unclassifiedColumns
            .map((c) => `${c.table}.${c.column}`)
            .join(", ");
          throw new CasGcError(
            "cas-gc-unclassified-holder",
            `live schema contains unclassified columns: ${names}`,
          );
        }
        options.faultHook?.("inside-tx-after-mark");

        const getRelStmt = connection.db.prepare(
          "SELECT fs_relative_path, size_bytes FROM cas_objects WHERE content_hash = ?",
        );
        const deleteStmt = connection.db.prepare("DELETE FROM cas_objects WHERE content_hash = ?");

        for (const item of txReport.objects) {
          if (item.disposition !== "unreachable-recognised-collectable") {
            continue;
          }
          const row = getRelStmt.get(item.contentHash) as
            { readonly fs_relative_path: string; readonly size_bytes: number } | undefined;
          if (row === undefined) {
            continue;
          }
          let safePath: string;
          try {
            safePath = verifySafeRemovalPath(
              options.casRoot,
              row.fs_relative_path,
              item.contentHash,
            );
          } catch (err) {
            if (err instanceof CasGcError && err.code === "cas-gc-path-unsafe") {
              skippedUnsafeRefs.push(item.contentHash);
              continue;
            }
            throw err;
          }
          const quarantinePath = join(
            root,
            `.tmp-gc-${process.pid}-${randomBytes(8).toString("hex")}-${item.contentHash.slice(7, 19)}`,
          );
          let existedOnDisk = false;
          if (existsSync(safePath)) {
            renameSync(safePath, quarantinePath);
            existedOnDisk = true;
          }
          deleteStmt.run(item.contentHash);
          quarantined.push({
            ref: item.contentHash,
            canonicalPath: safePath,
            quarantinePath,
            existedOnDisk,
            sizeBytes: row.size_bytes,
          });
        }

        connection.db.exec("COMMIT");
      } catch (error) {
        for (let i = quarantined.length - 1; i >= 0; i -= 1) {
          const q = quarantined[i]!;
          if (q.existedOnDisk && existsSync(q.quarantinePath) && !existsSync(q.canonicalPath)) {
            try {
              renameSync(q.quarantinePath, q.canonicalPath);
            } catch {
              // ignore restore failure on rollback
            }
          }
        }
        try {
          connection.db.exec("ROLLBACK");
        } catch {
          // ignore rollback error
        }
        throw error;
      }

      options.faultHook?.("after-commit-before-unlink");

      const deletedRefs: string[] = [];
      let deletedBytes = 0;
      for (const target of quarantined) {
        if (target.existedOnDisk && existsSync(target.quarantinePath)) {
          rmSync(target.quarantinePath, { force: true });
        }
        deletedRefs.push(target.ref);
        deletedBytes += target.sizeBytes;
      }

      // Clean up stale `.tmp-*` files older than graceMs
      const deletedTempFiles: string[] = [];
      const disk = scanCasDiskAnomalies(connection, options.casRoot);
      for (const relTmp of disk.tempFiles) {
        const fullTmp = resolve(root, relTmp);
        if (!fullTmp.startsWith(root + sep)) continue;
        try {
          const st = lstatSync(fullTmp);
          if (!st.isSymbolicLink() && st.isFile() && nowMs - st.mtimeMs >= graceMs) {
            rmSync(fullTmp);
            deletedTempFiles.push(relTmp);
          }
        } catch {
          // ignore concurrent removal
        }
      }

      const postDisk = scanCasDiskAnomalies(connection, options.casRoot);
      return {
        ...txReport,
        unindexedCanonicalFiles: postDisk.unindexedCanonicalFiles,
        tempFiles: postDisk.tempFiles,
        deletedRefs,
        deletedBytes,
        deletedTempFiles,
        skippedUnsafeRefs,
      };
    } finally {
      releaseLockfile();
    }
  };

  if (options.runSerialized !== undefined) {
    try {
      return await options.runSerialized(execute);
    } catch (error) {
      if (error instanceof CasGcError) {
        throw error;
      }
      if ((error as Error).message?.includes("lock")) {
        throw new CasGcError("cas-gc-lock-unavailable", (error as Error).message);
      }
      throw error;
    }
  }
  return execute();
}
