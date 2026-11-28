// FP50-command-layer-fixes §10.6 — `escapeHatch` document admission (B4a).
//
// `updateShot` refuses a renderer rebind to an unadmitted document with
// `RendererDocumentError`; before this fix `patch.escapeHatch` (and
// `createShot`'s `escapeHatch`) was validated only against its schema and
// stored, so a model could park a dangling document reference. These tests run
// the REAL command API over a REAL SQLite store and a REAL file CAS.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  RendererDocumentError,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
  type RendererDocumentStore,
} from "@motion/project-store";

import { createProjectCommandApi, type ProjectCommandApi } from "../../src/index.js";

const PROJECT_ID = "proj-fp50-escape";
const OTHER_PROJECT = "proj-fp50-escape-other";
const SHOT_ID = `${PROJECT_ID}:shot-1`;
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };
const RENDERER_ID = "remotion";
const DOCUMENT_KIND = "remotion-composition";
const DOCUMENT_VERSION = "1";
const UNADMITTED_REF = `sha256:${"a".repeat(64)}`;

let tempDir: string;
let casRoot: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;
let store: RendererDocumentStore;

function countRows(table: string): number {
  const row = connection.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as unknown as {
    n: number;
  };
  return row.n;
}

function admit(projectId: string, rendererId: string, kind: string, bytes: string): string {
  return store.putRendererDocument({
    projectId,
    rendererId,
    kind,
    version: DOCUMENT_VERSION,
    bytes: new TextEncoder().encode(bytes),
    trustedSource: "host-authoring-seam",
  }).ref;
}

async function seedShot(): Promise<void> {
  await api.createShot({
    projectId: PROJECT_ID,
    id: SHOT_ID,
    order: 0,
    time: { startFrame: 0, durationInFrames: 30 },
    renderer: {
      rendererId: RENDERER_ID,
      document: { kind: DOCUMENT_KIND, ref: `sha256:${"d".repeat(64)}` },
    },
    acceptance: [],
  });
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp50-escape-"));
  casRoot = join(tempDir, "cas");
  mkdirSync(casRoot, { recursive: true });
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);

  const registry = createRendererDocumentRegistry();
  registry.register({
    rendererId: RENDERER_ID,
    kind: DOCUMENT_KIND,
    versions: [DOCUMENT_VERSION],
    validate: () => undefined,
  });
  registry.register({
    rendererId: "other-renderer",
    kind: "other-kind",
    versions: [DOCUMENT_VERSION],
    validate: () => undefined,
  });
  store = createRendererDocumentStore(connection, casRoot, registry);

  api = createProjectCommandApi(connection);
  await api.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 7 });
  await api.createProject({ id: OTHER_PROJECT, composition: COMPOSITION, seed: 7 });
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP50 §10.6 escapeHatch admission (B4a)", () => {
  it("refuses an unadmitted escapeHatch at createShot and writes nothing", async () => {
    await expect(
      api.createShot({
        projectId: PROJECT_ID,
        id: `${PROJECT_ID}:shot-x`,
        order: 0,
        time: { startFrame: 0, durationInFrames: 30 },
        renderer: { rendererId: RENDERER_ID, document: { kind: DOCUMENT_KIND, ref: UNADMITTED_REF } },
        acceptance: [],
        escapeHatch: { rendererId: RENDERER_ID, documentRef: UNADMITTED_REF },
      }),
    ).rejects.toMatchObject({ name: "RendererDocumentError", code: "legacy-document" });
    expect(countRows("shots")).toBe(0);
    expect(countRows("escape_hatches")).toBe(0);
  });

  it("refuses an unadmitted escapeHatch patch and stores nothing", async () => {
    await seedShot();
    await expect(
      api.updateShot({
        shotId: SHOT_ID,
        patch: { escapeHatch: { rendererId: RENDERER_ID, documentRef: UNADMITTED_REF } },
      }),
    ).rejects.toMatchObject({ name: "RendererDocumentError", code: "legacy-document" });
    expect(countRows("escape_hatches")).toBe(0);
  });

  it("refuses a ref admitted only for another project (wrong-project)", async () => {
    await seedShot();
    const ref = admit(OTHER_PROJECT, RENDERER_ID, DOCUMENT_KIND, "other-project-bytes");
    await expect(
      api.updateShot({ shotId: SHOT_ID, patch: { escapeHatch: { rendererId: RENDERER_ID, documentRef: ref } } }),
    ).rejects.toMatchObject({ name: "RendererDocumentError", code: "wrong-project" });
    expect(countRows("escape_hatches")).toBe(0);
  });

  it("refuses a ref admitted for the project under a different rendererId (wrong-kind-or-version)", async () => {
    await seedShot();
    const ref = admit(PROJECT_ID, "other-renderer", "other-kind", "other-renderer-bytes");
    await expect(
      api.updateShot({ shotId: SHOT_ID, patch: { escapeHatch: { rendererId: RENDERER_ID, documentRef: ref } } }),
    ).rejects.toMatchObject({ name: "RendererDocumentError", code: "wrong-kind-or-version" });
    expect(countRows("escape_hatches")).toBe(0);
  });

  it("stores a ref admitted for the owning project whose rendererId matches", async () => {
    await seedShot();
    const ref = admit(PROJECT_ID, RENDERER_ID, DOCUMENT_KIND, "admitted-bytes");
    const updated = await api.updateShot({
      shotId: SHOT_ID,
      patch: { escapeHatch: { rendererId: RENDERER_ID, documentRef: ref } },
    });
    expect(updated.escapeHatch).toEqual({ rendererId: RENDERER_ID, documentRef: ref });
    expect(countRows("escape_hatches")).toBe(1);
  });

  it("does not re-check a legacy escape hatch on an unrelated patch", async () => {
    await seedShot();
    connection.db
      .prepare("INSERT INTO escape_hatches (shot_id, renderer_id, document_ref) VALUES (?, ?, ?)")
      .run(SHOT_ID, RENDERER_ID, UNADMITTED_REF);
    const updated = await api.updateShot({ shotId: SHOT_ID, patch: { order: 3 } });
    expect(updated.order).toBe(3);
    const row = connection.db
      .prepare("SELECT document_ref FROM escape_hatches WHERE shot_id = ?")
      .get(SHOT_ID) as unknown as { document_ref: string };
    expect(row.document_ref).toBe(UNADMITTED_REF);
  });

  it("refuses an unadmitted ref identically for a renderer rebind and an escapeHatch", async () => {
    await seedShot();
    const rebind = await api
      .updateShot({
        shotId: SHOT_ID,
        patch: {
          renderer: { rendererId: RENDERER_ID, document: { kind: DOCUMENT_KIND, ref: UNADMITTED_REF } },
        },
      })
      .catch((error: unknown) => error);
    const escape = await api
      .updateShot({
        shotId: SHOT_ID,
        patch: { escapeHatch: { rendererId: RENDERER_ID, documentRef: UNADMITTED_REF } },
      })
      .catch((error: unknown) => error);
    expect(rebind).toBeInstanceOf(RendererDocumentError);
    expect(escape).toBeInstanceOf(RendererDocumentError);
    expect((escape as RendererDocumentError).code).toBe((rebind as RendererDocumentError).code);
  });

  it("refuses a read-only legacy renderer id in an escapeHatch", async () => {
    await seedShot();
    const ref = admit(PROJECT_ID, RENDERER_ID, DOCUMENT_KIND, "legacy-renderer-bytes");
    await expect(
      api.updateShot({ shotId: SHOT_ID, patch: { escapeHatch: { rendererId: "canvas", documentRef: ref } } }),
    ).rejects.toMatchObject({ name: "LegacyRendererWriteError" });
    expect(countRows("escape_hatches")).toBe(0);
  });
});
