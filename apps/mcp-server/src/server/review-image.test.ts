// FP15-multimodal-review-image-transport — transport tests (node §6/§10).
//
// Real SQLite + a real filesystem CAS root; no network, no model key. Covers the
// success path (a bounded image block whose bytes hash to the stored evidence and
// whose binding matches), each negative that must fail closed with a typed error
// and send nothing, the derived-copy identity (`sha256` + recorded `derivedFrom`),
// the images/structuredContent mutual exclusion and the text-only degradation.
//
// The caps come from the single UNVERIFIED placeholder table; a small explicit
// limit is injected per test so the caps are exercised deterministically.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  computeContentHash,
  createEvidenceStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getEdgesFrom,
  openProjectStore,
  runMigrations,
  type EvidenceStore,
  type ProjectStoreConnection,
  type RendererDocumentValidator,
} from "@motion/project-store";

import {
  createReviewImageDeliverer,
  extractReviewImageRequest,
  REVIEW_IMAGE_LIMITS,
  ReviewImageTransportError,
  type ReviewImageDeliverer,
  type ReviewImageDeriver,
  type ReviewImageLimits,
} from "./review-image.js";

const PROJECT = "proj-fp15";
const REVISION = "rev-1";
const SHOT = "shot-1";
const RENDERER_ID = "remotion";
const DOCUMENT_KIND = "remotion-composition";
const DOCUMENT_VERSION = "0.1.0";
const EXECUTED_DOC_BYTES = Buffer.from('{"composition":"fp15-doc"}', "utf8");

const ACCEPT_ALL: RendererDocumentValidator = () => {};

/** A synthetic but header-valid PNG of the given dimensions. */
function pngBytes(width: number, height: number, trailing = 0): Uint8Array {
  const buffer = Buffer.alloc(24 + trailing, 0x11);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return new Uint8Array(buffer);
}

/** A synthetic JPEG signature (enough for MIME detection). */
function jpegBytes(): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
}

let tempDir: string;
let casRoot: string;
let dbPath: string;
let connection: ProjectStoreConnection;
let store: EvidenceStore;
let executedDocumentRef: string;

function seed(): void {
  connection = openProjectStore(dbPath);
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
  registry.register({
    rendererId: RENDERER_ID,
    kind: DOCUMENT_KIND,
    versions: [DOCUMENT_VERSION],
    validate: ACCEPT_ALL,
  });
  const documents = createRendererDocumentStore(connection, casRoot, registry);
  executedDocumentRef = documents.putRendererDocument({
    projectId: PROJECT,
    rendererId: RENDERER_ID,
    kind: DOCUMENT_KIND,
    version: DOCUMENT_VERSION,
    bytes: EXECUTED_DOC_BYTES,
    trustedSource: "host-authoring-seam",
  }).ref;

  store = createEvidenceStore(connection, casRoot);
}

function putEvidence(bytes: Uint8Array, frameIndex = 7): string {
  return store.putEvidence({
    projectId: PROJECT,
    kind: "contact-sheet",
    bytes,
    binding: { revisionId: REVISION, frameIndex, executedDocumentRef, shotId: SHOT },
    referenceEligible: true,
  }).ref;
}

function limits(overrides: Partial<ReviewImageLimits> = {}): ReviewImageLimits {
  return { ...REVIEW_IMAGE_LIMITS, ...overrides };
}

function makeDeliverer(
  overrides: { readonly limits?: Partial<ReviewImageLimits>; readonly deriver?: ReviewImageDeriver; readonly clientSupportsImages?: boolean } = {},
): ReviewImageDeliverer {
  return createReviewImageDeliverer({
    connection,
    evidenceStore: store,
    limits: limits(overrides.limits),
    ...(overrides.deriver !== undefined ? { deriver: overrides.deriver } : {}),
    ...(overrides.clientSupportsImages !== undefined
      ? { clientSupportsImages: overrides.clientSupportsImages }
      : {}),
  });
}

async function expectTransportError(
  run: () => Promise<unknown>,
  code: string,
): Promise<ReviewImageTransportError> {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(ReviewImageTransportError);
    expect((error as ReviewImageTransportError).code).toBe(code);
    return error as ReviewImageTransportError;
  }
  throw new Error(`expected a ReviewImageTransportError ${code}`);
}

function envelope(request: unknown): unknown {
  return { isError: false, tool: "list_shots", operation: "listShots", result: { reviewImages: request } };
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp15-transport-"));
  casRoot = join(tempDir, "cas");
  dbPath = join(tempDir, "store.sqlite");
  seed();
});

afterEach(() => {
  try {
    connection.close();
  } catch {
    /* already closed */
  }
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP15 review-image transport — success", () => {
  it("§11: delivers a bounded image block whose bytes hash to the stored evidence and whose binding matches", async () => {
    const ref = putEvidence(pngBytes(64, 48));
    const deliverer = makeDeliverer();
    const result = await deliverer.deliverRequest({
      projectId: PROJECT,
      images: [
        { observationId: "obs-1", revisionId: REVISION, frameIndex: 7, evidenceRef: ref, sha256: ref, mime: "image/png" },
      ],
    });

    expect(result.degraded).toBe(false);
    expect(result.images).toHaveLength(1);
    expect(result.images[0]).toMatchObject({
      observationId: "obs-1",
      revisionId: REVISION,
      frameIndex: 7,
      sha256: ref,
      derivedFrom: null,
      mime: "image/png",
    });

    const imageBlock = result.content.find((block) => block.type === "image");
    expect(imageBlock).toBeDefined();
    if (imageBlock?.type !== "image") throw new Error("no image block");
    expect(imageBlock.mimeType).toBe("image/png");
    const decoded = Buffer.from(imageBlock.data, "base64");
    expect(computeContentHash(new Uint8Array(decoded))).toBe(ref);
    // The evidence store and the delivered block agree on the identity.
    expect(store.resolveEvidence({ projectId: PROJECT, ref, purpose: "review" }).ref).toBe(ref);
  });
});

describe("FP15 review-image transport — fail closed negatives (nothing sent)", () => {
  it("§10 / counter-proof (a): count above the cap fails TRANSPORT_COUNT_EXCEEDED", async () => {
    const a = putEvidence(pngBytes(32, 32));
    const b = putEvidence(pngBytes(33, 33));
    const deliverer = makeDeliverer({ limits: { maxImagesPerCall: 1 } });
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [
            { observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: a, sha256: a, mime: "image/png" },
            { observationId: "o2", revisionId: REVISION, frameIndex: 7, evidenceRef: b, sha256: b, mime: "image/png" },
          ],
        }),
      "TRANSPORT_COUNT_EXCEEDED",
    );

    const content = await deliverer.contentFor(
      envelope({
        projectId: PROJECT,
        images: [
          { observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: a, sha256: a, mime: "image/png" },
          { observationId: "o2", revisionId: REVISION, frameIndex: 7, evidenceRef: b, sha256: b, mime: "image/png" },
        ],
      }),
    );
    expect(content?.isError).toBeUndefined();
    expect(content?.content.some((block) => block.type === "image")).toBe(false);
    expect(JSON.parse(content!.content[0]!.type === "text" ? content!.content[0]!.text : "{}").code).toBe(
      "TRANSPORT_COUNT_EXCEEDED",
    );
  });

  it("§10 / counter-proof (b): a hash that does not bind to the stored bytes fails TRANSPORT_HASH_MISMATCH", async () => {
    const ref = putEvidence(pngBytes(64, 48));
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [
            {
              observationId: "o1",
              revisionId: REVISION,
              frameIndex: 7,
              evidenceRef: ref,
              sha256: `sha256:${"0".repeat(64)}`,
              mime: "image/png",
            },
          ],
        }),
      "TRANSPORT_HASH_MISMATCH",
    );
    const content = await deliverer.contentFor(
      envelope({
        projectId: PROJECT,
        images: [
          { observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: ref, sha256: `sha256:${"0".repeat(64)}`, mime: "image/png" },
        ],
      }),
    );
    expect(content?.isError).toBeUndefined();
    expect(content?.content.some((block) => block.type === "image")).toBe(false);
  });

  it("§10: size above the per-image cap fails TRANSPORT_BYTES_EXCEEDED", async () => {
    const ref = putEvidence(pngBytes(20, 20, 4096));
    const deliverer = makeDeliverer({ limits: { maxImageBytes: 64 } });
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: ref, sha256: ref, mime: "image/png" }],
        }),
      "TRANSPORT_BYTES_EXCEEDED",
    );
  });

  it("§10: a disallowed MIME fails TRANSPORT_MIME_NOT_ALLOWED", async () => {
    const ref = putEvidence(pngBytes(20, 20));
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: ref, sha256: ref, mime: "image/gif" }],
        }),
      "TRANSPORT_MIME_NOT_ALLOWED",
    );
  });

  it("§10: bytes that disagree with the declared MIME fail TRANSPORT_MIME_MISMATCH", async () => {
    const ref = putEvidence(jpegBytes());
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: ref, sha256: ref, mime: "image/png" }],
        }),
      "TRANSPORT_MIME_MISMATCH",
    );
  });

  it("§10: dimensions above the bound fail TRANSPORT_DIMENSION_EXCEEDED", async () => {
    const ref = putEvidence(pngBytes(4000, 10));
    const deliverer = makeDeliverer({ limits: { maxDimensionPx: 1568 } });
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: ref, sha256: ref, mime: "image/png" }],
        }),
      "TRANSPORT_DIMENSION_EXCEEDED",
    );
  });

  it("§10: a missing binding fails TRANSPORT_BINDING_MISSING", async () => {
    const deliverer = makeDeliverer();
    await expectTransportError(
      () => deliverer.deliverRequest({ projectId: PROJECT, images: [{ observationId: "o1" }] }),
      "TRANSPORT_BINDING_MISSING",
    );
  });

  it("§10: an evidenceRef whose stored revision/frame disagree fails TRANSPORT_BINDING_MISMATCH", async () => {
    const ref = putEvidence(pngBytes(20, 20), 9);
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: ref, sha256: ref, mime: "image/png" }],
        }),
      "TRANSPORT_BINDING_MISMATCH",
    );
  });

  it("§10: an unknown evidence ref fails EVIDENCE_MISSING (no image sent)", async () => {
    const deliverer = makeDeliverer();
    const ghost = `sha256:${"a".repeat(64)}`;
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: ghost, sha256: ghost, mime: "image/png" }],
        }),
      "EVIDENCE_MISSING",
    );
  });

  it("§10: a raw/hot frame request fails TRANSPORT_RAW_FRAME_REJECTED", async () => {
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, rawFrame: "<bytes>" }],
        }),
      "TRANSPORT_RAW_FRAME_REJECTED",
    );
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, hotFrame: "<bytes>" }],
        }),
      "TRANSPORT_RAW_FRAME_REJECTED",
    );
  });

  it("§10: a path-only delivery fails TRANSPORT_PATH_REJECTED", async () => {
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, path: "C:/tmp/frame.png" }],
        }),
      "TRANSPORT_PATH_REJECTED",
    );
  });

  it("§10: a URL-only delivery fails TRANSPORT_URL_REJECTED", async () => {
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, url: "https://example.test/frame.png" }],
        }),
      "TRANSPORT_URL_REJECTED",
    );
  });

  it("§10: a resource_link delivery fails TRANSPORT_RESOURCE_LINK_REJECTED", async () => {
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, resourceLink: { uri: "file:///frame.png" } }],
        }),
      "TRANSPORT_RESOURCE_LINK_REJECTED",
    );
  });

  it("§10: a derived request with no deriver fails TRANSPORT_DERIVE_UNAVAILABLE (no silent transfer)", async () => {
    const ref = putEvidence(pngBytes(64, 64));
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, derivedFrom: ref, downscale: {}, mime: "image/png" }],
        }),
      "TRANSPORT_DERIVE_UNAVAILABLE",
    );
  });

  it("§10: a quality outside the bound fails TRANSPORT_QUALITY_OUT_OF_RANGE", async () => {
    const ref = putEvidence(pngBytes(64, 64));
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [
            { observationId: "o1", revisionId: REVISION, frameIndex: 7, derivedFrom: ref, downscale: { quality: 200 }, mime: "image/png" },
          ],
        }),
      "TRANSPORT_QUALITY_OUT_OF_RANGE",
    );
  });

  it("§10: a deriver that returns the source bytes fails TRANSPORT_DERIVE_IDENTITY_NOT_NEW", async () => {
    const ref = putEvidence(pngBytes(64, 64));
    const deliverer = makeDeliverer({ deriver: { downscale: ({ bytes }) => bytes } });
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, derivedFrom: ref, downscale: {}, mime: "image/png" }],
        }),
      "TRANSPORT_DERIVE_IDENTITY_NOT_NEW",
    );
  });

  it("§10: images and structuredContent are mutually exclusive", async () => {
    const ref = putEvidence(pngBytes(20, 20));
    const deliverer = makeDeliverer();
    await expectTransportError(
      () =>
        deliverer.deliverRequest({
          projectId: PROJECT,
          structuredContent: { note: "both" },
          images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: ref, sha256: ref, mime: "image/png" }],
        }),
      "TRANSPORT_STRUCTURED_CONTENT_CONFLICT",
    );
  });
});

describe("FP15 review-image transport — derived identity", () => {
  it("§10: a downscaled copy has a distinct sha256 and a recorded derivedFrom (provenance edge + store entry)", async () => {
    const sourceRef = putEvidence(pngBytes(64, 64, 8));
    const deriver: ReviewImageDeriver = {
      downscale: ({ bytes }) => {
        const out = new Uint8Array(bytes.length + 1);
        out.set(bytes);
        out[bytes.length] = 0x2f;
        return out;
      },
    };
    const deliverer = makeDeliverer({ deriver });
    const result = await deliverer.deliverRequest({
      projectId: PROJECT,
      images: [
        { observationId: "o1", revisionId: REVISION, frameIndex: 7, derivedFrom: sourceRef, downscale: { maxDimensionPx: 800 }, mime: "image/png" },
      ],
    });

    const identity = result.images[0]!;
    expect(identity.derivedFrom).toBe(sourceRef);
    expect(identity.sha256).not.toBe(sourceRef);
    expect(identity.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);

    // The derived copy is a real evidence entry in the ONE store.
    const derivedStored = store.resolveEvidence({ projectId: PROJECT, ref: identity.sha256, purpose: "review" });
    expect(computeContentHash(derivedStored.bytes)).toBe(identity.sha256);

    // The derived→source provenance edge is recorded.
    const edges = getEdgesFrom(connection, "evidence", identity.sha256);
    expect(edges.some((edge) => edge.toNodeKind === "evidence" && edge.toNodeId === sourceRef && edge.edgeKind === "data")).toBe(
      true,
    );

    // The delivered block carries the derived bytes.
    const imageBlock = result.content.find((block) => block.type === "image");
    if (imageBlock?.type !== "image") throw new Error("no image block");
    expect(computeContentHash(new Uint8Array(Buffer.from(imageBlock.data, "base64")))).toBe(identity.sha256);
  });
});

describe("FP15 review-image transport — text-only degradation and default path", () => {
  it("§10: a text-only client degrades to a metadata text block without error", async () => {
    const ref = putEvidence(pngBytes(64, 48));
    const deliverer = makeDeliverer({ clientSupportsImages: false });
    const result = await deliverer.deliverRequest({
      projectId: PROJECT,
      images: [{ observationId: "o1", revisionId: REVISION, frameIndex: 7, evidenceRef: ref, sha256: ref, mime: "image/png" }],
    });
    expect(result.degraded).toBe(true);
    expect(result.content.some((block) => block.type === "image")).toBe(false);
    expect(result.images[0]!.sha256).toBe(ref);
  });

  it("§10: an outcome without a review envelope returns null (existing text behavior unchanged)", async () => {
    const deliverer = makeDeliverer();
    expect(await deliverer.contentFor({ isError: false, tool: "list_shots", operation: "listShots", result: { shots: [] } })).toBeNull();
    expect(await deliverer.contentFor({ isError: true, tool: "render", code: "x", message: "y" })).toBeNull();
    expect(extractReviewImageRequest({ result: { shots: [] } })).toBeNull();
  });
});
