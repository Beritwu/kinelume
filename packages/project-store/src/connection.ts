// N02-02 SQLite schema & migrations — connection initialization.
//
// Implements node document §6.2 (connection policy) and the interface frozen in
// §9 (`openProjectStore(dbPath): ProjectStoreConnection`). Every downstream
// reader/writer for `packages/project-store` (N02-03..N02-07, N03, N05) must
// obtain its handle here, which is the physical-layer support for the
// "single writer via N02-06 Command API" constraint (ARCHITECTURE.md §9).
//
// The five narrowing conditions of `11-state-cache-dirtygraph.md` §1.4 are
// enforced here / in `runMigrations`:
//   ① SQLite runtime >= 3.51.3  -> assertSqliteVersion (this file)
//   ② metadata in DB, bytes in FS -> schema uses TEXT sha256: handles only
//   ③ explicit schemaVersion + migrator -> schema_meta + runMigrations
//   ④ PRAGMA foreign_keys=ON -> set here
//   ⑤ DB on a local disk only (no network/UNC path) -> assertLocalDatabasePath
import { DatabaseSync } from "node:sqlite";

/**
 * Minimum SQLite runtime version. The 2026-03 WAL-reset corruption bug
 * affects 3.7.0–3.51.2 and is fixed in 3.51.3 (see ARCHITECTURE.md §2.3 AI-10;
 * `11-state-cache-dirtygraph.md` §1.2(c)/§7.1). Frozen as an exported constant
 * per node document §9 (consumed by N02-07 and the future N09 security audit).
 */
export const MIN_SQLITE_VERSION = "3.51.3";

/** Raised when the runtime SQLite version is below {@link MIN_SQLITE_VERSION}. */
export class SqliteVersionError extends Error {
  public readonly actual: string;
  public readonly required: string;

  public constructor(actual: string, required: string) {
    super(
      `SQLite runtime version ${actual} is below the required minimum ${required}. ` +
        `Version ${required} fixes the WAL-reset corruption bug (3.7.0–3.51.2); ` +
        `refusing to open the project store. See ARCHITECTURE.md §2.3 AI-10.`,
    );
    this.name = "SqliteVersionError";
    this.actual = actual;
    this.required = required;
  }
}

/**
 * Raised when a database path is not on a local disk. WAL requires every
 * process to share the same host (no network filesystem), and SQLite's own
 * guidance marks network/UNC locking as unreliable (FAQ Q5). The contract-level
 * minimum required by node document §6.2 is to reject UNC ("\\server\share")
 * paths before any filesystem access.
 */
export class UnsafeDatabasePathError extends Error {
  public readonly dbPath: string;

  public constructor(dbPath: string) {
    super(
      `Refusing to open project store at ${JSON.stringify(dbPath)}: the path looks like a ` +
        `network/UNC path. The SQLite WAL database must live on a local disk ` +
        `(no network filesystem / FAT). See ARCHITECTURE.md §2.3 AI-10.`,
    );
    this.name = "UnsafeDatabasePathError";
    this.dbPath = dbPath;
  }
}

/**
 * Raised when SQLite accepts `PRAGMA journal_mode = WAL` but the effective
 * journal mode is something else. On filesystems that cannot honour WAL
 * (network/UNC/FAT), SQLite silently falls back to `delete` and the connection
 * still succeeds; without a read-back assertion the store would run without WAL
 * durability. The connection is closed before this is thrown. See
 * `11-state-cache-dirtygraph.md` §1.4 conditions ①/④ and node document §10/§11.2.
 */
export class JournalModeError extends Error {
  public readonly dbPath: string;
  public readonly actual: string;
  public readonly expected: string;

  public constructor(dbPath: string, actual: string, expected: string) {
    super(
      `Refusing to open project store at ${JSON.stringify(dbPath)}: requested WAL but the ` +
        `effective journal mode is ${JSON.stringify(actual)} (expected ` +
        `${JSON.stringify(expected)}). The filesystem cannot honour SQLite WAL ` +
        `(network/UNC/FAT or read-only), so the connection was closed instead of ` +
        `silently running without WAL. See ARCHITECTURE.md §2.3 AI-10.`,
    );
    this.name = "JournalModeError";
    this.dbPath = dbPath;
    this.actual = actual;
    this.expected = expected;
  }
}

/**
 * Raised when `PRAGMA foreign_keys = ON` did not take effect (the read-back is
 * not `1`). Referential integrity is one of the §1.4 narrowing conditions; the
 * connection is closed before this is thrown rather than running unchecked.
 */
export class ForeignKeysError extends Error {
  public readonly dbPath: string;
  public readonly actual: number;
  public readonly expected: number;

  public constructor(dbPath: string, actual: number, expected: number) {
    super(
      `Refusing to open project store at ${JSON.stringify(dbPath)}: requested ` +
        `foreign_keys=ON but the read-back is ${actual} (expected ${expected}). The ` +
        `connection was closed instead of running without foreign-key enforcement. ` +
        `See 11-state-cache-dirtygraph.md §1.4 condition ④.`,
    );
    this.name = "ForeignKeysError";
    this.dbPath = dbPath;
    this.actual = actual;
    this.expected = expected;
  }
}

/**
 * The single handle through which all reads/writes of the project store flow.
 * `db` is exposed for the migrator and for N02-03..N02-07, which build their
 * own tables on top of this connection; it must never be used by renderer
 * packages to mutate canonical Project state (ARCHITECTURE.md §9).
 */
export interface ProjectStoreConnection {
  readonly dbPath: string;
  /** The runtime SQLite version that passed {@link assertSqliteVersion}. */
  readonly sqliteVersion: string;
  /** Underlying synchronous database handle. */
  readonly db: DatabaseSync;
  /** Close the connection; safe to call once. */
  close(): void;
}

/** Optional seams, primarily so tests can simulate an old SQLite runtime or a
 * filesystem that cannot honour WAL. */
export interface OpenProjectStoreOptions {
  /**
   * Reads the runtime's SQLite version. Defaults to `SELECT sqlite_version()`.
   * Injected by the version-assertion tests (§10, §11.5); production callers
   * must not override it.
   */
  readonly readSqliteVersion?: (db: DatabaseSync) => string;
  /**
   * Reads back the effective journal mode after `PRAGMA journal_mode = WAL`,
   * whose return value `exec` discards. Defaults to `PRAGMA journal_mode`.
   * Injected by tests to simulate a filesystem where WAL silently falls back to
   * `delete`; production callers must not override it.
   */
  readonly readJournalMode?: (db: DatabaseSync) => string;
  /**
   * Reads back whether `PRAGMA foreign_keys = ON` took effect (`1`). Defaults
   * to `PRAGMA foreign_keys`. Injected by tests to simulate the pragma not
   * taking effect; production callers must not override it.
   */
  readonly readForeignKeys?: (db: DatabaseSync) => number;
}

/** Leading `\\` (Windows UNC) or `//` (forward-slash UNC / network path). */
const UNC_PATH_PREFIX = /^\\\\|^\/\//;

function parseNumericVersion(version: string): number[] | null {
  const segments = version.trim().split(".");
  const parsed: number[] = [];
  for (const segment of segments) {
    if (!/^\d+$/.test(segment)) {
      return null;
    }
    parsed.push(Number(segment));
  }
  return parsed.length > 0 ? parsed : null;
}

/** Compares dotted numeric versions; returns <0, 0 or >0 (like `Array#sort`). */
export function compareSqliteVersions(a: string, b: string): number {
  const left = parseNumericVersion(a);
  const right = parseNumericVersion(b);
  if (!left || !right) {
    throw new Error(
      `Cannot compare malformed SQLite version string: ${!left ? JSON.stringify(a) : JSON.stringify(b)}`,
    );
  }
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta !== 0) {
      return delta < 0 ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Throws {@link SqliteVersionError} unless `actual` satisfies `required`.
 * Exported so N02-07 / future N09 can reuse the same assertion.
 */
export function assertSqliteVersion(actual: string, required: string = MIN_SQLITE_VERSION): void {
  if (compareSqliteVersions(actual, required) < 0) {
    throw new SqliteVersionError(actual, required);
  }
}

function assertLocalDatabasePath(dbPath: string): void {
  if (UNC_PATH_PREFIX.test(dbPath)) {
    throw new UnsafeDatabasePathError(dbPath);
  }
}

function defaultReadSqliteVersion(db: DatabaseSync): string {
  const row = db.prepare("SELECT sqlite_version() AS version").get() as
    | { version: string }
    | undefined;
  if (!row || typeof row.version !== "string") {
    throw new Error("Could not determine the runtime SQLite version (sqlite_version() returned no row).");
  }
  return row.version;
}

function defaultReadJournalMode(db: DatabaseSync): string {
  const row = db.prepare("PRAGMA journal_mode").get() as { journal_mode?: unknown } | undefined;
  if (!row || typeof row.journal_mode !== "string") {
    throw new Error("Could not read back PRAGMA journal_mode after requesting WAL.");
  }
  return row.journal_mode;
}

function defaultReadForeignKeys(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys?: unknown } | undefined;
  if (!row || typeof row.foreign_keys !== "number") {
    throw new Error("Could not read back PRAGMA foreign_keys after enabling it.");
  }
  return row.foreign_keys;
}

/**
 * The effective journal mode an open must reach. File-backed stores must
 * actually reach `wal`; an in-memory database cannot use WAL and its only valid
 * mode is `memory` (node document §6.2 / §10).
 */
function expectedJournalMode(dbPath: string): string {
  return dbPath === ":memory:" ? "memory" : "wal";
}

/**
 * Opens (creating if needed) the SQLite project store at `dbPath`, verifies the
 * runtime version before any other initialization step, then enables WAL and
 * foreign-key enforcement.
 *
 * The version check runs *before* the PRAGMAs so a below-minimum runtime never
 * proceeds to configure the connection (§11.5). After the PRAGMAs the effective
 * journal mode and foreign-key state are read back: SQLite silently downgrades
 * `journal_mode=WAL` to `delete` on filesystems that cannot support it (and
 * foreign-key enforcement can fail to take effect), so a mismatch closes the
 * handle and throws {@link JournalModeError} / {@link ForeignKeysError} rather
 * than returning a connection that lacks the frozen narrowing conditions.
 */
export function openProjectStore(
  dbPath: string,
  options: OpenProjectStoreOptions = {},
): ProjectStoreConnection {
  assertLocalDatabasePath(dbPath);

  const db = new DatabaseSync(dbPath);
  const readSqliteVersion = options.readSqliteVersion ?? defaultReadSqliteVersion;

  let sqliteVersion: string;
  try {
    sqliteVersion = readSqliteVersion(db);
    assertSqliteVersion(sqliteVersion);
  } catch (error) {
    db.close();
    throw error;
  }

  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");

  const readJournalMode = options.readJournalMode ?? defaultReadJournalMode;
  const readForeignKeys = options.readForeignKeys ?? defaultReadForeignKeys;

  try {
    const expectedMode = expectedJournalMode(dbPath);
    const actualMode = readJournalMode(db);
    if (actualMode.toLowerCase() !== expectedMode) {
      throw new JournalModeError(dbPath, actualMode, expectedMode);
    }

    const actualForeignKeys = readForeignKeys(db);
    if (actualForeignKeys !== 1) {
      throw new ForeignKeysError(dbPath, actualForeignKeys, 1);
    }
  } catch (error) {
    db.close();
    throw error;
  }

  return {
    dbPath,
    sqliteVersion,
    db,
    close: () => db.close(),
  };
}
