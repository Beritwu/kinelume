// AF-N02-06-001 (R4) — a legal `updateShot` must not destroy acceptance-ref
// identity, and must never let a replacement reuse a historical id.
//
// Round-4 carries the round-3 Command-API reproduction unchanged; the R4 fix
// narrows the legacy high-water reservation (see the project-store
// acceptance-ref-identity.test.ts for that coverage).
//
// Reproduction on the real Command API: `createProjectCommandApi` + `createShot`
// / `updateShot`, inspected through the N02-05 read primitive `getEdgesTo`.
//
//   (a) clearing `acceptance: []` must leave the historical acceptance edge
//       resolvable (the entity is append-only history, not deleted).
//   (b) replacing A with B must give B a fresh id; the historical edge must keep
//       resolving to spec "A" instead of being silently re-pointed at "B".
//
// Before the fix both fail: `acceptance_refs.id` is a plain `INTEGER PRIMARY KEY`
// and `updateShot` did DELETE-then-INSERT, so ids were freed for reuse.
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

import { createProjectCommandApi, type ProjectCommandApi } from "../src/index.js";

const PROJECT_ID = "proj-acceptance-history";
const SHOT_ID = "shot-acceptance-history";
const ASSET_HASH = `sha256:${"a".repeat(64)}`;
const DOC_REF = `sha256:${"b".repeat(64)}`;
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };

let tempDir: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;

function specIdOf(id: string): string | undefined {
  const row = connection.db
    .prepare("SELECT spec_id FROM acceptance_refs WHERE CAST(id AS TEXT) = ?")
    .get(id) as unknown as { spec_id: string } | undefined;
  return row?.spec_id;
}

function acceptanceEdgeFromIds(): string[] {
  return getEdgesTo(connection, "shot", SHOT_ID)
    .filter((edge) => edge.edgeKind === "acceptance")
    .map((edge) => edge.fromNodeId);
}

async function seedShot(specIds: readonly string[]): Promise<void> {
  await api.createShot({
    projectId: PROJECT_ID,
    id: SHOT_ID,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: DOC_REF } },
    acceptance: specIds.map((specId) => ({ specId })),
  });
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-06-r3-core-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
  await api.createProject({
    id: PROJECT_ID,
    composition: COMPOSITION,
    seed: 42,
    assets: [{ id: ASSET_HASH, kind: "image", uri: "file:///asset.png" }],
  });
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("AF-N02-06-001 R4 updateShot acceptance identity", () => {
  it("(a) clearing acceptance keeps the historical acceptance edge resolvable", async () => {
    await seedShot(["A"]);
    const historicalRefId = acceptanceEdgeFromIds()[0];
    expect(historicalRefId).toBeDefined();
    expect(specIdOf(historicalRefId as string)).toBe("A");

    const updated = await api.updateShot({ shotId: SHOT_ID, patch: { acceptance: [] } });
    expect(updated.acceptance).toEqual([]);

    // The historical entity still exists and the append-only edge still resolves.
    expect(specIdOf(historicalRefId as string)).toBe("A");
    expect(acceptanceEdgeFromIds()).toContain(historicalRefId);
  });

  it("(b) replacing A with B gives B a distinct id; the historical edge stays A", async () => {
    await seedShot(["A"]);
    const historicalRefId = acceptanceEdgeFromIds()[0] as string;
    expect(specIdOf(historicalRefId)).toBe("A");

    const updated = await api.updateShot({
      shotId: SHOT_ID,
      patch: { acceptance: [{ specId: "B" }] },
    });
    expect(updated.acceptance).toEqual([{ specId: "B" }]);

    // A's identity is untouched; B is a distinct, freshly allocated entity.
    expect(specIdOf(historicalRefId)).toBe("A");
    const ids = acceptanceEdgeFromIds();
    expect(ids).toContain(historicalRefId);
    const newId = ids.find((id) => id !== historicalRefId);
    expect(newId).toBeDefined();
    expect(newId).not.toBe(historicalRefId);
    expect(specIdOf(newId as string)).toBe("B");
  });
});
