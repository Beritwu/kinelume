// FP15-FIX-01-review-image-production — real-stack §10 items 1, 2, 3, 4, 5.
//
// Drives the ZERO-ARGUMENT production MCP root as a REAL child process over
// stdio (the same command the README documents), so the server's STDOUT is
// observed directly: a successful `render` export must return the unchanged
// outcome plus bounded DERIVED review images, an ineligible/over-cap producer
// must never deliver an image, and every STDOUT byte must be JSON-RPC.
//
// Authority: docs/construction/VM-FACTORY-001/FP15-FIX-01-review-image-production.md
// §6 items 1/2/3, §10 items 1-5. Env-gated on REMOTION_E2E=1 (registered in
// REQUIRE_EVIDENCE under FP15-FIX-01); requires KINOCUT_BIN + a pinned Chrome.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeContentHash,
  createEvidenceStore,
  openProjectStore,
  runMigrations,
  type EvidenceStore,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createExportReviewImageStep, type ExportReviewImagesEnvelope } from "../../src/composition/export-review-images.js";
import { toolResultWithReviewImages } from "../../src/server/jsonrpc.js";
import {
  createReviewImageDeliverer,
  detectImageMime,
  readImageDimensions,
  REVIEW_IMAGE_LIMITS,
  type McpContentBlock,
  type McpImageToolResult,
} from "../../src/server/review-image.js";

const enabled = process.env["REMOTION_E2E"] === "1";
const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(here, "..", "..", "..", "..");

const SHOT_DURATION_FRAMES = 8;

function requireKinocutBin(): string {
  const bin = process.env["KINOCUT_BIN"]?.trim();
  if (bin === undefined || bin.length === 0 || !existsSync(bin)) {
    throw new Error("FP15-FIX-01 requires KINOCUT_BIN to point at the supported kinocut build.");
  }
  return bin;
}

interface JsonRpcResult {
  readonly content: readonly McpContentBlock[];
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
}

interface JsonRpcFrame {
  readonly jsonrpc?: string;
  readonly id?: number | string | null;
  readonly result?: JsonRpcResult;
  readonly error?: { readonly code: number; readonly message: string };
}

class StdioChild {
  public readonly lines: string[] = [];
  public readonly nonJsonLines: string[] = [];
  public stderr = "";
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<number, (frame: JsonRpcFrame) => void>();

  public constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.on("data", (chunk: Buffer) => this.onData(chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => {
      this.stderr += chunk.toString("utf8");
    });
  }

  public static start(dataDir: string): StdioChild {
    const child = spawn(
      process.execPath,
      [
        "--experimental-transform-types",
        "--import",
        "./e2e/repair-path/register-ts-loader.mjs",
        "apps/mcp-server/src/main.ts",
      ],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          MOTION_MCP_DATA_DIR: dataDir,
          MOTION_MCP_PROJECT_ID: "fp15-fix-01-real",
          KINOCUT_BIN: requireKinocutBin(),
          PUPPETEER_CACHE_DIR: process.env["PUPPETEER_CACHE_DIR"] ?? "D:/cache/puppeteer",
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    return new StdioChild(child);
  }

  private onData(text: string): void {
    this.buffer += text;
    let index = this.buffer.indexOf("\n");
    while (index !== -1) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      index = this.buffer.indexOf("\n");
      if (line.trim().length === 0) continue;
      this.lines.push(line);
      try {
        const frame = JSON.parse(line) as JsonRpcFrame;
        if (typeof frame.id === "number") {
          const resolve = this.pending.get(frame.id);
          if (resolve !== undefined) {
            this.pending.delete(frame.id);
            resolve(frame);
          }
        }
      } catch {
        this.nonJsonLines.push(line);
      }
    }
  }

  public request(method: string, params?: unknown): Promise<JsonRpcFrame> {
    const id = this.nextId;
    this.nextId += 1;
    const promise = new Promise<JsonRpcFrame>((resolveFrame) => this.pending.set(id, resolveFrame));
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return promise;
  }

  public async shutdown(): Promise<void> {
    await this.request("shutdown");
    this.child.stdin.end();
    await new Promise<void>((done) => this.child.once("exit", () => done()));
  }
}

function resultOf(frame: JsonRpcFrame): JsonRpcResult {
  if (frame.error !== undefined) {
    throw new Error(`JSON-RPC error ${frame.error.code}: ${frame.error.message}`);
  }
  if (frame.result === undefined) {
    throw new Error("JSON-RPC response carried no result");
  }
  return frame.result;
}

function toolOutcome(frame: JsonRpcFrame): { toolOutcome: Record<string, unknown>; result: JsonRpcResult } {
  const result = resultOf(frame);
  const outcomeBlock = result.content.filter((block) => block.type === "text")[0];
  const text = outcomeBlock?.type === "text" ? outcomeBlock.text : "{}";
  return { toolOutcome: JSON.parse(text) as Record<string, unknown>, result };
}

function imageBlocks(result: JsonRpcResult): readonly { data: string; mimeType: string }[] {
  return result.content.filter(
    (block): block is { type: "image"; data: string; mimeType: string } => block.type === "image",
  );
}

interface ParsedExportReceipt {
  readonly revisionId: string;
  readonly executedDocumentRef: string;
  readonly finalArtifact: { readonly contentHash: string; readonly path: string };
}

interface ParsedExportOutcome {
  readonly ok: boolean;
  readonly receipt: ParsedExportReceipt;
  readonly reviewImages?: ExportReviewImagesEnvelope;
}

function parsedExport(frame: JsonRpcFrame): {
  outcome: ParsedExportOutcome;
  result: JsonRpcResult;
  toolOutcome: Record<string, unknown>;
} {
  const parsed = toolOutcome(frame);
  return {
    outcome: parsed.toolOutcome["result"] as ParsedExportOutcome,
    result: parsed.result,
    toolOutcome: parsed.toolOutcome,
  };
}



describe.skipIf(!enabled)("FP15-FIX-01 real stdio production root", () => {
  let dataDir: string;
  let child: StdioChild;
  let connection: ProjectStoreConnection;
  let evidenceStore: EvidenceStore;
  let dbPath: string;
  let casRoot: string;
  let exportOutcome: Record<string, unknown>;
  let exportResult: JsonRpcResult;
  let shotId: string;
  let previewResult: JsonRpcResult;
  // R1 (FP15-FIX-01-AUDIT-001): the same-shot, new-revision double export.
  let firstRevisionId: string;
  let firstArtifactHash: string;
  let secondExportOutcome: ParsedExportOutcome;
  let secondExportResult: JsonRpcResult;
  // R1: a revised shot whose pixels actually change at a new revision.
  let revisedExportOutcome: ParsedExportOutcome;
  let revisedExportResult: JsonRpcResult;

  beforeAll(async () => {
    requireKinocutBin();
    dataDir = mkdtempSync(join(tmpdir(), "fp15-fix-01-real-"));
    dbPath = join(dataDir, "motion-mcp.sqlite");
    casRoot = join(dataDir, "cas");
    child = StdioChild.start(dataDir);

    const initialized = await child.request("initialize", {});
    expect(initialized.result).toBeDefined();
    const tools = await child.request("tools/list");
    expect((resultOf(tools) as unknown as { tools: unknown[] }).tools).toHaveLength(9);

    const created = await child.request("tools/call", {
      name: "create_shot",
      arguments: { durationFrames: SHOT_DURATION_FRAMES },
    });
    const createdOutcome = toolOutcome(created).toolOutcome as {
      result: { shot: { id: string } };
    };
    shotId = createdOutcome.result.shot.id;

    // §10 item 3: preview returns frame hashes only, no review envelope.
    const preview = await child.request("tools/call", {
      name: "render",
      arguments: { targetRef: `shot:${shotId}`, mode: "preview" },
    });
    const previewParsed = toolOutcome(preview);
    expect(imageBlocks(previewParsed.result)).toHaveLength(0);
    expect(previewParsed.result.structuredContent).toBeUndefined();
    const previewOutcome = previewParsed.toolOutcome["result"] as Record<string, unknown>;
    expect(previewOutcome["mode"]).toBe("preview");
    expect(previewOutcome["reviewImages"]).toBeUndefined();
    expect(previewOutcome["reference_eligible"]).toBe(false);
    previewResult = previewParsed.result;

    // §10 item 1: a real export returns the unchanged outcome plus review images.
    const exported = await child.request("tools/call", {
      name: "render",
      arguments: { targetRef: `shot:${shotId}`, mode: "export" },
    });
    const parsed = toolOutcome(exported);
    exportResult = parsed.result;
    exportOutcome = parsed.toolOutcome["result"] as Record<string, unknown>;
    firstRevisionId = (exportOutcome["receipt"] as ParsedExportReceipt).revisionId;
    firstArtifactHash = (exportOutcome["receipt"] as ParsedExportReceipt).finalArtifact.contentHash;

    // R1 (FP15-FIX-01-AUDIT-001): create a second shot to advance the project
    // head, then export the FIRST shot again. Its composition is unchanged, so
    // the DERIVED image bytes are identical while the receipt carries a new
    // revision. Before the R1 fix the second export delivered 0 images with a
    // non-fatal TRANSPORT_INVALID_REQUEST / conflicting-admission block.
    const control = await child.request("tools/call", {
      name: "create_shot",
      arguments: { durationFrames: SHOT_DURATION_FRAMES },
    });
    expect(toolOutcome(control).toolOutcome["isError"]).toBe(false);
    const second = parsedExport(
      await child.request("tools/call", {
        name: "render",
        arguments: { targetRef: `shot:${shotId}`, mode: "export" },
      }),
    );
    secondExportOutcome = second.outcome;
    secondExportResult = second.result;
    expect(secondExportOutcome.receipt.revisionId).not.toBe(firstRevisionId);
    expect(secondExportOutcome.receipt.finalArtifact.contentHash).toBe(firstArtifactHash);

    // R1: revise the shot with a real content layer (changed pixels), then
    // export it again. The new review images must bind to the new revision.
    const revised = await child.request("tools/call", {
      name: "update_shot",
      arguments: {
        shotId,
        patch: {
          capability: [
            {
              capabilityId: "content.code",
              version: "1",
              params: {
                width: 640,
                height: 360,
                source: "print('fp15-fix-01-r1')",
                language: "python",
              },
              time: { atFrame: 0, durationInFrames: SHOT_DURATION_FRAMES },
            },
          ],
        },
      },
    });
    expect(toolOutcome(revised).toolOutcome["isError"]).toBe(false);
    const changed = parsedExport(
      await child.request("tools/call", {
        name: "render",
        arguments: { targetRef: `shot:${shotId}`, mode: "export" },
      }),
    );
    revisedExportOutcome = changed.outcome;
    revisedExportResult = changed.result;
    expect(revisedExportOutcome.receipt.revisionId).not.toBe(secondExportOutcome.receipt.revisionId);
    expect(revisedExportOutcome.receipt.finalArtifact.contentHash).not.toBe(firstArtifactHash);

    await child.shutdown();

    connection = openProjectStore(dbPath);
    runMigrations(connection);
    evidenceStore = createEvidenceStore(connection, casRoot);
  }, 900_000);

  afterAll(() => {
    try {
      connection?.close();
    } catch {
      /* already closed */
    }
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("§10 item 2 (B4): every server STDOUT line parses as a JSON-RPC 2.0 message", () => {
    expect(
      child.nonJsonLines,
      `non-JSON STDOUT lines:\n${child.nonJsonLines.join("\n")}\n--- stderr ---\n${child.stderr}`,
    ).toEqual([]);
    for (const line of child.lines) {
      expect((JSON.parse(line) as JsonRpcFrame).jsonrpc).toBe("2.0");
    }
    expect(JSON.stringify(previewResult).length).toBeGreaterThan(0);
  });

  it("§10 item 1: the export result keeps the outcome text block and delivers capped DERIVED images bound to the receipt", () => {
    expect(exportResult.isError).toBeUndefined();
    expect(exportResult.structuredContent).toBeUndefined();

    const outcomeBlock = exportResult.content[0];
    expect(outcomeBlock?.type).toBe("text");
    const parsedOutcome = JSON.parse(outcomeBlock?.type === "text" ? outcomeBlock.text : "{}") as {
      isError: boolean;
      tool: string;
      result: {
        ok: boolean;
        receipt: {
          revisionId: string;
          executedDocumentRef: string;
          finalArtifact: { contentHash: string; path: string };
        };
        reviewImages?: ExportReviewImagesEnvelope;
      };
    };
    expect(parsedOutcome.isError).toBe(false);
    expect(parsedOutcome.result.ok).toBe(true);
    const envelope = parsedOutcome.result.reviewImages;
    expect(envelope).toBeDefined();
    expect(envelope?.error).toBeUndefined();
    const images = imageBlocks(exportResult);
    expect(images.length).toBeGreaterThanOrEqual(1);
    expect(envelope?.images.length).toBe(images.length);

    let totalBytes = 0;
    images.forEach((image, index) => {
      const bytes = new Uint8Array(Buffer.from(image.data, "base64"));
      totalBytes += bytes.byteLength;
      const mime = detectImageMime(bytes);
      expect(["image/png", "image/jpeg", "image/webp"]).toContain(mime);
      expect(image.mimeType).toBe(mime);
      const dimensions = readImageDimensions(bytes);
      expect(dimensions).not.toBeNull();
      expect(dimensions!.width).toBeLessThanOrEqual(REVIEW_IMAGE_LIMITS.maxDimensionPx);
      expect(dimensions!.height).toBeLessThanOrEqual(REVIEW_IMAGE_LIMITS.maxDimensionPx);
      expect(bytes.byteLength).toBeLessThanOrEqual(REVIEW_IMAGE_LIMITS.maxImageBytes);
      const identity = envelope!.images[index]!;
      expect(identity.sha256).toBe(computeContentHash(bytes));
      expect(identity.revisionId).toBe(parsedOutcome.result.receipt.revisionId);
      expect(identity.mime).toBe(mime);
      // The stored evidence entry binds the receipt's executed document.
      const resolved = evidenceStore.resolveEvidence({
        projectId: "fp15-fix-01-real",
        ref: identity.evidenceRef,
        purpose: "review",
      });
      expect(resolved.binding.executedDocumentRef).toBe(
        parsedOutcome.result.receipt.executedDocumentRef,
      );
      expect(resolved.binding.revisionId).toBe(parsedOutcome.result.receipt.revisionId);
      expect(resolved.binding.frameIndex).toBe(identity.frameIndex);
    });
    expect(totalBytes).toBeLessThanOrEqual(REVIEW_IMAGE_LIMITS.maxTotalBytes);
    expect(images.length).toBeLessThanOrEqual(REVIEW_IMAGE_LIMITS.maxImagesPerCall);

    // The metadata block sits between the outcome text and the image blocks.
    const metadataBlock = exportResult.content[1];
    expect(metadataBlock?.type).toBe("text");
    const metadata = JSON.parse(metadataBlock?.type === "text" ? metadataBlock.text : "{}") as {
      degraded: boolean;
      images: readonly unknown[];
    };
    expect(metadata.degraded).toBe(false);
    expect(metadata.images.length).toBe(images.length);

    process.stdout.write(
      `[FP15-FIX-01-E2E] ${JSON.stringify({
        shotId,
        revisionId: parsedOutcome.result.receipt.revisionId,
        executedDocumentRef: parsedOutcome.result.receipt.executedDocumentRef,
        finalArtifact: parsedOutcome.result.receipt.finalArtifact.contentHash,
        stdoutLines: child.lines.length,
        nonJsonStdoutLines: child.nonJsonLines.length,
        previewImageBlocks: imageBlocks(previewResult).length,
        images: envelope!.images.map((identity, index) => {
          const bytes = new Uint8Array(Buffer.from(images[index]!.data, "base64"));
          const dimensions = readImageDimensions(bytes);
          return {
            mime: images[index]!.mimeType,
            width: dimensions?.width ?? null,
            height: dimensions?.height ?? null,
            bytes: bytes.byteLength,
            sha256: computeContentHash(bytes),
            frameIndex: identity.frameIndex,
          };
        }),
        totalBytes,
      })}\n`,
    );
  });

  it("R1 FP15-FIX-01-AUDIT-001: a second export of the same shot at a new revision with identical pixels still delivers images and discloses the admission revision", () => {
    expect(secondExportOutcome.ok).toBe(true);
    expect(secondExportOutcome.receipt.revisionId).not.toBe(firstRevisionId);
    // Identical composition => identical published artifact and identical DERIVED bytes.
    expect(secondExportOutcome.receipt.finalArtifact.contentHash).toBe(firstArtifactHash);

    const firstEnvelope = exportOutcome["reviewImages"] as ExportReviewImagesEnvelope;
    const secondEnvelope = secondExportOutcome.reviewImages;
    expect(secondEnvelope).toBeDefined();
    expect(secondEnvelope?.error).toBeUndefined();
    const secondImages = imageBlocks(secondExportResult);
    expect(secondImages.length).toBeGreaterThanOrEqual(1);
    expect(secondEnvelope?.images.length).toBe(secondImages.length);
    expect(secondEnvelope?.images.map((identity) => identity.sha256)).toEqual(
      firstEnvelope.images.map((identity) => identity.sha256),
    );

    for (const [index, identity] of (secondEnvelope?.images ?? []).entries()) {
      const bytes = new Uint8Array(Buffer.from(secondImages[index]!.data, "base64"));
      expect(identity.sha256).toBe(computeContentHash(bytes));
      // Honest binding: the evidence stays admitted at the FIRST revision; the
      // current export receipt is a NEW revision. Never claim a fresh admission.
      expect(identity.revisionId).toBe(firstRevisionId);
      expect(identity.admissionRevisionId).toBe(firstRevisionId);
      expect(identity.currentRevisionId).toBe(secondExportOutcome.receipt.revisionId);
      expect(identity.reused).toBe(true);
      const resolved = evidenceStore.resolveEvidence({
        projectId: "fp15-fix-01-real",
        ref: identity.evidenceRef,
        purpose: "review",
      });
      expect(resolved.binding.revisionId).toBe(firstRevisionId);
      expect(resolved.binding.executedDocumentRef).toBe(
        secondExportOutcome.receipt.executedDocumentRef,
      );
      expect(resolved.binding.frameIndex).toBe(identity.frameIndex);
    }

    // No non-fatal error block: the second export must not degrade to 0 images.
    const serialized = JSON.stringify(secondExportResult);
    expect(serialized).not.toContain("TRANSPORT_INVALID_REQUEST");
    expect(serialized).not.toContain("conflicting-admission");
    expect(secondExportResult.isError).toBeUndefined();
    // Every line of both exports' STDOUT is still JSON-RPC.
    expect(child.nonJsonLines).toEqual([]);

    process.stdout.write(
      `[FP15-FIX-01-E2E-REPEAT] ${JSON.stringify({
        firstRevisionId,
        secondRevisionId: secondExportOutcome.receipt.revisionId,
        sameArtifact: secondExportOutcome.receipt.finalArtifact.contentHash === firstArtifactHash,
        images: secondEnvelope?.images.map((identity) => ({
          sha256: identity.sha256,
          revisionId: identity.revisionId,
          admissionRevisionId: identity.admissionRevisionId,
          currentRevisionId: identity.currentRevisionId,
          reused: identity.reused,
        })),
        nonJsonStdoutLines: child.nonJsonLines.length,
      })}\n`,
    );
  });

  it("R1 FP15-FIX-01-AUDIT-001: a revised shot with changed pixels at a new revision binds its new images to the new receipt", () => {
    expect(revisedExportOutcome.ok).toBe(true);
    expect(revisedExportOutcome.receipt.revisionId).not.toBe(
      secondExportOutcome.receipt.revisionId,
    );
    expect(revisedExportOutcome.receipt.finalArtifact.contentHash).not.toBe(firstArtifactHash);

    const envelope = revisedExportOutcome.reviewImages;
    expect(envelope).toBeDefined();
    expect(envelope?.error).toBeUndefined();
    const images = imageBlocks(revisedExportResult);
    expect(images.length).toBeGreaterThanOrEqual(1);
    expect(envelope?.images.length).toBe(images.length);

    const firstEnvelope = exportOutcome["reviewImages"] as ExportReviewImagesEnvelope;
    const firstHashes = new Set(firstEnvelope.images.map((identity) => identity.sha256));
    expect(
      envelope?.images.some((identity) => !firstHashes.has(identity.sha256)),
    ).toBe(true);

    for (const [index, identity] of (envelope?.images ?? []).entries()) {
      const bytes = new Uint8Array(Buffer.from(images[index]!.data, "base64"));
      expect(identity.sha256).toBe(computeContentHash(bytes));
      expect(identity.revisionId).toBe(revisedExportOutcome.receipt.revisionId);
      expect(identity.admissionRevisionId).toBe(revisedExportOutcome.receipt.revisionId);
      expect(identity.currentRevisionId).toBe(revisedExportOutcome.receipt.revisionId);
      expect(identity.reused).toBe(false);
      const resolved = evidenceStore.resolveEvidence({
        projectId: "fp15-fix-01-real",
        ref: identity.evidenceRef,
        purpose: "review",
      });
      expect(resolved.binding.revisionId).toBe(revisedExportOutcome.receipt.revisionId);
      expect(resolved.binding.executedDocumentRef).toBe(
        revisedExportOutcome.receipt.executedDocumentRef,
      );
    }

    expect(revisedExportResult.isError).toBeUndefined();
    expect(JSON.stringify(revisedExportResult)).not.toContain("conflicting-admission");
    expect(child.nonJsonLines).toEqual([]);

    process.stdout.write(
      `[FP15-FIX-01-E2E-REVISED] ${JSON.stringify({
        revisionId: revisedExportOutcome.receipt.revisionId,
        artifact: revisedExportOutcome.receipt.finalArtifact.contentHash,
        images: envelope?.images.map((identity) => ({
          sha256: identity.sha256,
          revisionId: identity.revisionId,
          currentRevisionId: identity.currentRevisionId,
          reused: identity.reused,
        })),
      })}\n`,
    );
  });

  it("§10 item 4: an over-cap producer yields the outcome text plus a typed error block, no image, isError unset, artifact unchanged", async () => {
    const receipt = (exportOutcome["receipt"] ?? {}) as {
      finalArtifact: { path: string; contentHash: string };
    };
    const before = computeContentHash(new Uint8Array(readFileSync(receipt.finalArtifact.path)));

    const step = createExportReviewImageStep({
      connection,
      evidenceStore,
      dataDir,
      allowedRoots: [join(dataDir, "artifacts"), dataDir],
      contactSheetGrid: { rows: 1, cols: 80 },
    });
    const shot = { id: shotId, time: { durationInFrames: SHOT_DURATION_FRAMES } } as never;
    const attached = await step.attach(
      { ok: true, receipt } as never,
      "fp15-fix-01-real",
      shot,
    );
    const envelope = attached.reviewImages;
    expect(envelope?.images).toEqual([]);
    expect(envelope?.error?.code).toBe("TRANSPORT_DIMENSION_EXCEEDED");

    const deliverer = createReviewImageDeliverer({ connection, evidenceStore });
    const content = (await deliverer.contentFor({ isError: false, tool: "render", operation: "renderTarget", result: attached })) as McpImageToolResult | null;
    const composed = toolResultWithReviewImages(
      { isError: false, tool: "render", operation: "renderTarget", result: attached },
      false,
      content,
    ) as { content: readonly McpContentBlock[]; isError?: true };
    expect(composed.isError).toBeUndefined();
    expect(composed.content.some((block) => block.type === "image")).toBe(false);
    const errorBlock = composed.content[1];
    expect(errorBlock?.type).toBe("text");
    expect(JSON.parse(errorBlock?.type === "text" ? errorBlock.text : "{}")).toMatchObject({
      code: "TRANSPORT_DIMENSION_EXCEEDED",
    });

    const after = computeContentHash(new Uint8Array(readFileSync(receipt.finalArtifact.path)));
    expect(after).toBe(before);
    expect(after).toBe(receipt.finalArtifact.contentHash);
    process.stdout.write(
      `[FP15-FIX-01-E2E-OVERCAP] ${JSON.stringify({
        stepError: envelope?.error?.code,
        dispatchError: JSON.parse(errorBlock?.type === "text" ? errorBlock.text : "{}").code,
        imageBlocks: composed.content.filter((block) => block.type === "image").length,
        isError: composed.isError ?? null,
        artifactUnchanged: after === receipt.finalArtifact.contentHash,
      })}\n`,
    );
  }, 300_000);

  it("§10 item 5: an ineligible artifact (different executed document) is never delivered (EVIDENCE_INELIGIBLE)", async () => {
    const receipt = (exportOutcome["receipt"] ?? {}) as { finalArtifact: { path: string } };
    const step = createExportReviewImageStep({
      connection,
      evidenceStore,
      dataDir,
      allowedRoots: [join(dataDir, "artifacts"), dataDir],
      sourceExecutedDocumentRef: `sha256:${"0".repeat(64)}`,
    });
    const shot = { id: shotId, time: { durationInFrames: SHOT_DURATION_FRAMES } } as never;
    const attached = await step.attach(
      { ok: true, receipt } as never,
      "fp15-fix-01-real",
      shot,
    );
    expect(attached.reviewImages?.images).toEqual([]);
    expect(attached.reviewImages?.error?.code).toBe("EVIDENCE_INELIGIBLE");

    const deliverer = createReviewImageDeliverer({ connection, evidenceStore });
    const content = await deliverer.contentFor({
      isError: false,
      tool: "render",
      operation: "renderTarget",
      result: attached,
    });
    const composed = toolResultWithReviewImages(
      { isError: false, tool: "render", operation: "renderTarget", result: attached },
      false,
      content,
    ) as { content: readonly McpContentBlock[]; isError?: true };
    expect(composed.isError).toBeUndefined();
    expect(composed.content.some((block) => block.type === "image")).toBe(false);
    const errorBlock = composed.content[1];
    expect(JSON.parse(errorBlock?.type === "text" ? errorBlock.text : "{}")).toMatchObject({
      code: "EVIDENCE_INELIGIBLE",
    });
    process.stdout.write(
      `[FP15-FIX-01-E2E-INELIGIBLE] ${JSON.stringify({
        stepError: attached.reviewImages?.error?.code,
        dispatchError: JSON.parse(errorBlock?.type === "text" ? errorBlock.text : "{}").code,
        imageBlocks: composed.content.filter((block) => block.type === "image").length,
        isError: composed.isError ?? null,
      })}\n`,
    );
  }, 300_000);
});
