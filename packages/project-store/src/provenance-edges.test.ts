// N02-05 provenance-edge recording — tests.
//
// Covers node document §10 (Tests Required) and §11 (Acceptance Criteria).
// Proof category for a project-store/state node is Code + Test + State
// (PROOF_PROTOCOL.md §3): the provenance_edges schema is asserted here.
//
// The per-node test file lives under `src/` (not the `test/` directory named in
// node §7) because the frozen root `vitest.config.ts` discovers only
// `packages/*/src/**/*.test.ts` (N01-03). Recorded as a deviation in §14.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LATEST_SCHEMA_VERSION,
  ProvenanceEdgeValidationError,
  getEdgesFrom,
  getEdgesTo,
  openProjectStore,
  recordEdge,
  runMigrations,
  traceLineage,
  type ProjectStoreConnection,
} from "./index.js";
import * as provenanceModule from "./provenance.js";

const PROJECT_ID = "proj-1";
const REVISION_ID = "rev-1";
const SHOT_ID = "shot-1";
const ASSET_HASH = `sha256:${"a".repeat(64)}`;
const ACCEPTANCE_REF_ID = 7;
const RECORDED_AT = "2026-01-01T00:00:00.000Z";

let tempDir: string;

function storePath(name: string): string {
  return join(tempDir, `${name}.sqlite`);
}

/** Opens a migrated store and seeds the FK targets the known kinds reference. */
function openSeededStore(name: string): ProjectStoreConnection {
  const connection = openProjectStore(storePath(name));
  runMigrations(connection);

  connection.db
    .prepare(
      "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
    )
    .run(PROJECT_ID, "0.1", "{}", 42);
  connection.db
    .prepare(
      "INSERT INTO project_revisions " +
        "(revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
        "VALUES (?, ?, NULL, ?, ?)",
    )
    .run(REVISION_ID, PROJECT_ID, "{}", RECORDED_AT);
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) " +
        "VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 90);
  connection.db
    .prepare(
      "INSERT INTO cas_assets (content_hash, kind, fs_relative_path, registered_at) " +
        "VALUES (?, ?, ?, ?)",
    )
    .run(ASSET_HASH, "image", "assets/aa/asset.png", RECORDED_AT);
  connection.db
    .prepare(
      "INSERT INTO acceptance_refs (id, shot_id, spec_id, params_json) VALUES (?, ?, ?, NULL)",
    )
    .run(ACCEPTANCE_REF_ID, SHOT_ID, "spec-1");

  return connection;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-05-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe("N02-05 provenance-edge recording", () => {
  it("§11.1 / §10: a data edge asset→shot is recorded and read back field-for-field by getEdgesTo", () => {
    const connection = openSeededStore("data-edge");
    try {
      const written = recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "asset",
        fromNodeId: ASSET_HASH,
        toNodeKind: "shot",
        toNodeId: SHOT_ID,
        revisionId: REVISION_ID,
        recordedAt: RECORDED_AT,
      });

      const incoming = getEdgesTo(connection, "shot", SHOT_ID);
      expect(incoming).toHaveLength(1);
      expect(incoming[0]).toEqual(written);
      expect(written).toEqual({
        id: written.id,
        edgeKind: "data",
        fromNodeKind: "asset",
        fromNodeId: ASSET_HASH,
        toNodeKind: "shot",
        toNodeId: SHOT_ID,
        recordedAt: RECORDED_AT,
        revisionId: REVISION_ID,
      });
      expect(getEdgesFrom(connection, "asset", ASSET_HASH)).toEqual([written]);
    } finally {
      connection.close();
    }
  });

  it("§11.1 / §10: getEdgesFrom/getEdgesTo return only edges matching the exact endpoint", () => {
    const connection = openSeededStore("endpoints");
    try {
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "asset",
        fromNodeId: ASSET_HASH,
        toNodeKind: "shot",
        toNodeId: SHOT_ID,
        revisionId: REVISION_ID,
      });
      expect(getEdgesTo(connection, "shot", "shot-other")).toEqual([]);
      expect(getEdgesFrom(connection, "shot", "shot-other")).toEqual([]);
      expect(getEdgesTo(connection, "asset", ASSET_HASH)).toEqual([]);
    } finally {
      connection.close();
    }
  });

  it("§11.2 / §10: an environment edge missing version information is rejected", () => {
    const connection = openSeededStore("env-missing");
    try {
      const missing = () =>
        recordEdge(connection, {
          edgeKind: "environment",
          fromNodeKind: "renderer_toolchain",
          fromNodeId: "canvas@0.4.1+node22",
          toNodeKind: "shot_artifact",
          toNodeId: "artifact-1",
          revisionId: REVISION_ID,
        });
      expect(missing).toThrow(ProvenanceEdgeValidationError);

      const empty = () =>
        recordEdge(connection, {
          edgeKind: "environment",
          fromNodeKind: "renderer_toolchain",
          fromNodeId: "canvas@0.4.1+node22",
          toNodeKind: "shot_artifact",
          toNodeId: "artifact-1",
          revisionId: REVISION_ID,
          rendererVersion: "0.4.1",
          toolchainVersion: "",
        });
      expect(empty).toThrow(ProvenanceEdgeValidationError);

      expect(getEdgesTo(connection, "shot_artifact", "artifact-1")).toEqual([]);
    } finally {
      connection.close();
    }
  });

  it("§11.2 / §10: an environment edge with both versions is accepted and the versions are read back", () => {
    const connection = openSeededStore("env-ok");
    try {
      const edge = recordEdge(connection, {
        edgeKind: "environment",
        fromNodeKind: "renderer_toolchain",
        fromNodeId: "canvas@0.4.1+node22",
        toNodeKind: "shot_artifact",
        toNodeId: "artifact-1",
        revisionId: REVISION_ID,
        rendererVersion: "0.4.1",
        toolchainVersion: "node22/chromium130",
      });
      expect(edge.rendererVersion).toBe("0.4.1");
      expect(edge.toolchainVersion).toBe("node22/chromium130");
      expect(getEdgesFrom(connection, "renderer_toolchain", "canvas@0.4.1+node22")).toEqual([edge]);
    } finally {
      connection.close();
    }
  });

  it("§11.2 / §8: the environment version requirement also holds for a raw INSERT bypassing recordEdge", () => {
    const connection = openSeededStore("env-db-check");
    try {
      expect(() =>
        connection.db
          .prepare(
            "INSERT INTO provenance_edges " +
              "(edge_kind, from_node_kind, from_node_id, to_node_kind, to_node_id, " +
              "recorded_at, revision_id) VALUES ('environment','renderer_toolchain','x','shot_artifact','y',?,?)",
          )
          .run(RECORDED_AT, REVISION_ID),
      ).toThrow();
    } finally {
      connection.close();
    }
  });

  it("§11.3 / §10: an acceptance edge whose acceptance_ref does not exist is rejected", () => {
    const connection = openSeededStore("acceptance-missing");
    try {
      expect(() =>
        recordEdge(connection, {
          edgeKind: "acceptance",
          fromNodeKind: "acceptance_ref",
          fromNodeId: "999",
          toNodeKind: "shot",
          toNodeId: SHOT_ID,
          revisionId: REVISION_ID,
        }),
      ).toThrow(ProvenanceEdgeValidationError);
      expect(getEdgesTo(connection, "shot", SHOT_ID)).toEqual([]);
    } finally {
      connection.close();
    }
  });

  it("§6.4 / §10: a valid acceptance_ref→shot edge is accepted", () => {
    const connection = openSeededStore("acceptance-ok");
    try {
      const edge = recordEdge(connection, {
        edgeKind: "acceptance",
        fromNodeKind: "acceptance_ref",
        fromNodeId: String(ACCEPTANCE_REF_ID),
        toNodeKind: "shot",
        toNodeId: SHOT_ID,
        revisionId: REVISION_ID,
      });
      expect(edge.edgeKind).toBe("acceptance");
      expect(getEdgesFrom(connection, "acceptance_ref", String(ACCEPTANCE_REF_ID))).toEqual([edge]);
    } finally {
      connection.close();
    }
  });

  it("§11.4 / §10: traceLineage walks asset→shot→render_job→shot_artifact upstream in traceable order", () => {
    const connection = openSeededStore("lineage");
    try {
      const edge1 = recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "asset",
        fromNodeId: ASSET_HASH,
        toNodeKind: "shot",
        toNodeId: SHOT_ID,
        revisionId: REVISION_ID,
      });
      const edge2 = recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "shot",
        fromNodeId: SHOT_ID,
        toNodeKind: "render_job",
        toNodeId: "job-1",
        revisionId: REVISION_ID,
      });
      const edge3 = recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "render_job",
        fromNodeId: "job-1",
        toNodeKind: "shot_artifact",
        toNodeId: "artifact-1",
        revisionId: REVISION_ID,
      });

      const lineage = traceLineage(connection, "shot_artifact", "artifact-1", "upstream");
      expect(lineage).toHaveLength(3);
      expect(lineage.map((edge) => edge.id)).toEqual([edge3.id, edge2.id, edge1.id]);
      // The walk can be followed all the way back to the source asset.
      expect(lineage.at(-1)?.fromNodeKind).toBe("asset");
      expect(lineage.at(-1)?.fromNodeId).toBe(ASSET_HASH);

      const downstream = traceLineage(connection, "asset", ASSET_HASH, "downstream");
      expect(downstream.map((edge) => edge.id)).toEqual([edge1.id, edge2.id, edge3.id]);
      expect(downstream.at(-1)?.toNodeKind).toBe("shot_artifact");
    } finally {
      connection.close();
    }
  });

  it("§9 / §10: traceLineage is cycle-safe on a cyclic edge chain", () => {
    const connection = openSeededStore("cycle");
    try {
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "shot",
        fromNodeId: SHOT_ID,
        toNodeKind: "render_job",
        toNodeId: "job-1",
        revisionId: REVISION_ID,
      });
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "render_job",
        fromNodeId: "job-1",
        toNodeKind: "shot",
        toNodeId: SHOT_ID,
        revisionId: REVISION_ID,
      });
      const lineage = traceLineage(connection, "shot", SHOT_ID, "downstream");
      expect(lineage).toHaveLength(2);
    } finally {
      connection.close();
    }
  });

  it("§11.5 / §8: the provenance surface exposes no propagation / rerender / invalidation function", () => {
    const forbidden = /(propagat|rerender|recompute|invalidat|dirty|needs)/i;
    const exported = Object.keys(provenanceModule);
    expect(exported.filter((name) => forbidden.test(name))).toEqual([]);
    // traceLineage returns plain edges; there is no derived decision field.
    const connection = openSeededStore("no-propagation");
    try {
      const result = traceLineage(connection, "shot", SHOT_ID, "upstream");
      expect(result).toEqual([]);
    } finally {
      connection.close();
    }
  });

  it("§11.6 / §10: after migration provenance_edges exists with the frozen columns and schema version 4", () => {
    const connection = openSeededStore("schema");
    try {
      const names = (
        connection.db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as unknown as Array<{ name: string }>
      ).map((row) => row.name);
      expect(names).toContain("provenance_edges");

      const columns = connection.db
        .prepare("PRAGMA table_info(provenance_edges)")
        .all() as unknown as Array<{ name: string; pk: number }>;
      const byName = new Map(columns.map((column) => [column.name, column]));
      for (const column of [
        "id",
        "edge_kind",
        "from_node_kind",
        "from_node_id",
        "to_node_kind",
        "to_node_id",
        "recorded_at",
        "revision_id",
        "renderer_version",
        "toolchain_version",
      ]) {
        expect(byName.has(column)).toBe(true);
      }
      expect(columns.filter((column) => column.pk === 1).map((column) => column.name)).toEqual([
        "id",
      ]);

      const versionRow = connection.db
        .prepare("SELECT MAX(version) AS version FROM schema_meta")
        .get() as unknown as { version: number };
      expect(versionRow.version).toBe(LATEST_SCHEMA_VERSION);
      // N02-06-FIX-01 appends 005-acceptance-ref-identity and ACR-001's line
      // appends 006-project-heads (Finding AF-N02-06-001; migration-005 fork
      // resolved by AGG-ACR-INTEGRATION-01, project-heads renumbered 005 -> 006).
      // FP02's ACR-FACTORY-FP02-001 appends 007-renderer-document-registry and
      // FP31 appends 008-cost-governance; FP14's ACR-FACTORY-FP14-001 appends
      // 011-evidence-cas (which rebuilds this table's CHECK to admit `evidence`).
      expect(LATEST_SCHEMA_VERSION).toBe(27);

      const ddl = connection.db
        .prepare("SELECT sql FROM sqlite_master WHERE name = 'provenance_edges'")
        .get() as unknown as { sql: string };
      expect(ddl.sql).not.toMatch(/\bBLOB\b/i);
    } finally {
      connection.close();
    }
  });

  it("§6.1 / §10: unknown shot / asset endpoints are rejected but opaque product kinds are accepted", () => {
    const connection = openSeededStore("opaque-kinds");
    try {
      expect(() =>
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "asset",
          fromNodeId: ASSET_HASH,
          toNodeKind: "shot",
          toNodeId: "shot-missing",
          revisionId: REVISION_ID,
        }),
      ).toThrow(ProvenanceEdgeValidationError);
      expect(() =>
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "asset",
          fromNodeId: `sha256:${"b".repeat(64)}`,
          toNodeKind: "shot",
          toNodeId: SHOT_ID,
          revisionId: REVISION_ID,
        }),
      ).toThrow(ProvenanceEdgeValidationError);

      // composition / final_artifact / render_job have no table yet: opaque ids
      // are legal by design (node §6.1).
      const edge = recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "composition",
        fromNodeId: "comp-1",
        toNodeKind: "final_artifact",
        toNodeId: "final-1",
        revisionId: REVISION_ID,
      });
      expect(edge.toNodeKind).toBe("final_artifact");
    } finally {
      connection.close();
    }
  });
});
