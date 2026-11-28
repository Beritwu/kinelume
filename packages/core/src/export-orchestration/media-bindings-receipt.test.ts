// FP29-derivative-license-binding — the receipt carries the Shot↔media bindings
// (ACR-FACTORY-FP29-001 §6 item 6; node document §10 acceptance "binding survives
// restart and appears in the receipt").
//
// Real SQLite store + a real ingested media asset in CAS. `readExportReceipt`
// reconstructs the walk; the bindings are read from the append-only
// `shot_media_bindings` table with the asset's declared license/attribution and
// the materialized-copy hash kept distinct from the declaration.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  bindShotMedia,
  ingestAsset,
  openProjectStore,
  recordEdge,
  runMigrations,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readExportReceipt } from "./index.js";

const PROJECT_ID = "proj-fp29-receipt";
const SHOT_ID = "shot-1";
const REVISION_ID = `sha256:${"1".repeat(64)}`;
const AT = "2026-02-02T00:00:00.000Z";

let tempDir: string;
let casRoot: string;
let connection: ProjectStoreConnection;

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

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp29-receipt-"));
  casRoot = join(tempDir, "cas");
  connection = openProjectStore(join(tempDir, "main.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT_ID, "0.1", "{}", 1);
  connection.db
    .prepare(
      "INSERT INTO project_revisions " +
        "(revision_id, project_id, parent_revision_id, snapshot_json, created_at, audio_document_ref) " +
        "VALUES (?, ?, NULL, ?, ?, NULL)",
    )
    .run(REVISION_ID, PROJECT_ID, "{}", AT);
  connection.db
    .prepare(
      "INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)",
    )
    .run(SHOT_ID, PROJECT_ID, 0, 0, 30);
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    // already closed
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("readExportReceipt — mediaBindings", () => {
  it("lists every bound asset with its interval, license/attribution and materialized hash", () => {
    const source = join(tempDir, "frame.png");
    writeFileSync(source, png(16, 16));
    const ref = ingestAsset(
      connection,
      casRoot,
      {
        projectId: PROJECT_ID,
        source,
        declaredKind: "image",
        license: "cc-by-4.0",
        attribution: "Example, 2026",
      },
      { allowedSourceRoots: [tempDir] },
    ).ref;

    bindShotMedia(connection, {
      projectId: PROJECT_ID,
      shotId: SHOT_ID,
      revisionId: REVISION_ID,
      assetRef: ref,
      interval: { startFrame: 2, durationInFrames: 8 },
      mediaDurationInFrames: 30,
      createdAt: AT,
    });

    // The executed walk: shot -> render_job -> composition -> final_artifact.
    for (const [fromKind, fromId, toKind, toId] of [
      ["shot", SHOT_ID, "render_job", "rj-1"],
      ["render_job", "rj-1", "composition", "comp-1"],
      ["composition", "comp-1", "final_artifact", "final-1"],
    ] as const) {
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: fromKind,
        fromNodeId: fromId,
        toNodeKind: toKind,
        toNodeId: toId,
        revisionId: REVISION_ID,
        recordedAt: AT,
      });
    }

    const trace = readExportReceipt(connection, "final-1");
    expect(trace.mediaBindings).toHaveLength(1);
    const binding = trace.mediaBindings[0];
    expect(binding?.shotId).toBe(SHOT_ID);
    expect(binding?.assetRef).toBe(ref);
    expect(binding?.interval).toEqual({ startFrame: 2, durationInFrames: 8 });
    expect(binding?.license).toBe("cc-by-4.0");
    expect(binding?.attribution).toBe("Example, 2026");
    // The verified copy hashes back to the declared content address.
    expect(binding?.materializedHash).toBe(ref);
  });

  it("reports no media binding when the Shot binds no media", () => {
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "shot",
      fromNodeId: SHOT_ID,
      toNodeKind: "render_job",
      toNodeId: "rj-1",
      revisionId: REVISION_ID,
      recordedAt: AT,
    });
    recordEdge(connection, {
      edgeKind: "data",
      fromNodeKind: "render_job",
      fromNodeId: "rj-1",
      toNodeKind: "final_artifact",
      toNodeId: "final-1",
      revisionId: REVISION_ID,
      recordedAt: AT,
    });
    const trace = readExportReceipt(connection, "final-1");
    expect(trace.mediaBindings).toEqual([]);
  });
});
