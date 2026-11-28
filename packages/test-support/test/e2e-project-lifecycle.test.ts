// N02-07 Project State end-to-end test harness — the N02 major-node lifecycle.
//
// Implements node document §6.2 and the §11 acceptance criteria: one test drives
// the full Completion Condition of N02-project-state/README.md, in the frozen
// order, exclusively through the N02-06 Command API (the single writer) and the
// N02-03/N02-05 read primitives:
//
//   1. create Project            -> ProjectSchema valid
//   2. add Shot                  -> ShotSchema valid + asset/acceptance edges
//   3. commit revision           -> new RevisionRecord
//   4. query history             -> [new, first], parent links correct
//   5. CAS reference integrity   -> sha256: format + registered row in cas_assets
//   6. provenance edge recording -> traceLineage reaches the asset edge
//
// The only direct SQLite access is a read-only `cas_assets` lookup for the State
// evidence required by PROOF_PROTOCOL.md §3; no canonical state is written
// outside the Command API (node §8).
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ProjectSchema, ShotSchema } from "@motion/protocol";
import {
  AcceptanceRefSchema,
  AssetSchema,
  CapabilityInvocationSchema,
  EasingSchema,
  EscapeHatchSchema,
  RendererBindingSchema,
} from "@motion/protocol";
import { createProjectCommandApi, type ProjectCommandApi } from "@motion/core";
import {
  CAS_CATEGORIES,
  CAS_HASH_PATTERN,
  computeCasPath,
  getEdgesTo,
  listRevisionHistory,
  traceLineage,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  FIXTURE_ASSET_HASH,
  buildMinimalProjectInput,
  buildMinimalShotInput,
  createTestDbConnection,
  disposeTestDbConnection,
} from "../src/index.js";

const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(ProjectSchema);
ajv.addSchema(ShotSchema);
ajv.addSchema(AssetSchema);
ajv.addSchema(RendererBindingSchema);
ajv.addSchema(CapabilityInvocationSchema);
ajv.addSchema(EasingSchema);
ajv.addSchema(AcceptanceRefSchema);
ajv.addSchema(EscapeHatchSchema);

function validatorFor(id: string): ValidateFunction {
  const validate = ajv.getSchema(id);
  if (!validate) {
    throw new Error(`no validator registered for ${id}`);
  }
  return validate;
}

const validateProject = validatorFor(
  "https://motion.local/protocol/schema/project.schema.json",
);
const validateShot = validatorFor("https://motion.local/protocol/schema/shot.schema.json");

let connection: ProjectStoreConnection;
let api: ProjectCommandApi;

beforeEach(() => {
  connection = createTestDbConnection();
  api = createProjectCommandApi(connection);
});

afterEach(() => {
  disposeTestDbConnection(connection);
});

describe("N02 end-to-end project lifecycle (Completion Condition)", () => {
  it("create → shot → revision → history → CAS integrity → provenance", async () => {
    // 1. Create — validate as a ProjectSchema document.
    const project = await api.createProject(buildMinimalProjectInput());
    expect(validateProject(project), JSON.stringify(validateProject.errors)).toBe(true);
    expect(project.shots).toEqual([]);

    // 2. Add Shot — validate, and assert both implied provenance edges.
    const shot = await api.createShot({
      projectId: project.id,
      ...buildMinimalShotInput(project.id),
    });
    expect(validateShot(shot), JSON.stringify(validateShot.errors)).toBe(true);

    const edgesIntoShot = getEdgesTo(connection, "shot", shot.id);
    expect(
      edgesIntoShot.some(
        (edge) => edge.edgeKind === "data" && edge.fromNodeKind === "asset",
      ),
    ).toBe(true);
    expect(edgesIntoShot.some((edge) => edge.edgeKind === "acceptance")).toBe(true);

    // 3. Commit revision — a new immutable RevisionRecord whose parent is the
    //    project's creation revision.
    const firstHistory = listRevisionHistory(connection, project.id);
    expect(firstHistory).toHaveLength(1);
    const firstRevisionId = firstHistory[0]?.revisionId;
    expect(firstRevisionId).toBeDefined();

    const committed = await api.commitRevision({ projectId: project.id });
    expect(committed).toBeInstanceOf(Object);
    expect(committed.projectId).toBe(project.id);
    expect(committed.parentRevisionId).toBe(firstRevisionId);
    expect(validateProject(committed.snapshot), JSON.stringify(validateProject.errors)).toBe(true);
    const committedShots = (committed.snapshot as { shots: unknown[] }).shots;
    expect(committedShots).toHaveLength(1);

    // 4. Query history — newest → oldest, with consistent parent links.
    const history = listRevisionHistory(connection, project.id);
    expect(history.map((record) => record.revisionId)).toEqual([
      committed.revisionId,
      firstRevisionId,
    ]);
    expect(history[0]?.parentRevisionId).toBe(firstRevisionId);
    expect(history[1]?.parentRevisionId).toBeNull();

    // 5. CAS reference integrity — every referenced handle is well formed, and
    //    registered references resolve to a cas_assets row (N02-04 table).
    const assetRef = shot.renderer.document.ref;
    expect(CAS_HASH_PATTERN.test(assetRef)).toBe(true);
    const registration = connection.db
      .prepare("SELECT content_hash, fs_relative_path FROM cas_assets WHERE content_hash = ?")
      .get(assetRef) as unknown as
      | { content_hash: string; fs_relative_path: string }
      | undefined;
    expect(registration?.content_hash).toBe(assetRef);
    expect(registration?.fs_relative_path).toBe(computeCasPath(assetRef, CAS_CATEGORIES.assets));

    // An unregistered but well-formed reference only needs format validity.
    const unregisteredRef = `sha256:${"c".repeat(64)}`;
    expect(CAS_HASH_PATTERN.test(unregisteredRef)).toBe(true);

    // 6. Provenance edge recording — an upstream walk from the Shot reaches the
    //    asset edge (and the acceptance edge).
    const lineage = traceLineage(connection, "shot", shot.id, "upstream");
    expect(
      lineage.some(
        (edge) =>
          edge.edgeKind === "data" &&
          edge.fromNodeKind === "asset" &&
          edge.fromNodeId === FIXTURE_ASSET_HASH,
      ),
    ).toBe(true);
    expect(lineage.some((edge) => edge.edgeKind === "acceptance")).toBe(true);
  });
});
