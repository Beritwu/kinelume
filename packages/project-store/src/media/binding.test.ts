// FP29-derivative-license-binding — Shot↔media binding tests
// (ACR-FACTORY-FP29-001 §6 item 5; node document §10).
//
// Real SQLite(WAL) + a real ingested media file in CAS. Proves: a binding is
// durable (survives a close/reopen) and read back with its interval and the
// asset's declared license/attribution; an interval is validated against the
// real measured media duration (out-of-range refused, unmeasured refused); a
// cross-project or unadmitted asset and an unknown shot each fail closed; and
// the `data` edge `asset -> shot` lineage is recorded.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  MediaBindingError,
  bindShotMedia,
  getShotBindingEdges,
  ingestAsset,
  listShotMediaBindings,
  openProjectStore,
  runMigrations,
  type ProjectStoreConnection,
} from "../index.js";

let tempDir: string;
let casRoot: string;
let sourceDir: string;
let connection: ProjectStoreConnection;
let dbPath: string;

const PROJECT_A = "project-a";
const PROJECT_B = "project-b";

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(8 + 4 + 4 + 4 + 4 + 4 + 12);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(8, 13, false);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 33);
  return bytes;
}

function seedProject(id: string): void {
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(id, "0.1", "{}", 42);
}

function seedRevision(projectId: string, revisionId: string): void {
  connection.db
    .prepare(
      "INSERT INTO project_revisions " +
        "(revision_id, project_id, parent_revision_id, snapshot_json, created_at, audio_document_ref) " +
        "VALUES (?, ?, NULL, ?, ?, NULL)",
    )
    .run(revisionId, projectId, "{}", "2026-01-01T00:00:00.000Z");
}

function seedShot(projectId: string, shotId: string): void {
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
    )
    .run(shotId, projectId, 0, 0, 30);
}

function ingest(projectId: string, name: string, license?: string): string {
  const path = join(sourceDir, name);
  writeFileSync(path, png(16, 16));
  return ingestAsset(
    connection,
    casRoot,
    { projectId, source: path, declaredKind: "image", ...(license !== undefined ? { license } : {}) },
    { allowedSourceRoots: [sourceDir] },
  ).ref;
}

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof MediaBindingError) return error.code;
    throw error;
  }
  throw new Error("expected MediaBindingError");
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp29-binding-"));
  casRoot = join(tempDir, "cas");
  sourceDir = join(tempDir, "sources");
  dbPath = join(tempDir, "main.sqlite");
  mkdirSync(sourceDir);
  connection = openProjectStore(dbPath);
  runMigrations(connection);
  seedProject(PROJECT_A);
  seedProject(PROJECT_B);
  seedRevision(PROJECT_A, "sha256:" + "1".repeat(64));
  seedRevision(PROJECT_B, "sha256:" + "2".repeat(64));
  seedShot(PROJECT_A, "shot-a");
  seedShot(PROJECT_B, "shot-b");
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    // already closed
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("bindShotMedia (durable, project-scoped)", () => {
  it("binds an admitted asset, records the lineage edge, and survives a reopen", () => {
    const ref = ingest(PROJECT_A, "frame.png", "cc-by-4.0");
    const binding = bindShotMedia(connection, {
      projectId: PROJECT_A,
      shotId: "shot-a",
      revisionId: "sha256:" + "1".repeat(64),
      assetRef: ref,
      createdAt: "2026-02-02T00:00:00.000Z",
    });
    expect(binding.assetRef).toBe(ref);
    expect(binding.interval).toBeNull();
    expect(binding.license).toBe("cc-by-4.0");

    const edges = getShotBindingEdges(connection, "shot-a");
    expect(edges).toHaveLength(1);
    expect(edges[0]?.fromNodeKind).toBe("asset");
    expect(edges[0]?.fromNodeId).toBe(ref);

    // Durability: close and reopen the same database file.
    connection.close();
    connection = openProjectStore(dbPath);
    runMigrations(connection);
    const readBack = listShotMediaBindings(connection, "shot-a", { projectId: PROJECT_A });
    expect(readBack).toHaveLength(1);
    expect(readBack[0]?.assetRef).toBe(ref);
    expect(readBack[0]?.license).toBe("cc-by-4.0");
  });

  it("persists a frame interval validated against the measured media duration", () => {
    const ref = ingest(PROJECT_A, "clip.png");
    const binding = bindShotMedia(connection, {
      projectId: PROJECT_A,
      shotId: "shot-a",
      revisionId: "sha256:" + "1".repeat(64),
      assetRef: ref,
      interval: { startFrame: 10, durationInFrames: 20 },
      mediaDurationInFrames: 30,
    });
    expect(binding.interval).toEqual({ startFrame: 10, durationInFrames: 20 });
    expect(listShotMediaBindings(connection, "shot-a", { projectId: PROJECT_A })).toHaveLength(1);
  });
});

describe("bindShotMedia fail-closed negatives", () => {
  it("refuses an interval beyond the measured media duration and stores nothing", () => {
    const ref = ingest(PROJECT_A, "clip.png");
    expect(
      codeOf(() =>
        bindShotMedia(connection, {
          projectId: PROJECT_A,
          shotId: "shot-a",
          revisionId: "sha256:" + "1".repeat(64),
          assetRef: ref,
          interval: { startFrame: 25, durationInFrames: 10 },
          mediaDurationInFrames: 30,
        }),
      ),
    ).toBe("BINDING_INTERVAL_OUT_OF_RANGE");
    expect(listShotMediaBindings(connection, "shot-a", { projectId: PROJECT_A })).toHaveLength(0);
    expect(getShotBindingEdges(connection, "shot-a")).toHaveLength(0);
  });

  it("refuses an interval with no measured duration to validate against", () => {
    const ref = ingest(PROJECT_A, "clip.png");
    expect(
      codeOf(() =>
        bindShotMedia(connection, {
          projectId: PROJECT_A,
          shotId: "shot-a",
          revisionId: "sha256:" + "1".repeat(64),
          assetRef: ref,
          interval: { startFrame: 0, durationInFrames: 1 },
        }),
      ),
    ).toBe("BINDING_DURATION_UNMEASURED");
  });

  it("refuses an asset admitted for another project", () => {
    const ref = ingest(PROJECT_B, "other.png", "cc0-1.0");
    expect(
      codeOf(() =>
        bindShotMedia(connection, {
          projectId: PROJECT_A,
          shotId: "shot-a",
          revisionId: "sha256:" + "1".repeat(64),
          assetRef: ref,
        }),
      ),
    ).toBe("BINDING_NOT_ADMITTED");
  });

  it("refuses a ref that was never admitted", () => {
    expect(
      codeOf(() =>
        bindShotMedia(connection, {
          projectId: PROJECT_A,
          shotId: "shot-a",
          revisionId: "sha256:" + "1".repeat(64),
          assetRef: "sha256:" + "f".repeat(64),
        }),
      ),
    ).toBe("BINDING_NOT_ADMITTED");
  });

  it("refuses an unknown shot", () => {
    const ref = ingest(PROJECT_A, "frame.png");
    expect(
      codeOf(() =>
        bindShotMedia(connection, {
          projectId: PROJECT_A,
          shotId: "no-such-shot",
          revisionId: "sha256:" + "1".repeat(64),
          assetRef: ref,
        }),
      ),
    ).toBe("BINDING_SHOT_NOT_FOUND");
  });

  it("refuses a malformed interval", () => {
    const ref = ingest(PROJECT_A, "frame.png");
    expect(
      codeOf(() =>
        bindShotMedia(connection, {
          projectId: PROJECT_A,
          shotId: "shot-a",
          revisionId: "sha256:" + "1".repeat(64),
          assetRef: ref,
          interval: { startFrame: 0, durationInFrames: 0 },
          mediaDurationInFrames: 30,
        }),
      ),
    ).toBe("BINDING_INVALID_INPUT");
  });
});
