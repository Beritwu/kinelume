// FP02-document-cas-resolver-registry — Core-side tests (node document §10 item
// 8, §11).
//
// The legacy contract: a Shot still bound to a legacy synthetic ref stays
// readable, non-renderer updates remain allowed, and any patch that sets or
// replaces `renderer` / the document ref MUST reference a document admitted for
// the owning project (the check added to `updateShotCommand`). Rendering such a
// Shot fails closed at the resolver — the only dereference path — with the
// structured legacy-document error; wiring the render/export call path to that
// gate belongs to FP03 (executedDocumentRef / missing-document execution
// semantics) per ACR-FACTORY-FP02-001 §7.
//
// Real SQLite + real filesystem CAS; no mocks.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  RendererDocumentError,
  createCasByteStore,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  computeContentHash,
  openProjectStore,
  runMigrations,
  sha256Prefixed,
  type ProjectStoreConnection,
  type RendererDocumentErrorCode,
  type RendererDocumentStore,
} from "@motion/project-store";

import { createProjectCommandApi, type ProjectCommandApi } from "../src/index.js";

const PROJECT_ID = "proj-fp02";
const OTHER_PROJECT = "proj-other";
const SHOT_ID = `${PROJECT_ID}:shot-1`;
const COMPOSITION = { width: 1920, height: 1080, fps: 30, durationInFrames: 90 };
const RENDERER_ID = "remotion";
const DOCUMENT_KIND = "remotion-composition";
const DOCUMENT_VERSION = "0.1.0";

/** The ref shape `buildBinding` produced before FP02: a declaration without bytes. */
const SYNTHETIC_REF = sha256Prefixed(`core-agent-facade:initial-document:${SHOT_ID}:${RENDERER_ID}`);
const OTHER_SYNTHETIC_REF = sha256Prefixed("core-agent-facade:initial-document:elsewhere:remotion");
const DOC_BYTES = Buffer.from('export const Admitted = "document";\n', "utf8");

let tempDir: string;
let casRoot: string;
let connection: ProjectStoreConnection;
let api: ProjectCommandApi;
let store: RendererDocumentStore;

function bindingRef(): string {
  const row = connection.db
    .prepare("SELECT document_ref FROM renderer_bindings WHERE shot_id = ?")
    .get(SHOT_ID) as unknown as { document_ref: string } | undefined;
  return row?.document_ref ?? "<missing>";
}

function expectDocumentError(fn: () => unknown, code: RendererDocumentErrorCode): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught, `expected a RendererDocumentError with code "${code}"`).toBeInstanceOf(
    RendererDocumentError,
  );
  expect((caught as RendererDocumentError).code).toBe(code);
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "motion-fp02-core-"));
  casRoot = join(tempDir, "cas");
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);

  const registry = createRendererDocumentRegistry();
  // FP02-FIX-01: every registration now requires a kind validator (ACR §6.8);
  // this Core test exercises the legacy-binding/admission-guard contract, not
  // kind format, so it registers an accept-all validator.
  registry.register({
    rendererId: RENDERER_ID,
    kind: DOCUMENT_KIND,
    versions: [DOCUMENT_VERSION],
    validate: () => {},
  });
  store = createRendererDocumentStore(connection, casRoot, registry);

  // FP02-FIX-01 (finding C): admission is project-scoped, so the "other
  // project" must exist as a real projects row for the cross-project case.
  connection.db
    .prepare("INSERT INTO projects (id, schema_version, composition_json, seed) VALUES (?, ?, ?, ?)")
    .run(OTHER_PROJECT, "0.1", "{}", 1);

  api = createProjectCommandApi(connection);
  await api.createProject({ id: PROJECT_ID, composition: COMPOSITION, seed: 42 });
  await api.createShot({
    projectId: PROJECT_ID,
    id: SHOT_ID,
    order: 0,
    time: { startFrame: 0, durationInFrames: 90 },
    renderer: {
      rendererId: RENDERER_ID,
      document: { kind: DOCUMENT_KIND, ref: SYNTHETIC_REF },
    },
    acceptance: [],
  });
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP02 legacy synthetic refs and the updateShot admission check", () => {
  it("§10.8: a Shot with a synthetic ref accepts non-renderer updates", async () => {
    const updated = await api.updateShot({
      shotId: SHOT_ID,
      patch: { order: 2, time: { startFrame: 10, durationInFrames: 40 } },
    });
    expect(updated.order).toBe(2);
    expect(updated.time).toEqual({ startFrame: 10, durationInFrames: 40 });
    expect(bindingRef()).toBe(SYNTHETIC_REF);
  });

  it("§10.8: a renderer/document-ref patch to an unadmitted ref is rejected and writes nothing", async () => {
    await expect(
      api.updateShot({
        shotId: SHOT_ID,
        patch: {
          renderer: {
            rendererId: RENDERER_ID,
            document: { kind: DOCUMENT_KIND, ref: OTHER_SYNTHETIC_REF },
          },
        },
      }),
    ).rejects.toMatchObject({ name: "RendererDocumentError", code: "legacy-document" });
    expect(bindingRef()).toBe(SYNTHETIC_REF);
  });

  it("§10.8: a renderer patch to a document admitted for the project succeeds", async () => {
    const admission = store.putRendererDocument({
      projectId: PROJECT_ID,
      rendererId: RENDERER_ID,
      kind: DOCUMENT_KIND,
      version: DOCUMENT_VERSION,
      bytes: DOC_BYTES,
      trustedSource: "host-authoring-seam",
    });

    const updated = await api.updateShot({
      shotId: SHOT_ID,
      patch: {
        renderer: {
          rendererId: RENDERER_ID,
          document: { kind: DOCUMENT_KIND, ref: admission.ref },
        },
      },
    });
    expect(updated.renderer.document.ref).toBe(admission.ref);
    expect(bindingRef()).toBe(computeContentHash(DOC_BYTES));
  });

  it("§10.8: a renderer patch whose kind disagrees with the admission is refused as wrong-kind-or-version", async () => {
    const admission = store.putRendererDocument({
      projectId: PROJECT_ID,
      rendererId: RENDERER_ID,
      kind: DOCUMENT_KIND,
      version: DOCUMENT_VERSION,
      bytes: DOC_BYTES,
      trustedSource: "host-authoring-seam",
    });

    await expect(
      api.updateShot({
        shotId: SHOT_ID,
        patch: {
          renderer: {
            rendererId: RENDERER_ID,
            document: { kind: "canvas-scene", ref: admission.ref },
          },
        },
      }),
    ).rejects.toMatchObject({ name: "RendererDocumentError", code: "wrong-kind-or-version" });
    expect(bindingRef()).toBe(SYNTHETIC_REF);
  });

  it("§10.8: a renderer patch to a document admitted only for another project is refused as wrong-project", async () => {
    const admission = store.putRendererDocument({
      projectId: OTHER_PROJECT,
      rendererId: RENDERER_ID,
      kind: DOCUMENT_KIND,
      version: DOCUMENT_VERSION,
      bytes: DOC_BYTES,
      trustedSource: "host-authoring-seam",
    });

    await expect(
      api.updateShot({
        shotId: SHOT_ID,
        patch: {
          renderer: {
            rendererId: RENDERER_ID,
            document: { kind: DOCUMENT_KIND, ref: admission.ref },
          },
        },
      }),
    ).rejects.toMatchObject({ name: "RendererDocumentError", code: "wrong-project" });
    expect(bindingRef()).toBe(SYNTHETIC_REF);
  });

  it("§10.8: a renderer patch to bytes that exist only as a generic blob is refused as not-found", async () => {
    const blob = createCasByteStore(connection, casRoot).putObject(DOC_BYTES);

    await expect(
      api.updateShot({
        shotId: SHOT_ID,
        patch: {
          renderer: {
            rendererId: RENDERER_ID,
            document: { kind: DOCUMENT_KIND, ref: blob.contentHash },
          },
        },
      }),
    ).rejects.toMatchObject({ name: "RendererDocumentError", code: "not-found" });
    expect(bindingRef()).toBe(SYNTHETIC_REF);
  });

  it("§10.8 / §11: the dereference any render must perform fails closed for a legacy ref and succeeds for an admitted one", () => {
    expectDocumentError(
      () => store.resolveRendererDocument({ projectId: PROJECT_ID, ref: SYNTHETIC_REF }),
      "legacy-document",
    );

    const admission = store.putRendererDocument({
      projectId: PROJECT_ID,
      rendererId: RENDERER_ID,
      kind: DOCUMENT_KIND,
      version: DOCUMENT_VERSION,
      bytes: DOC_BYTES,
      trustedSource: "host-authoring-seam",
    });
    const resolved = store.resolveRendererDocument({
      projectId: PROJECT_ID,
      ref: admission.ref,
      expected: { rendererId: RENDERER_ID, kind: DOCUMENT_KIND },
    });
    expect(Buffer.from(resolved.bytes).equals(DOC_BYTES)).toBe(true);
  });
});
