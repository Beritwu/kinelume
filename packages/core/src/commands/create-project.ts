// N02-06 `createProject` — node document §6 command table.
//
// Validates the input as a `project.schema.json` document, persists the Project
// (+ its Assets), creates the first revision via N02-03's `insertRevision`, and
// registers the initial asset provenance edges via N02-05's `recordEdge`.
//
// Edge semantics note: the frozen N02-05 node-kind set has no "project" kind, so
// the closest expressible form of the node's "asset→project 级别的登记" is a
// `data` edge `asset → composition`, using the project id as the composition
// node id (the composed project). Recorded in the Construction Record.
import type { ProjectStoreConnection, ProjectSnapshot } from "@motion/project-store";
import {
  CAS_CATEGORIES,
  computeCasPath,
  insertRevision,
  recordEdge,
} from "@motion/project-store";

import { CommandValidationError } from "./errors.js";
import { formatIssues, projectSchemaIssues } from "./schema-validation.js";
import type { SerializeLock } from "../serialize-lock.js";
import type { CreateProjectInput, ProjectEntity } from "./types.js";

export async function createProjectCommand(
  connection: ProjectStoreConnection,
  lock: SerializeLock,
  input: CreateProjectInput,
): Promise<ProjectEntity> {
  const project: ProjectEntity = {
    schemaVersion: "0.1",
    id: input.id,
    composition: input.composition,
    seed: input.seed,
    assets: input.assets ?? [],
    shots: [],
  };

  // §6.3: validate before writing anything, so a rejected input leaves no rows.
  const issues = projectSchemaIssues(project);
  if (issues.length > 0) {
    throw new CommandValidationError("createProject", formatIssues(issues));
  }

  return lock.runExclusive(() => {
    connection.db.exec("BEGIN");
    try {
      connection.db
        .prepare(
          "INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)",
        )
        .run(project.id, project.schemaVersion, JSON.stringify(project.composition), project.seed);

      const registeredAt = new Date().toISOString();
      for (const asset of project.assets) {
        connection.db
          .prepare(
            "INSERT INTO assets (id, project_id, kind, uri, meta_json) VALUES (?, ?, ?, ?, ?)",
          )
          .run(
            asset.id,
            project.id,
            asset.kind,
            asset.uri ?? null,
            asset.meta !== undefined ? JSON.stringify(asset.meta) : null,
          );
        // Register the CAS-lite metadata row so N02-05 can reference this asset
        // as a provenance endpoint. Bytes remain in the FS (AI-10); only the
        // frozen path convention + metadata are stored here.
        connection.db
          .prepare(
            "INSERT OR IGNORE INTO cas_assets " +
              "(content_hash, kind, fs_relative_path, registered_at) VALUES (?, ?, ?, ?)",
          )
          .run(asset.id, asset.kind, computeCasPath(asset.id, CAS_CATEGORIES.assets), registeredAt);
      }

      // The first revision must exist before the provenance edges (FK).
      const revision = insertRevision(connection, {
        projectId: project.id,
        snapshot: project as unknown as ProjectSnapshot,
      });

      for (const asset of project.assets) {
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "asset",
          fromNodeId: asset.id,
          toNodeKind: "composition",
          toNodeId: project.id,
          revisionId: revision.revisionId,
        });
      }

      connection.db.exec("COMMIT");
      return project;
    } catch (error) {
      connection.db.exec("ROLLBACK");
      throw error;
    }
  });
}
