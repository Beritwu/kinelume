// N02-02 SQLite schema & migrations — migration descriptor contract.
//
// Per node document §6.3 a migration may be a versioned SQL file or "an
// equivalent TS migration function"; this project uses the TS form so the SQL
// travels with the code and is importable by the static BLOB-absence test
// (§10, "断言 schema 定义中不存在任何 BLOB 列类型声明").
export interface Migration {
  /** Monotonically increasing three-digit migration number (001, 002, ...). */
  readonly version: number;
  /** Stable slug, e.g. "001-initial". Used as the applied-migration label. */
  readonly name: string;
  /** Full DDL applied atomically inside a single transaction. */
  readonly sql: string;
}
