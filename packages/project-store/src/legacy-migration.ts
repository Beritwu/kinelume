// FP09-single-remotion-host — the explicit legacy Canvas binding migration
// (ACR-FACTORY-C-HOST-001 §6 item 3; node document §6 semantics 1, §9 "migration
// command with backup and verify").
//
// Canvas is no longer a composition host. An existing Shot bound to
// `rendererId=canvas` stays READABLE (its row is untouched until migrated), but
// it cannot be rendered: it must be converted explicitly to the single Remotion
// host plus a canvas-component reference. This module performs that conversion
// as a single, fail-closed operation:
//
//   1. BACKUP   — checkpoint the WAL and copy the database file byte-for-byte to
//                 a sibling `*.fp09-legacy-backup-*` file; record its sha256.
//   2. CONVERT  — inside one transaction, rewrite every in-scope
//                 `renderer_id='canvas'` binding to `renderer_id='remotion'` with
//                 the caller-supplied canvas-component `{kind, ref}` and record an
//                 audit row in `legacy_renderer_migrations` (migration 010).
//   3. VERIFY   — re-read every converted row AND re-hash the backup file. Any
//                 mismatch (including a corrupted backup) aborts the whole
//                 migration: the transaction is rolled back and the data is left
//                 exactly as it was.
//
// The migration is idempotent at the binding level: once converted there is no
// canvas binding left in scope, so a second run is a no-op (it makes no backup).
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync } from "node:fs";

import type { ProjectStoreConnection } from "./connection.js";
import { LEGACY_RENDERER_IDS } from "./legacy-renderer.js";

/** The single composition host a legacy binding is converted to. */
export const HOST_RENDERER_ID = "remotion";

/** The canvas-component document identity a converted binding references. */
export interface LegacyCanvasMigrationTarget {
  readonly kind: string;
  readonly ref: string;
  readonly version: string;
}

/** Options for {@link migrateLegacyCanvasBindings}. */
export interface MigrateLegacyCanvasBindingsOptions {
  readonly connection: ProjectStoreConnection;
  /** The canvas-component document identity every converted binding references. */
  readonly target: LegacyCanvasMigrationTarget;
  /** Restrict to one project; omitted means every project with a canvas binding. */
  readonly projectId?: string;
  /** Clock seam; defaults to the wall clock. */
  readonly now?: () => Date;
  /**
   * Copy seam; defaults to `node:fs.copyFileSync`. A test uses it to inject a
   * faulty (corrupting) copy and prove the fail-closed verify step. Production
   * callers must not override it.
   */
  readonly copyFile?: (source: string, destination: string) => void;
  /**
   * TEST-ONLY seam: skip step 3 (VERIFY). NEVER set in production. It exists so
   * the counter-proof can show a skipped verify lets a corrupted backup through.
   */
  readonly skipVerify?: boolean;
}

/** One converted binding. */
export interface LegacyCanvasConversion {
  readonly projectId: string;
  readonly shotId: string;
  readonly fromRendererId: string;
  readonly toRendererId: string;
  readonly documentKind: string;
  readonly documentRef: string;
}

/** The report of one migration run. */
export interface LegacyCanvasMigrationReport {
  /** Absolute path of the backup file, or `null` when there was nothing to convert. */
  readonly backupPath: string | null;
  /** `sha256:<hex>` of the backup file, or `null` when there was nothing to convert. */
  readonly backupSha256: string | null;
  readonly converted: readonly LegacyCanvasConversion[];
  /** True when step 3 verified every converted row and the backup's integrity. */
  readonly verified: boolean;
  readonly target: LegacyCanvasMigrationTarget;
}

/** Stable structured codes for a failed migration. */
export type LegacyCanvasMigrationErrorCode =
  | "migration-target-invalid"
  | "backup-integrity"
  | "verify-mismatch";

/** Raised when the migration refuses to complete; nothing is left changed. */
export class LegacyCanvasMigrationError extends Error {
  public readonly code: LegacyCanvasMigrationErrorCode;

  public constructor(code: LegacyCanvasMigrationErrorCode, message: string) {
    super(message);
    this.name = "LegacyCanvasMigrationError";
    this.code = code;
  }
}

/** A `sha256:<64 lowercase hex>` over the file at `path`. */
function sha256File(path: string): string {
  return `sha256:${createHash("sha256").update(readFileSync(path)).digest("hex")}`;
}

/** A filesystem-safe timestamp token for the backup filename. */
function backupStamp(at: Date): string {
  return at.toISOString().replace(/[:.]/g, "-");
}

interface LegacyBindingRow {
  readonly shotId: string;
  readonly projectId: string;
  readonly rendererId: string;
}

function assertTarget(target: LegacyCanvasMigrationTarget): void {
  const flat = /^[a-z0-9][a-z0-9._:-]{0,199}$/i;
  if (!flat.test(target.kind) || !flat.test(target.version) || target.ref.trim().length === 0) {
    throw new LegacyCanvasMigrationError(
      "migration-target-invalid",
      `the canvas-component target ${JSON.stringify(target)} is not a valid {kind, ref, version}.`,
    );
  }
}

/**
 * Convert every in-scope legacy canvas binding to the single Remotion host plus a
 * canvas-component reference, with a verified backup. Fail-closed on any
 * mismatch: the data is left exactly as it was.
 */
export function migrateLegacyCanvasBindings(
  options: MigrateLegacyCanvasBindingsOptions,
): LegacyCanvasMigrationReport {
  const { connection, target } = options;
  assertTarget(target);
  const copyFile = options.copyFile ?? copyFileSync;

  const legacyPlaceholders = LEGACY_RENDERER_IDS.map(() => "?").join(", ");
  const scopeSql =
    "SELECT rb.shot_id AS shotId, s.project_id AS projectId, rb.renderer_id AS rendererId " +
    "FROM renderer_bindings rb JOIN shots s ON s.id = rb.shot_id " +
    `WHERE rb.renderer_id IN (${legacyPlaceholders})` +
    (options.projectId !== undefined ? " AND s.project_id = ?" : "") +
    " ORDER BY rb.shot_id";
  const params: string[] = [...LEGACY_RENDERER_IDS];
  if (options.projectId !== undefined) params.push(options.projectId);
  const rows = connection.db.prepare(scopeSql).all(...params) as unknown as LegacyBindingRow[];

  if (rows.length === 0) {
    return {
      backupPath: null,
      backupSha256: null,
      converted: [],
      verified: true,
      target,
    };
  }

  // 1. BACKUP: checkpoint the WAL then copy the database file byte-for-byte.
  connection.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  const sourceSha256 = sha256File(connection.dbPath);
  const at = (options.now ?? ((): Date => new Date()))();
  const backupPath = `${connection.dbPath}.fp09-legacy-backup-${backupStamp(at)}`;
  copyFile(connection.dbPath, backupPath);

  const converted: LegacyCanvasConversion[] = [];

  // 2. CONVERT inside one transaction; 3. VERIFY before COMMIT.
  connection.db.exec("BEGIN");
  try {
    const update = connection.db.prepare(
      "UPDATE renderer_bindings SET renderer_id = ?, document_kind = ?, document_ref = ? " +
        "WHERE shot_id = ?",
    );
    const audit = connection.db.prepare(
      "INSERT INTO legacy_renderer_migrations " +
        "(project_id, shot_id, from_renderer_id, to_renderer_id, document_kind, document_ref, " +
        "backup_sha256, migrated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const row of rows) {
      update.run(HOST_RENDERER_ID, target.kind, target.ref, row.shotId);
      audit.run(
        row.projectId,
        row.shotId,
        row.rendererId,
        HOST_RENDERER_ID,
        target.kind,
        target.ref,
        sourceSha256,
        at.toISOString(),
      );
      converted.push({
        projectId: row.projectId,
        shotId: row.shotId,
        fromRendererId: row.rendererId,
        toRendererId: HOST_RENDERER_ID,
        documentKind: target.kind,
        documentRef: target.ref,
      });
    }

    if (options.skipVerify !== true) {
      // 3a. The backup must be the exact pre-migration bytes (a corrupted backup
      // — or a faulty copy — is detected here and aborts the whole migration).
      const backupSha256 = sha256File(backupPath);
      if (backupSha256 !== sourceSha256) {
        throw new LegacyCanvasMigrationError(
          "backup-integrity",
          `the migration backup at ${backupPath} does not match the pre-migration database ` +
            `(expected ${sourceSha256}, got ${backupSha256}); aborting with no change.`,
        );
      }
      // 3b. Every converted row must read back exactly as intended.
      const readBack = connection.db.prepare(
        "SELECT renderer_id AS rendererId, document_kind AS documentKind, " +
          "document_ref AS documentRef FROM renderer_bindings WHERE shot_id = ?",
      );
      for (const row of converted) {
        const found = readBack.get(row.shotId) as
          | { rendererId: string; documentKind: string; documentRef: string }
          | undefined;
        if (
          found === undefined ||
          found.rendererId !== HOST_RENDERER_ID ||
          found.documentKind !== target.kind ||
          found.documentRef !== target.ref
        ) {
          throw new LegacyCanvasMigrationError(
            "verify-mismatch",
            `shot ${row.shotId} did not read back as ${HOST_RENDERER_ID}/${target.kind}@` +
              `${target.ref} after conversion (got ${JSON.stringify(found)}); aborting with no change.`,
          );
        }
      }
      // 3c. No legacy binding may remain in scope.
      const remaining = connection.db.prepare(scopeSql).all(...params) as unknown as LegacyBindingRow[];
      if (remaining.length > 0) {
        throw new LegacyCanvasMigrationError(
          "verify-mismatch",
          `${remaining.length} legacy canvas binding(s) remain after conversion; aborting with no change.`,
        );
      }
    }

    connection.db.exec("COMMIT");
  } catch (error) {
    connection.db.exec("ROLLBACK");
    throw error;
  }

  return {
    backupPath,
    backupSha256: sourceSha256,
    converted,
    verified: options.skipVerify !== true,
    target,
  };
}

/**
 * Restore a migration backup over a database path (byte-for-byte).
 *
 * `backupPath` must be a file produced by {@link migrateLegacyCanvasBindings};
 * copying it back yields the exact pre-migration database bytes. The caller is
 * responsible for closing any open connection first.
 */
export function restoreLegacyCanvasBackup(backupPath: string, dbPath: string): void {
  copyFileSync(backupPath, dbPath);
}
