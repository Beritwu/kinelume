// AF-N02-06-002 (N02-06-FIX-02) — an explicit `null` in an `updateShot` patch is
// illegal per `shot.schema.json` and must be rejected before any write.
//
// The pre-fix `updateShot` merged patch fields with `??`, so an explicit `null`
// was treated as "absent" and silently replaced by the current value. The merged
// document was therefore legal, schema validation passed, and the
// `input.patch.acceptance !== undefined` guard fired for `null` — replacing the
// Shot's current acceptance links and recording fresh provenance edges from an
// input the schema calls illegal (node N02-06 §6.3/§9: illegal input must throw
// before writing any table, with zero partial write).
//
// Reproduction on the real Command API: `createProjectCommandApi` + `createShot`
// / `updateShot`, inspected through the N02-05 read primitive `getEdgesTo`.
//
// On BASE these tests fail: the command resolves instead of throwing and the
// acceptance rows/edges change. They pass once explicit `null` reaches
// `shot.schema.json` (only `undefined` applies the current-value default).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getEdgesTo,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";

import {
  CommandValidationError,
  createProjectCommandApi,
  type ProjectCommandApi,
  type UpdateShotInput,
} from "../src/index.js";

const PROJECT_ID = "proj-null-patch";
const SHOT_ID = "shot-null-patch";
const DOC_REF = `sha256:${"b".repeat(64)}`;
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };

let tempDir: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;

function countRows(table: string): number {
  const row = connection.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as unknown as {
    n: number;
  };
  return row.n;
}

function acceptanceEdgeCount(): number {
  return getEdgesTo(connection, "shot", SHOT_ID).filter((edge) => edge.edgeKind === "acceptance")
    .length;
}

function storedOrder(): number {
  const row = connection.db
    .prepare("SELECT order_index FROM shots WHERE id = ?")
    .get(SHOT_ID) as unknown as { order_index: number };
  return row.order_index;
}

function nullPatch(patch: Record<string, unknown>): UpdateShotInput {
  return { shotId: SHOT_ID, patch } as unknown as UpdateShotInput;
}

async function seedShot(): Promise<void> {
  await api.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 42 });
  await api.createShot({
    projectId: PROJECT_ID,
    id: SHOT_ID,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: DOC_REF } },
    acceptance: [{ specId: "A" }],
  });
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-06-null-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
  await seedShot();
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("AF-N02-06-002 updateShot explicit null patch", () => {
  it("rejects { order: null, acceptance: null } and leaves rows/edges unchanged", async () => {
    const before = {
      acceptanceRefs: countRows("acceptance_refs"),
      acceptanceLinks: countRows("shot_acceptance_refs"),
      edges: acceptanceEdgeCount(),
      order: storedOrder(),
    };
    expect(before.edges).toBe(1);

    await expect(
      api.updateShot(nullPatch({ order: null, acceptance: null })),
    ).rejects.toBeInstanceOf(CommandValidationError);

    expect(countRows("acceptance_refs")).toBe(before.acceptanceRefs);
    expect(countRows("shot_acceptance_refs")).toBe(before.acceptanceLinks);
    expect(acceptanceEdgeCount()).toBe(before.edges);
    expect(storedOrder()).toBe(before.order);
  });

  it("rejects an explicit null on the required order field alone (zero write)", async () => {
    await expect(api.updateShot(nullPatch({ order: null }))).rejects.toBeInstanceOf(
      CommandValidationError,
    );
    expect(storedOrder()).toBe(0);
  });

  it("rejects an explicit null on acceptance alone (zero entity/edge write)", async () => {
    const refsBefore = countRows("acceptance_refs");
    await expect(api.updateShot(nullPatch({ acceptance: null }))).rejects.toBeInstanceOf(
      CommandValidationError,
    );
    expect(countRows("acceptance_refs")).toBe(refsBefore);
    expect(acceptanceEdgeCount()).toBe(1);
  });

  it("still treats an omitted (undefined) patch field as 'keep current value'", async () => {
    const updated = await api.updateShot({ shotId: SHOT_ID, patch: { order: 5 } });
    expect(updated.order).toBe(5);
    expect(updated.acceptance).toEqual([{ specId: "A" }]);
    expect(storedOrder()).toBe(5);
    expect(acceptanceEdgeCount()).toBe(1);
  });
});
