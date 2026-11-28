// N02-07 dump-schema script — State-evidence test.
//
// Implements node document §10: running the dump must produce non-empty output
// containing every table name frozen by N02-01..N02-05, with column definitions.
import { describe, expect, it } from "vitest";

import { SCHEMA_TABLE_NAMES, dumpSchema, runDefaultSchemaDump } from "../scripts/dump-schema.js";
import { openProjectStore, runMigrations, type ProjectStoreConnection } from "../src/index.js";

describe("N02-07 dump-schema (State evidence)", () => {
  it("runDefaultSchemaDump() is non-empty and contains every frozen table name", () => {
    const dump = runDefaultSchemaDump();
    expect(dump.length).toBeGreaterThan(0);
    for (const table of SCHEMA_TABLE_NAMES) {
      expect(dump).toContain(`TABLE ${table}`);
    }
  });

  it("dumpSchema() lists column definitions from the DDL", () => {
    const dump = runDefaultSchemaDump();
    expect(dump).toContain("CREATE TABLE");
    // A representative column from each migration family.
    expect(dump).toContain("composition_json"); // 001
    expect(dump).toContain("revision_id"); // 002/003
    expect(dump).toContain("content_hash"); // 003 CAS-lite
    expect(dump).toContain("renderer_version"); // 004 provenance
  });

  it("dumpSchema() works on an explicit migrated connection", () => {
    const connection: ProjectStoreConnection = openProjectStore(":memory:");
    try {
      runMigrations(connection);
      const dump = dumpSchema(connection);
      for (const table of SCHEMA_TABLE_NAMES) {
        expect(dump).toContain(`TABLE ${table}`);
      }
    } finally {
      connection.close();
    }
  });
});
