// AF-N02-06-001 (R4) — acceptance-ref identity must survive a legacy upgrade,
// and the legacy id reservation must be scoped to real acceptance edges.
//
// Round-4 evidence. The round-3 candidate was independently re-audited FAIL for a
// single reason: migration 005 seeded the acceptance_refs high-water mark from
// ANY provenance edge that named an acceptance_ref endpoint, without requiring
// edge_kind = 'acceptance', and the tests did not exercise that filter, the
// to_node endpoint, or the range/empty conditions. This file keeps the round-3
// facts and closes those gaps.
//
// Facts:
//
//   (1) FUTURE PROTECTION (must be green after the fix): a legacy database can
//       already contain a `provenance_edges` row whose `acceptance_ref` endpoint
//       names an `acceptance_refs` id that no longer exists (a *dangling*
//       acceptance edge, created by the pre-fix DELETE-then-INSERT `updateShot`).
//       Before the fix `acceptance_refs.id` is a plain `INTEGER PRIMARY KEY`, so
//       a later INSERT reallocates the freed id and the dangling historical edge
//       silently starts pointing at a brand-new, unrelated spec. After migration
//       005 the id is never reallocated.
//
//   (2) SCOPED RESERVATION (round-4 narrowing): only edges with
//       `edge_kind = 'acceptance'` whose dangling endpoint is an `acceptance_ref`
//       (from or to) may raise the `acceptance_refs` seed. A non-acceptance edge
//       that happens to carry an `acceptance_ref`-kind endpoint with a large
//       numeric id belongs to a different id space and must NOT inflate the seed.
//
//   (3) PRE-EXISTING DATA LOSS (NOT fixed, honestly reported): when the freed id
//       was already reallocated *before* the upgrade (the A -> B substitution),
//       the surviving row is a legitimate row and its original `specId` is not
//       recorded anywhere (revision snapshots store `{specId, params}` with no
//       entity id; there is no event/audit log). That history is unrecoverable
//       without an authoritative external source, so the migration must NOT guess
//       and must NOT fabricate a recovery. This file asserts only that the
//       migration does not *worsen* or *rewrite* such a row.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "./index.js";

const REVISION_ID = `sha256:${"c".repeat(64)}`;
const PROJECT_ID = "legacy-project";
const SHOT_ID = "legacy-shot";
const RECORDED_AT = "2026-01-01T00:00:00.000Z";

let tempDir: string;
let connection: ProjectStoreConnection;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

/**
 * Opens a database frozen at schema version 4 (001..004) with a project,
 * revision and shot row, ready for a test to add acceptance entities/edges and
 * then upgrade with the full migration list.
 */
function openLegacy(name: string): ProjectStoreConnection {
  const opened = openProjectStore(storePath(name));
  runMigrations(opened, MIGRATIONS.slice(0, 4));
  opened.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(
      PROJECT_ID,
      "0.1",
      JSON.stringify({ width: 1, height: 1, fps: 1, durationInFrames: 1 }),
      1,
    );
  opened.db
    .prepare(
      "INSERT INTO project_revisions (revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
        "VALUES (?, ?, NULL, ?, ?)",
    )
    .run(REVISION_ID, PROJECT_ID, "{}", RECORDED_AT);
  opened.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, 0, 0, 1)",
    )
    .run(SHOT_ID, PROJECT_ID);
  return opened;
}

function insertAcceptanceEntity(target: ProjectStoreConnection, id: number, specId: string): void {
  target.db
    .prepare(
      "INSERT INTO acceptance_refs (id, shot_id, spec_id, params_json) VALUES (?, ?, ?, NULL)",
    )
    .run(id, SHOT_ID, specId);
}

function insertEdge(
  target: ProjectStoreConnection,
  edgeKind: string,
  fromKind: string,
  fromId: string,
  toKind: string,
  toId: string,
): void {
  target.db
    .prepare(
      "INSERT INTO provenance_edges " +
        "(edge_kind, from_node_kind, from_node_id, to_node_kind, to_node_id, recorded_at, revision_id) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(edgeKind, fromKind, fromId, toKind, toId, RECORDED_AT, REVISION_ID);
}

function acceptanceSeed(target: ProjectStoreConnection): number {
  // `sqlite_sequence` only exists once an AUTOINCREMENT table is created; on the
  // unfixed BASE tree it is absent, which is itself a correct "no reservation".
  const hasSequenceTable = target.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
    .get();
  if (hasSequenceTable === undefined) {
    return 0;
  }
  const row = target.db
    .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'acceptance_refs'")
    .get() as unknown as { seq: number } | undefined;
  return row?.seq ?? 0;
}

function acceptanceRow(id: number): { spec_id: string } | undefined {
  return connection.db.prepare("SELECT spec_id FROM acceptance_refs WHERE id = ?").get(id) as
    { spec_id: string } | undefined;
}

function acceptanceEdgeFromIds(): string[] {
  return (
    connection.db
      .prepare(
        "SELECT from_node_id FROM provenance_edges WHERE edge_kind = 'acceptance' ORDER BY id",
      )
      .all() as unknown as Array<{ from_node_id: string }>
  ).map((row) => row.from_node_id);
}

function acceptanceEdgeToIds(): string[] {
  return (
    connection.db
      .prepare("SELECT to_node_id FROM provenance_edges WHERE edge_kind = 'acceptance' ORDER BY id")
      .all() as unknown as Array<{ to_node_id: string }>
  ).map((row) => row.to_node_id);
}

function insertNewAcceptance(specId: string): number {
  const result = connection.db
    .prepare("INSERT INTO acceptance_refs (shot_id, spec_id, params_json) VALUES (?, ?, NULL)")
    .run(SHOT_ID, specId);
  return Number(result.lastInsertRowid);
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-06-r4-"));
});

afterEach(() => {
  if (connection !== undefined) {
    connection.close();
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("AF-N02-06-001 R4 — legacy upgrade id reservation", () => {
  it("(from) a dangling acceptance-edge from id is never reallocated by a later INSERT", () => {
    connection = openLegacy("legacy-dangling-from");
    insertAcceptanceEntity(connection, 1, "A");
    insertAcceptanceEntity(connection, 2, "B");
    insertAcceptanceEntity(connection, 3, "C");
    insertEdge(connection, "acceptance", "acceptance_ref", "3", "shot", SHOT_ID);
    connection.db.prepare("DELETE FROM acceptance_refs WHERE id = 3").run();
    expect(acceptanceEdgeFromIds()).toEqual(["3"]);

    // Upgrade to the latest schema (migration 005 on the fixed tree).
    runMigrations(connection);

    // The high-water mark is raised to the dangling from-endpoint id.
    expect(acceptanceSeed(connection)).toBe(3);

    // A brand-new acceptance entity must not take the freed id 3.
    const newId = insertNewAcceptance("D");
    expect(newId).toBe(4);
    expect(acceptanceRow(3)).toBeUndefined();

    // The dangling historical edge is preserved untouched (still dangling).
    expect(acceptanceEdgeFromIds()).toEqual(["3"]);

    // The upgrade really appended migration 005 (acceptance-ref identity), and
    // in the integrated tree migration 006 (project-heads), FP02's
    // 007-renderer-document-registry, FP31's 008-cost-governance and FP14's
    // 011-evidence-cas.
    expect(LATEST_SCHEMA_VERSION).toBe(27);
  });

  it("(to) a dangling acceptance-edge to id is never reallocated by a later INSERT", () => {
    connection = openLegacy("legacy-dangling-to");
    insertAcceptanceEntity(connection, 1, "A");
    insertAcceptanceEntity(connection, 2, "B");
    insertAcceptanceEntity(connection, 3, "C");
    // Synthetic raw edge: only the to-endpoint is an acceptance_ref, so only the
    // to-branch of the seed query can protect it.
    insertEdge(connection, "acceptance", "shot", SHOT_ID, "acceptance_ref", "3");
    connection.db.prepare("DELETE FROM acceptance_refs WHERE id = 3").run();
    expect(acceptanceEdgeToIds()).toEqual(["3"]);

    runMigrations(connection);

    expect(acceptanceSeed(connection)).toBe(3);
    const newId = insertNewAcceptance("D");
    expect(newId).toBe(4);
    expect(acceptanceRow(3)).toBeUndefined();
    expect(acceptanceEdgeToIds()).toEqual(["3"]);
  });

  it("(filter) a non-acceptance edge carrying acceptance_ref numeric ids does not inflate the seed", () => {
    connection = openLegacy("legacy-non-acceptance");
    insertAcceptanceEntity(connection, 1, "A");
    insertAcceptanceEntity(connection, 2, "B");
    // Other id spaces: `data` edges whose endpoint happens to be acceptance_ref-kind.
    insertEdge(connection, "data", "acceptance_ref", "500", "shot", SHOT_ID);
    insertEdge(connection, "data", "shot", SHOT_ID, "acceptance_ref", "600");

    runMigrations(connection);

    // The round-3 unfiltered query would have seeded 600 here; the scoped R4
    // query ignores non-acceptance edge kinds, so the seed is just the real
    // acceptance_refs high-water mark (2) and the next entity is id 3.
    expect(acceptanceSeed(connection)).toBe(2);
    expect(insertNewAcceptance("C")).toBe(3);
  });

  it("(range) the seed takes the max across repeated acceptance edges on both endpoints", () => {
    connection = openLegacy("legacy-range");
    insertAcceptanceEntity(connection, 1, "A");
    insertAcceptanceEntity(connection, 2, "B");
    insertEdge(connection, "acceptance", "acceptance_ref", "5", "shot", SHOT_ID);
    insertEdge(connection, "acceptance", "acceptance_ref", "7", "shot", SHOT_ID);
    insertEdge(connection, "acceptance", "shot", SHOT_ID, "acceptance_ref", "7"); // repeated id
    insertEdge(connection, "acceptance", "shot", SHOT_ID, "acceptance_ref", "6"); // to-only
    insertEdge(connection, "acceptance", "acceptance_ref", "not-a-number", "shot", SHOT_ID);

    runMigrations(connection);

    // Max over {5, 7, 7, 6} ignoring the non-numeric endpoint.
    expect(acceptanceSeed(connection)).toBe(7);
    expect(insertNewAcceptance("C")).toBe(8);
    expect(acceptanceRow(5)).toBeUndefined();
    expect(acceptanceRow(7)).toBeUndefined();
  });

  it("(empty) an empty acceptance table with no acceptance edges starts at 0", () => {
    connection = openLegacy("legacy-empty");

    runMigrations(connection);

    expect(acceptanceSeed(connection)).toBe(0);
    expect(insertNewAcceptance("A")).toBe(1);
  });

  it("a fresh database never reuses an acceptance_refs id after a delete", () => {
    connection = openProjectStore(storePath("fresh-monotonic"));
    runMigrations(connection);

    connection.db
      .prepare(
        "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
      )
      .run(PROJECT_ID, "0.1", "{}", 1);
    connection.db
      .prepare(
        "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, 0, 0, 1)",
      )
      .run(SHOT_ID, PROJECT_ID);
    const insert = connection.db.prepare(
      "INSERT INTO acceptance_refs (shot_id, spec_id, params_json) VALUES (?, ?, NULL)",
    );
    insert.run(SHOT_ID, "A");
    insert.run(SHOT_ID, "B");
    const third = insert.run(SHOT_ID, "C");
    const thirdId = Number(third.lastInsertRowid);
    connection.db.prepare("DELETE FROM acceptance_refs WHERE id = ?").run(thirdId);

    const afterDelete = insert.run(SHOT_ID, "D");
    expect(Number(afterDelete.lastInsertRowid)).not.toBe(thirdId);
    expect(LATEST_SCHEMA_VERSION).toBe(27);
  });

  it("a pre-existing surviving mispoint is preserved, not fabricated (residual OPEN)", () => {
    connection = openLegacy("legacy-mispoint");
    insertAcceptanceEntity(connection, 1, "A");
    insertAcceptanceEntity(connection, 2, "B");
    insertAcceptanceEntity(connection, 3, "C");
    insertEdge(connection, "acceptance", "acceptance_ref", "3", "shot", SHOT_ID);
    connection.db.prepare("DELETE FROM acceptance_refs WHERE id = 3").run();

    // Simulate the pre-fix A -> B substitution: the freed id 3 is reallocated to
    // "B2" BEFORE the upgrade, so the historical edge now points at "B2".
    insertAcceptanceEntity(connection, 3, "B2");
    expect(acceptanceRow(3)?.spec_id).toBe("B2");

    runMigrations(connection);

    // The migration must not rewrite the surviving row nor the edge: no guessing.
    expect(acceptanceRow(3)?.spec_id).toBe("B2");
    expect(acceptanceEdgeFromIds()).toEqual(["3"]);
  });
});
