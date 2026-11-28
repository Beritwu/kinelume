// FP15-FIX-01-review-image-production — result-shape and selection unit tests
// (no Chrome/kinocut). Covers §10 item 6 (text-only client) and the §6 item 3
// composition rule (outcome text FIRST, then metadata/images or one typed error
// block; a non-fatal failure never sets isError).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createEvidenceStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  openProjectStore,
  runMigrations,
  type EvidenceStore,
  type ProjectStoreConnection,
  type RendererDocumentValidator,
} from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  selectContactSheetGrid,
  selectReviewFrameIndexes,
} from "../../src/composition/export-review-images.js";
import { toolResultWithReviewImages } from "../../src/server/jsonrpc.js";
import {
  createReviewImageDeliverer,
  REVIEW_IMAGE_LIMITS,
  type McpContentBlock,
} from "../../src/server/review-image.js";

const PROJECT = "proj-fp15-fix-01-shape";
const REVISION = "rev-fp15-fix-01";
const SHOT = "shot-fp15-fix-01";
const ACCEPT_ALL: RendererDocumentValidator = () => {};

function pngBytes(width: number, height: number): Uint8Array {
  const buffer = Buffer.alloc(24, 0x22);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return new Uint8Array(buffer);
}

let tempDir: string;
let connection: ProjectStoreConnection;
let store: EvidenceStore;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "fp15-fix-01-shape-"));
  const casRoot = join(tempDir, "cas");
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT, "0.1", JSON.stringify({ width: 1280, height: 720, fps: 30, durationInFrames: 240 }), 1);
  connection.db
    .prepare(
      "INSERT INTO project_revisions (revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
        "VALUES (?, ?, NULL, ?, ?)",
    )
    .run(REVISION, PROJECT, "{}", "2026-10-19T00:00:00.000Z");
  connection.db
    .prepare("INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)")
    .run(SHOT, PROJECT, 0, 0, 8);
  const registry = createRendererDocumentRegistry();
  registry.register({ rendererId: "remotion", kind: "remotion-composition", versions: ["0.1.0"], validate: ACCEPT_ALL });
  createRendererDocumentStore(connection, casRoot, registry).putRendererDocument({
    projectId: PROJECT,
    rendererId: "remotion",
    kind: "remotion-composition",
    version: "0.1.0",
    bytes: Buffer.from('{"composition":"shape-doc"}', "utf8"),
    trustedSource: "host-authoring-seam",
  });
  store = createEvidenceStore(connection, casRoot);
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    /* already closed */
  }
  rmSync(tempDir, { recursive: true, force: true });
});

function executedDocumentRef(): string {
  const row = connection.db
    .prepare("SELECT content_hash FROM renderer_document_admissions LIMIT 1")
    .get() as unknown as { content_hash: string };
  return row.content_hash;
}

describe("FP15-FIX-01 review-image result shape", () => {
  it("§10 item 6: a text-only client gets the outcome text plus the degraded metadata, no image and no error", async () => {
    const ref = store.putEvidence({
      projectId: PROJECT,
      kind: "contact-sheet",
      bytes: pngBytes(80, 60),
      binding: { revisionId: REVISION, frameIndex: 0, executedDocumentRef: executedDocumentRef(), shotId: SHOT },
      referenceEligible: true,
    }).ref;
    const deliverer = createReviewImageDeliverer({
      connection,
      evidenceStore: store,
      clientSupportsImages: false,
    });
    const outcome = {
      isError: false,
      tool: "render",
      operation: "renderTarget",
      result: {
        ok: true,
        reviewImages: {
          projectId: PROJECT,
          images: [
            { observationId: "obs", revisionId: REVISION, frameIndex: 0, evidenceRef: ref, sha256: ref, mime: "image/png" },
          ],
        },
      },
    };
    const content = await deliverer.contentFor(outcome);
    const composed = toolResultWithReviewImages(outcome, false, content) as {
      content: readonly McpContentBlock[];
      isError?: true;
    };
    expect(composed.isError).toBeUndefined();
    expect(composed.content).toHaveLength(2);
    expect(composed.content[0]?.type).toBe("text");
    const outcomeText = composed.content[0]?.type === "text" ? composed.content[0].text : "";
    expect(JSON.parse(outcomeText)).toMatchObject({ tool: "render", isError: false });
    const metadata = composed.content[1];
    expect(metadata?.type).toBe("text");
    expect(JSON.parse(metadata?.type === "text" ? metadata.text : "{}")).toMatchObject({
      degraded: true,
      images: [{ sha256: ref }],
    });
    expect(composed.content.some((block) => block.type === "image")).toBe(false);
  });

  it("§6 item 3: a delivery failure keeps the outcome text and adds one typed error block without isError", async () => {
    const ref = store.putEvidence({
      projectId: PROJECT,
      kind: "strip",
      bytes: pngBytes(64, 48),
      binding: { revisionId: REVISION, frameIndex: 0, executedDocumentRef: executedDocumentRef(), shotId: SHOT },
      referenceEligible: true,
    }).ref;
    const deliverer = createReviewImageDeliverer({ connection, evidenceStore: store });
    const outcome = {
      isError: false,
      tool: "render",
      operation: "renderTarget",
      result: {
        ok: true,
        reviewImages: {
          projectId: PROJECT,
          images: [
            {
              observationId: "obs",
              revisionId: REVISION,
              frameIndex: 0,
              evidenceRef: ref,
              sha256: `sha256:${"0".repeat(64)}`,
              mime: "image/png",
            },
          ],
        },
      },
    };
    const content = await deliverer.contentFor(outcome);
    const composed = toolResultWithReviewImages(outcome, false, content) as {
      content: readonly McpContentBlock[];
      isError?: true;
    };
    expect(composed.isError).toBeUndefined();
    expect(composed.content).toHaveLength(2);
    expect(composed.content.some((block) => block.type === "image")).toBe(false);
    const errorBlock = composed.content[1];
    expect(JSON.parse(errorBlock?.type === "text" ? errorBlock.text : "{}")).toMatchObject({
      isError: true,
      code: "TRANSPORT_HASH_MISMATCH",
    });
  });

  it("§6 item 3: an outcome without an envelope stays the exact single-text-block result", async () => {
    const deliverer = createReviewImageDeliverer({ connection, evidenceStore: store });
    const outcome = { isError: false, tool: "list_shots", operation: "listShots", result: { shots: [] } };
    const content = await deliverer.contentFor(outcome);
    expect(content).toBeNull();
    const composed = toolResultWithReviewImages(outcome, false, content) as {
      content: readonly McpContentBlock[];
    };
    expect(composed.content).toHaveLength(1);
    expect(composed.content[0]?.type).toBe("text");
    expect((composed.content[0] as { text: string }).text).toBe(JSON.stringify(outcome));
  });

  it("the export producer's index/grid selection stays inside the FP15 caps", () => {
    const indexes = selectReviewFrameIndexes(8, 1280, 720);
    expect(indexes[0]).toBe(0);
    expect(indexes[indexes.length - 1]).toBe(7);
    const stripWidth = indexes.length * 1280 + (indexes.length - 1) * 2;
    expect(stripWidth).toBeLessThanOrEqual(REVIEW_IMAGE_LIMITS.maxDimensionPx);
    expect(indexes.length * 1280 * 720 * 4).toBeLessThanOrEqual(REVIEW_IMAGE_LIMITS.maxImageBytes);

    const grid = selectContactSheetGrid(indexes.length, 1280);
    expect(grid.cols).toBeLessThanOrEqual(3);
    expect(grid.rows * grid.cols).toBeGreaterThanOrEqual(indexes.length);

    const many = selectReviewFrameIndexes(240, 320, 240);
    expect(many.length).toBeGreaterThan(3);
    expect(new Set(many).size).toBe(many.length);
  });
});
