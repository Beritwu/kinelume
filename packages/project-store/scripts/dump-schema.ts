// N02-07 Project State test harness — State-evidence schema dump.
//
// Implements node document §6.4 and the §9 dump-script contract. It emits the
// live SQLite table structure (`sqlite_master` rows + each table's DDL, which is
// where the column definitions live) after the full N02-02 migration set has been
// applied. This text is the frozen "State evidence" attachment format required by
// PROOF_PROTOCOL.md §3 for project-store / state-owning nodes; later N02 ERRATA
// or FIX documents must reuse this script rather than hand-write a dump.
//
// It performs no write to canonical Project state: it only migrates a throwaway
// database and reads its schema.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "../src/index.js";

/**
 * The table names frozen by N02-01..N02-05 (node §10) plus the FP02
 * (ACR-FACTORY-FP02-001) migration-007 tables. A complete dump must contain
 * every one of them.
 */
export const SCHEMA_TABLE_NAMES = [
  "projects",
  "assets",
  "shots",
  "renderer_bindings",
  "capability_invocations",
  "acceptance_refs",
  "escape_hatches",
  "schema_meta",
  "project_revisions",
  "cas_assets",
  "cas_renderer_documents",
  "cas_capability_params",
  "provenance_edges",
  "project_heads",
  "cas_objects",
  "renderer_document_admissions",
  "project_renderer_documents",
] as const;

interface SqliteMasterRow {
  readonly name: string;
  readonly sql: string | null;
}

/**
 * Renders the table structure of an already-migrated connection as a stable
 * text dump: one `TABLE <name>` block per table, each followed by the exact DDL
 * (column definitions included). Deterministic (tables ordered by name).
 */
export function dumpSchema(connection: ProjectStoreConnection): string {
  const rows = connection.db
    .prepare(
      "SELECT name, sql FROM sqlite_master " +
        "WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as unknown as SqliteMasterRow[];

  const lines: string[] = [
    "-- N02 project-store schema dump",
    `-- tables: ${rows.length}`,
  ];
  for (const row of rows) {
    lines.push("", `TABLE ${row.name}`, row.sql ?? "-- (no DDL recorded)");
  }
  return lines.join("\n");
}

/**
 * Creates a throwaway migrated database and returns its schema dump. This is the
 * runnable form of the script (the N02-07 test suite invokes it and asserts the
 * output; `main()` prints it to stdout).
 */
export function runDefaultSchemaDump(): string {
  const dir = mkdtempSync(join(tmpdir(), "motion-n02-07-dump-"));
  const connection = openProjectStore(join(dir, "store.sqlite"));
  try {
    runMigrations(connection);
    return dumpSchema(connection);
  } finally {
    connection.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Prints the default schema dump to stdout. */
export function main(): void {
  process.stdout.write(`${runDefaultSchemaDump()}\n`);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
