// FP15-multimodal-review-image-transport — real stdio MCP round-trip test.
//
// Drives the ONE JSON-RPC dispatcher through the real stdio transport
// (`serveStdioJsonRpc`) over a `PassThrough` pipe and asserts that an image
// content block crosses the protocol with the sha256 and binding of the stored
// evidence. The model call that would consume the block is FP47 and is deferred
// (no DeepSeek key); this test proves the TRANSPORT, not the model call.
//
// The facade is a deterministic double so a tool outcome can carry the bounded
// review-image envelope (no tool is added by FP15). The evidence store is real
// (real SQLite + CAS); the caps are the UNVERIFIED placeholder table.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentFacade } from "@motion/core/agent-facade";
import {
  computeContentHash,
  createEvidenceStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  openProjectStore,
  runMigrations,
  type EvidenceStore,
  type ProjectStoreConnection,
  type RendererDocumentValidator,
} from "@motion/project-store";

import { JsonRpcDispatcher } from "./jsonrpc.js";
import { createReviewImageDeliverer, REVIEW_IMAGE_LIMITS } from "./review-image.js";
import { serveStdioJsonRpc } from "./stdio.js";

const PROJECT = "proj-fp15-stdio";
const REVISION = "rev-stdio";
const SHOT = "shot-stdio";
const RENDERER_ID = "remotion";
const DOCUMENT_KIND = "remotion-composition";
const DOCUMENT_VERSION = "0.1.0";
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
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp15-stdio-"));
  const casRoot = join(tempDir, "cas");
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(PROJECT, "0.1", "{}", 1);
  connection.db
    .prepare(
      "INSERT INTO project_revisions (revision_id, project_id, parent_revision_id, snapshot_json, created_at) " +
        "VALUES (?, ?, NULL, ?, ?)",
    )
    .run(REVISION, PROJECT, "{}", "2026-10-16T00:00:00.000Z");
  connection.db
    .prepare("INSERT INTO shots (id, project_id, order_index, start_frame, duration_frames) VALUES (?, ?, ?, ?, ?)")
    .run(SHOT, PROJECT, 0, 0, 90);
  const registry = createRendererDocumentRegistry();
  registry.register({ rendererId: RENDERER_ID, kind: DOCUMENT_KIND, versions: [DOCUMENT_VERSION], validate: ACCEPT_ALL });
  const documents = createRendererDocumentStore(connection, casRoot, registry);
  documents.putRendererDocument({
    projectId: PROJECT,
    rendererId: RENDERER_ID,
    kind: DOCUMENT_KIND,
    version: DOCUMENT_VERSION,
    bytes: Buffer.from('{"composition":"stdio-doc"}', "utf8"),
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

/** A deterministic facade double whose `list_shots` carries a review-image envelope. */
function facadeReturning(envelope: unknown): AgentFacade {
  return {
    readSessionHead: () => REVISION,
    listShots: async () => envelope,
  } as unknown as AgentFacade;
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting for a stdio frame");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("FP15 real stdio MCP round trip", () => {
  it("§10: an in-bounds image block crosses the stdio protocol with the stored evidence's sha256 and binding", async () => {
    const executedDoc = connection.db
      .prepare("SELECT content_hash FROM renderer_document_admissions LIMIT 1")
      .get() as unknown as { content_hash: string };
    const evidenceRef = store.putEvidence({
      projectId: PROJECT,
      kind: "contact-sheet",
      bytes: pngBytes(80, 60),
      binding: { revisionId: REVISION, frameIndex: 7, executedDocumentRef: executedDoc.content_hash, shotId: SHOT },
      referenceEligible: true,
    }).ref;

    const deliverer = createReviewImageDeliverer({ connection, evidenceStore: store, limits: REVIEW_IMAGE_LIMITS });
    const dispatcher = new JsonRpcDispatcher({
      facade: facadeReturning({
        reviewImages: {
          projectId: PROJECT,
          images: [
            { observationId: "obs-stdio", revisionId: REVISION, frameIndex: 7, evidenceRef, sha256: evidenceRef, mime: "image/png" },
          ],
        },
      }),
      contextForCall: () => ({ projectId: PROJECT, headRevisionId: REVISION }),
      serverInfo: { name: "@motion/mcp-server", version: "test" },
      reviewImages: deliverer,
    });

    const input = new PassThrough();
    const output = new PassThrough();
    const frames: string[] = [];
    let buffer = "";
    output.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\n");
      while (index !== -1) {
        frames.push(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
      }
    });
    const server = serveStdioJsonRpc({ dispatcher, input, output });

    const send = async (payload: unknown): Promise<Record<string, unknown>> => {
      const before = frames.length;
      input.write(`${JSON.stringify(payload)}\n`);
      await waitFor(() => frames.length > before);
      return JSON.parse(frames[before]!) as Record<string, unknown>;
    };

    try {
      const initialized = await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
      expect(initialized["result"]).toBeDefined();

      const listed = await send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      expect((listed["result"] as { tools: unknown[] }).tools).toHaveLength(9);

      const called = await send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "list_shots", arguments: {} },
      });

      const result = called["result"] as {
        content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
        structuredContent?: unknown;
      };
      expect(result.structuredContent).toBeUndefined();
      const imageBlock = result.content.find((block) => block.type === "image");
      expect(imageBlock).toBeDefined();
      if (imageBlock?.type !== "image") throw new Error("no image block crossed the protocol");
      expect(imageBlock.mimeType).toBe("image/png");
      const decoded = Buffer.from(imageBlock.data ?? "", "base64");
      expect(computeContentHash(new Uint8Array(decoded))).toBe(evidenceRef);

      // FP15-FIX-01 §6 item 3: the outcome text block stays FIRST; the FP15
      // metadata block follows it, then the image blocks.
      const textBlocks = result.content.filter((block) => block.type === "text");
      expect(textBlocks.length).toBe(2);
      const outcomeBlock = textBlocks[0]!;
      expect(JSON.parse(outcomeBlock.text ?? "{}")).toMatchObject({ tool: "list_shots" });
      const metadataBlock = textBlocks[1]!;
      const metadata = JSON.parse(metadataBlock?.text ?? "{}") as {
        images: Array<{ observationId: string; revisionId: string; frameIndex: number; sha256: string }>;
      };
      expect(metadata.images[0]).toMatchObject({
        observationId: "obs-stdio",
        revisionId: REVISION,
        frameIndex: 7,
        sha256: evidenceRef,
      });
    } finally {
      server.stop();
    }
  });
});
