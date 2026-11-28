// N02-06 Project Command API — tests.
//
// Covers node document §10 (Tests Required) and §11 (Acceptance Criteria).
// Proof category for this state-owning node is Code + Test + State
// (PROOF_PROTOCOL.md §3): the persisted table state is asserted alongside the
// returned documents.
//
// The file lives under `packages/core/test/` as node §7 allows; the frozen root
// vitest.config.ts discovers `packages/*/test/**/*.test.ts`.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { ValidateFunction } from "ajv";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AcceptanceRefSchema,
  AssetSchema,
  CapabilityInvocationSchema,
  EasingSchema,
  EscapeHatchSchema,
  ProjectSchema,
  RendererBindingSchema,
  ShotSchema,
} from "@motion/protocol";
import {
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getEdgesFrom,
  getEdgesTo,
  getRevision,
  listRevisionHistory,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import * as projectStoreExports from "@motion/project-store";

import {
  CommandValidationError,
  createProjectCommandApi,
  createSerializeLock,
  type CreateShotInput,
  type ProjectCommandApi,
} from "../src/index.js";

const PROJECT_ID = "proj-1";
const SHOT_ID = "shot-1";
const ASSET_HASH = `sha256:${"a".repeat(64)}`;
const DOC_REF = `sha256:${"b".repeat(64)}`;

const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };

const ajv = new Ajv2020({ allErrors: true, strict: false });
for (const schema of [
  ProjectSchema,
  AssetSchema,
  ShotSchema,
  RendererBindingSchema,
  CapabilityInvocationSchema,
  EasingSchema,
  AcceptanceRefSchema,
  EscapeHatchSchema,
]) {
  ajv.addSchema(schema as Record<string, unknown>);
}

function validatorFor(id: string): ValidateFunction {
  const validate = ajv.getSchema(id);
  if (!validate) {
    throw new Error(`no validator for ${id}`);
  }
  return validate;
}

const validateProject = validatorFor(
  "https://motion.local/protocol/schema/project.schema.json",
);
const validateShot = validatorFor("https://motion.local/protocol/schema/shot.schema.json");

let tempDir: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;

function countRows(conn: ProjectStoreConnection, table: string): number {
  const row = conn.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as unknown as {
    n: number;
  };
  return row.n;
}

async function seedProject(withAsset: boolean): Promise<void> {
  await api.createProject({
    id: PROJECT_ID,
    composition: COMPOSITION,
    seed: 42,
    ...(withAsset
      ? { assets: [{ id: ASSET_HASH, kind: "image", uri: "file:///asset.png" }] }
      : {}),
  });
}

function validShotInput(overrides: Partial<CreateShotInput> = {}): CreateShotInput {
  return {
    projectId: PROJECT_ID,
    id: SHOT_ID,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: ASSET_HASH } },
    acceptance: [{ specId: "deterministic" }],
    ...overrides,
  };
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-n02-06-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  api = createProjectCommandApi(connection);
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("N02-06 createProject", () => {
  it("§11.1: records the project, its first revision and the initial asset edge", async () => {
    const project = await api.createProject({
      id: PROJECT_ID,
      composition: COMPOSITION,
      seed: 42,
      assets: [{ id: ASSET_HASH, kind: "image", uri: "file:///asset.png" }],
    });

    expect(validateProject(project), JSON.stringify(validateProject.errors)).toBe(true);
    expect(project.shots).toEqual([]);

    expect(countRows(connection, "projects")).toBe(1);
    expect(countRows(connection, "assets")).toBe(1);
    expect(countRows(connection, "cas_assets")).toBe(1);

    const history = listRevisionHistory(connection, PROJECT_ID);
    expect(history).toHaveLength(1);
    expect(history[0]?.parentRevisionId).toBeNull();

    const assetEdges = getEdgesFrom(connection, "asset", ASSET_HASH);
    expect(assetEdges).toHaveLength(1);
    expect(assetEdges[0]).toMatchObject({
      edgeKind: "data",
      toNodeKind: "composition",
      toNodeId: PROJECT_ID,
    });
  });

  it("§11.2 / §6.3: a schema-invalid input throws and leaves no partial rows", async () => {
    await expect(
      api.createProject({
        id: PROJECT_ID,
        composition: { width: 1920, height: 1080, fps: 30, durationInFrames: 0 },
        seed: 42,
      }),
    ).rejects.toBeInstanceOf(CommandValidationError);

    expect(countRows(connection, "projects")).toBe(0);
    expect(countRows(connection, "project_revisions")).toBe(0);
  });
});

describe("N02-06 createShot", () => {
  it("§10: validates nested RendererBinding/Capability/EscapeHatch/Acceptance and records edges", async () => {
    await seedProject(true);

    // FP50 (ACR-FACTORY-FP50-001 §6 item 3): an escapeHatch ref must be an
    // admitted document for the owning project with a matching rendererId, so
    // admit the bytes through the real store and use the returned ref.
    const registry = createRendererDocumentRegistry();
    registry.register({
      rendererId: "remotion",
      kind: "remotion-composition",
      versions: ["1"],
      validate: () => undefined,
    });
    const store = createRendererDocumentStore(connection, join(tempDir, "cas"), registry);
    mkdirSync(join(tempDir, "cas"), { recursive: true });
    const admitted = store.putRendererDocument({
      projectId: PROJECT_ID,
      rendererId: "remotion",
      kind: "remotion-composition",
      version: "1",
      bytes: new TextEncoder().encode("escape-hatch-document"),
      trustedSource: "commands-unit-test",
    });

    const shot = await api.createShot(
      validShotInput({
        capability: [{ capabilityId: "transition", version: "0.1", params: { kind: "fade" } }],
        escapeHatch: { rendererId: "remotion", documentRef: admitted.ref },
      }),
    );
    expect(validateShot(shot), JSON.stringify(validateShot.errors)).toBe(true);
    expect(countRows(connection, "shots")).toBe(1);
    expect(countRows(connection, "renderer_bindings")).toBe(1);
    expect(countRows(connection, "capability_invocations")).toBe(1);
    expect(countRows(connection, "escape_hatches")).toBe(1);
    expect(countRows(connection, "acceptance_refs")).toBe(1);

    const acceptanceEdges = getEdgesTo(connection, "shot", SHOT_ID);
    expect(acceptanceEdges.some((edge) => edge.edgeKind === "acceptance")).toBe(true);

    const assetEdges = getEdgesFrom(connection, "asset", ASSET_HASH);
    expect(assetEdges.some((edge) => edge.toNodeKind === "shot" && edge.toNodeId === SHOT_ID)).toBe(
      true,
    );
  });

  it("§11.2: a shot missing a required nested field throws and leaves no shot row", async () => {
    await seedProject(false);

    const invalid = {
      projectId: PROJECT_ID,
      id: SHOT_ID,
      order: 0,
      time: { startFrame: 0, durationInFrames: 90 },
      acceptance: [],
    } as unknown as CreateShotInput;

    await expect(api.createShot(invalid)).rejects.toBeInstanceOf(CommandValidationError);
    expect(countRows(connection, "shots")).toBe(0);
    expect(countRows(connection, "renderer_bindings")).toBe(0);
  });
});

describe("N02-06 updateShot", () => {
  it("§11.3: updates an allowed field without creating a revision", async () => {
    await seedProject(false);
    await api.createShot(
      validShotInput({
        renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: DOC_REF } },
      }),
    );

    const revisionsBefore = listRevisionHistory(connection, PROJECT_ID).length;

    const updated = await api.updateShot({
      shotId: SHOT_ID,
      patch: { order: 3, time: { startFrame: 10, durationInFrames: 40 } },
    });

    expect(validateShot(updated), JSON.stringify(validateShot.errors)).toBe(true);
    expect(updated.order).toBe(3);
    expect(updated.time).toEqual({ startFrame: 10, durationInFrames: 40 });

    const row = connection.db
      .prepare("SELECT order_index, start_frame, duration_frames FROM shots WHERE id = ?")
      .get(SHOT_ID) as unknown as {
      order_index: number;
      start_frame: number;
      duration_frames: number;
    };
    expect(row).toMatchObject({ order_index: 3, start_frame: 10, duration_frames: 40 });

    expect(listRevisionHistory(connection, PROJECT_ID).length).toBe(revisionsBefore);
  });

  it("§6: rejects immutable / unknown patch keys without writing", async () => {
    await seedProject(false);
    await api.createShot(
      validShotInput({
        renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: DOC_REF } },
      }),
    );

    await expect(api.updateShot({ shotId: SHOT_ID, patch: { id: "other" } })).rejects.toBeInstanceOf(
      CommandValidationError,
    );
    await expect(
      api.updateShot({ shotId: SHOT_ID, patch: { bogus: 1 } as never }),
    ).rejects.toBeInstanceOf(CommandValidationError);

    const row = connection.db
      .prepare("SELECT order_index FROM shots WHERE id = ?")
      .get(SHOT_ID) as unknown as { order_index: number };
    expect(row.order_index).toBe(0);
  });
});

describe("N02-06 commitRevision", () => {
  it("§11.4: appends a revision whose parent is the previous tip, readable via getRevision", async () => {
    await seedProject(true);
    await api.createShot(validShotInput());

    const first = listRevisionHistory(connection, PROJECT_ID);
    expect(first).toHaveLength(1);
    const firstId = first[0]?.revisionId;
    expect(firstId).toBeDefined();

    await api.updateShot({ shotId: SHOT_ID, patch: { order: 2 } });

    const committed = await api.commitRevision({ projectId: PROJECT_ID });
    expect(committed.parentRevisionId).toBe(firstId);
    expect(validateProject(committed.snapshot), JSON.stringify(validateProject.errors)).toBe(true);

    expect(listRevisionHistory(connection, PROJECT_ID)).toHaveLength(2);
    const readBack = getRevision(connection, committed.revisionId);
    expect(readBack).toEqual(committed);
  });
});

describe("N02-06 single-writer serialization", () => {
  it("§10: runExclusive never interleaves two tasks", async () => {
    const lock = createSerializeLock();
    const events: string[] = [];

    const task = (name: string): Promise<void> =>
      lock.runExclusive(async () => {
        events.push(`${name}:start`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        events.push(`${name}:end`);
      });

    await Promise.all([task("A"), task("B"), task("C")]);

    expect(events).toEqual(["A:start", "A:end", "B:start", "B:end", "C:start", "C:end"]);
  });

  it("§11.5: concurrently fired commands produce consistent, non-interleaved state", async () => {
    await seedProject(false);

    const total = 8;
    const inputs: CreateShotInput[] = [];
    for (let index = 0; index < total; index += 1) {
      inputs.push(
        validShotInput({
          id: `shot-${index}`,
          order: index,
          renderer: { rendererId: "remotion", document: { kind: "remotion-composition", ref: DOC_REF } },
        }),
      );
    }

    const shots = await Promise.all(inputs.map((input) => api.createShot(input)));

    expect(shots).toHaveLength(total);
    expect(countRows(connection, "shots")).toBe(total);
    expect(countRows(connection, "renderer_bindings")).toBe(total);
    expect(listRevisionHistory(connection, PROJECT_ID)).toHaveLength(1);

    const orders = connection.db
      .prepare("SELECT DISTINCT order_index FROM shots ORDER BY order_index")
      .all() as unknown as { order_index: number }[];
    expect(orders).toHaveLength(total);
  });
});

describe("N02-06 package boundary", () => {
  it("§11.6: project-store exports no raw connection object or raw SQL escape hatch", () => {
    const rawHandleName = /^(db|database|connection|conn|handle|raw|getDb|getConnection|getRawDb)$/i;
    const exportedNames = Object.keys(projectStoreExports);
    expect(exportedNames.length).toBeGreaterThan(0);

    for (const name of exportedNames) {
      expect(name).not.toMatch(rawHandleName);
    }
    for (const [name, value] of Object.entries(projectStoreExports)) {
      expect(name).not.toMatch(rawHandleName);
      if (typeof value === "object" && value !== null) {
        // No exported singleton may expose the underlying SQLite handle...
        expect(Object.prototype.hasOwnProperty.call(value, "db")).toBe(false);
        // ...nor expose the raw driver's statement factory directly.
        const maybeHandle = value as { prepare?: unknown };
        expect(typeof maybeHandle.prepare).not.toBe("function");
        // No exported value may be a live DatabaseSync instance.
        expect((value as object).constructor?.name).not.toBe("DatabaseSync");
      }
    }

    // The only way to obtain a handle is the guarded factory (which opens,
    // version-checks and PRAGMA-configures the connection, then returns the
    // frozen N02-02 handle type).
    expect(typeof projectStoreExports.openProjectStore).toBe("function");
  });
});
