// FP04-production-assembly-renderstep — createShot document-admission tests
// (ACR-FACTORY-FP04-001 §6 item 4).
//
// Real project-store + real FP02 admission: when the production default-document
// seam supplies a binding, `createShot` binds to the admitted ref and refuses a
// binding whose document is not admitted for the project (the FP02 `updateShot`
// check, extended to creation). Without the seam the legacy synthetic ref is
// kept (harness/test seams, non-proof).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createAgentFacade,
  createProjectCommandApi,
  resolveRendererAdapter,
  sha256OfText,
  type AgentFacade,
  type ArtifactProbePort,
  type ExportInvoker,
  type RendererAdapter,
  type SessionContext,
} from "@motion/core";
import {
  RendererDocumentError,
  computeContentHash,
  createRendererDocumentRegistry,
  createRendererDocumentStore,
  getProjectHead,
  openProjectStore,
  runMigrations,
  sha256Prefixed,
  type ProjectStoreConnection,
} from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const PROJECT_ID = "proj-fp04-binding";
const COMPOSITION = { width: 320, height: 240, fps: 30, durationInFrames: 30 };
const DOC_BYTES = new TextEncoder().encode("registerRoot(() => null);");

let tempDir: string;
let connection: ProjectStoreConnection;
let store: ReturnType<typeof createRendererDocumentStore>;
let ctx: SessionContext;

function fakeAdapter(): RendererAdapter {
  return resolveRendererAdapter({
    rendererId: "remotion",
    rendererVersion: "test",
    capabilities: { still: true, range: true, video: false },
    async renderStill() {
      throw new Error("not used");
    },
    async renderRange(startFrame, endFrame) {
      return {
        kind: "frames",
        rendererId: "remotion",
        rendererVersion: "test",
        preview_mode: "same_pipeline_lowq",
        reference_eligible: true,
        diagnostics: [],
        startFrame,
        endFrame,
        frames: [],
      };
    },
  });
}

const exportInvoker: ExportInvoker = async () => {
  throw new Error("export is not exercised by the binding test");
};

const artifactProbe: ArtifactProbePort = async () => {
  throw new Error("probe is not exercised by the binding test");
};

function makeFacade(
  bindingFor: (input: { projectId: string; rendererId: string; shotId: string }) => {
    rendererId: string;
    document: { kind: string; ref: string };
  } | null,
): AgentFacade {
  return createAgentFacade({
    connection,
    adapters: [fakeAdapter()],
    exportInvoker,
    outputSpec: { outputPath: join(tempDir, "out.mp4"), format: "mp4" },
    finalArtifactDirectory: tempDir,
    toolchainVersion: "test",
    artifactProbe,
    defaultRendererRequirement: { assetForm: "component" },
    defaultRendererBindingFor: bindingFor,
  });
}

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "fp04-binding-"));
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  await createProjectCommandApi(connection).createProject({
    id: PROJECT_ID,
    composition: COMPOSITION,
    seed: 7,
  });
  const head = getProjectHead(connection, PROJECT_ID);
  ctx = { projectId: PROJECT_ID, headRevisionId: head === null ? "" : head.revisionId };

  const registry = createRendererDocumentRegistry();
  registry.register({
    rendererId: "remotion",
    kind: "remotion-composition",
    versions: ["1"],
    validate: () => undefined,
  });
  store = createRendererDocumentStore(connection, join(tempDir, "cas"), registry);
});

afterEach(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("FP04 createShot document binding + admission", () => {
  it("binds to the admitted default document when the seam supplies it", async () => {
    const admitted = store.putRendererDocument({
      projectId: PROJECT_ID,
      rendererId: "remotion",
      kind: "remotion-composition",
      version: "1",
      bytes: DOC_BYTES,
      trustedSource: "host-test",
    });
    const facade = makeFacade(() => ({
      rendererId: "remotion",
      document: { kind: "remotion-composition", ref: admitted.ref },
    }));

    const created = await facade.createShot(ctx, { durationFrames: 4 });
    expect(created.shot.renderer.document.ref).toBe(admitted.ref);
    expect(created.shot.renderer.document.ref).toBe(computeContentHash(DOC_BYTES));
  });

  it("refuses a binding whose document is not admitted for the project", async () => {
    const facade = makeFacade(() => ({
      rendererId: "remotion",
      document: { kind: "remotion-composition", ref: sha256OfText("never-admitted") },
    }));

    const error = await facade.createShot(ctx, { durationFrames: 4 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RendererDocumentError);
    expect((error as RendererDocumentError).code).toBe("legacy-document");

    // No Shot was written.
    const shots = await facade.listShots(ctx);
    expect(shots.shots).toHaveLength(0);
  });

  it("keeps the legacy synthetic ref when the seam is absent", async () => {
    const facade = createAgentFacade({
      connection,
      adapters: [fakeAdapter()],
      exportInvoker,
      outputSpec: { outputPath: join(tempDir, "out.mp4"), format: "mp4" },
      finalArtifactDirectory: tempDir,
      toolchainVersion: "test",
      artifactProbe,
      defaultRendererRequirement: { assetForm: "component" },
    });

    const created = await facade.createShot(ctx, { durationFrames: 4 });
    expect(created.shot.renderer.document.ref).toBe(
      sha256Prefixed(`core-agent-facade:initial-document:${created.shot.id}:remotion`),
    );
  });
});
