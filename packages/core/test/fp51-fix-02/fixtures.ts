// FP51-FIX-02 shared fixtures: real SQLite store, real facade; only the host
// ports (probe, measurement) are injected. Mirrors the FP51-FIX-01 test setup.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  getProjectHead,
  openProjectStore,
  recordEdge,
  runMigrations,
  sha256Prefixed,
  type ProjectStoreConnection,
} from "@motion/project-store";
import type { DeliveryArtifactFacts, DeliveryExpectedSpec } from "@motion/verifier";
import {
  createAgentFacade,
  createProjectCommandApi,
  resolveRendererAdapter,
  type AgentFacade,
  type ArtifactProbePort,
  type ExportInvoker,
  type MeasureShotArtifactPort,
  type SessionContext,
} from "@motion/core";

export const PROJECT_ID = "proj-fp51fix02";
const COMPOSITION = { width: 1280, height: 720, fps: 30, durationInFrames: 90 };

export interface Rig {
  readonly connection: ProjectStoreConnection;
  ctx: SessionContext;
  facade: AgentFacade;
  makeFacade(probe: ArtifactProbePort, measure?: MeasureShotArtifactPort): AgentFacade;
  seedShot(durationFrames: number): Promise<{ shotId: string; revisionId: string }>;
  recordReceipt(
    finalArtifactId: string,
    producing: readonly { readonly shotId: string; readonly revisionId: string }[],
  ): void;
  dispose(): void;
}

function adapter(): ReturnType<typeof resolveRendererAdapter> {
  return resolveRendererAdapter({
    rendererId: "remotion",
    rendererVersion: "test-1.0.0",
    capabilities: { still: true, range: true, video: false },
    async renderStill() {
      throw new Error("FP51-FIX-02 tests never render");
    },
    async renderRange() {
      throw new Error("FP51-FIX-02 tests never render");
    },
  });
}

const exportInvoker: ExportInvoker = async () => {
  throw new Error("FP51-FIX-02 tests never export");
};

/** Facts that match the spec exactly (no audio, no measured signal facts). */
export function matchingFacts(spec: DeliveryExpectedSpec): DeliveryArtifactFacts {
  return {
    width: spec.width,
    height: spec.height,
    frameRate: spec.frameRate,
    frameCount: spec.frameCount,
    video: spec.video,
    audioTracks: spec.audio.required ? [{ codec: "aac" }] : [],
    durationSeconds: spec.durationSeconds,
    videoDurationSeconds: spec.durationSeconds,
    audioDurationSeconds: spec.audio.required ? spec.durationSeconds : null,
    integrity: { readable: true, sizeBytes: 123, contentHash: sha256Prefixed("a") },
    loudnessLufs: null,
    truePeakDbtp: null,
    silenceSegments: null,
    blackSegments: null,
    maskingWarnings: null,
  };
}

export function specProbe(
  casRef = sha256Prefixed("artifact-file"),
  mutate?: (facts: DeliveryArtifactFacts) => DeliveryArtifactFacts,
): ArtifactProbePort {
  return async (request) => ({
    renderedArtifactRef: { casRef },
    facts:
      mutate === undefined
        ? matchingFacts(request.expectedSpec)
        : mutate(matchingFacts(request.expectedSpec)),
  });
}

export async function createRig(): Promise<Rig> {
  const tempDir = mkdtempSync(join(tmpdir(), "fp51fix02-"));
  const artifactDir = join(tempDir, "artifacts");
  const connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  await createProjectCommandApi(connection).createProject({
    id: PROJECT_ID,
    composition: COMPOSITION,
    seed: 7,
  });
  const head = getProjectHead(connection, PROJECT_ID);
  const rig: Rig = {
    connection,
    ctx: { projectId: PROJECT_ID, headRevisionId: head === null ? "" : head.revisionId },
    facade: undefined as unknown as AgentFacade,
    makeFacade(probe, measure) {
      return createAgentFacade({
        connection,
        adapters: [adapter()],
        exportInvoker,
        outputSpec: { outputPath: join(artifactDir, "out.mp4"), format: "mp4" },
        finalArtifactDirectory: artifactDir,
        toolchainVersion: "node-test/toolchain",
        artifactProbe: probe,
        ...(measure !== undefined ? { measureShotArtifact: measure } : {}),
        now: () => 0,
      });
    },
    async seedShot(durationFrames) {
      const created = await rig.facade.createShot(rig.ctx, { durationFrames });
      rig.ctx = { projectId: PROJECT_ID, headRevisionId: created.headRevisionId };
      return { shotId: created.shot.id, revisionId: created.headRevisionId };
    },
    recordReceipt(finalArtifactId, producing) {
      const recordedAt = "2026-10-24T00:00:00.000Z";
      const renderJobId = `render-job:${finalArtifactId}`;
      const compositionId = `composition:${finalArtifactId}`;
      const baseRevisionId = producing[0]?.revisionId ?? rig.ctx.headRevisionId;
      for (const entry of producing) {
        recordEdge(connection, {
          edgeKind: "data",
          fromNodeKind: "shot",
          fromNodeId: entry.shotId,
          toNodeKind: "render_job",
          toNodeId: renderJobId,
          revisionId: entry.revisionId,
          recordedAt,
        });
      }
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "render_job",
        fromNodeId: renderJobId,
        toNodeKind: "composition",
        toNodeId: compositionId,
        revisionId: baseRevisionId,
        recordedAt,
      });
      recordEdge(connection, {
        edgeKind: "data",
        fromNodeKind: "composition",
        fromNodeId: compositionId,
        toNodeKind: "final_artifact",
        toNodeId: finalArtifactId,
        revisionId: baseRevisionId,
        recordedAt,
      });
    },
    dispose() {
      connection.close();
      rmSync(tempDir, { recursive: true, force: true });
    },
  };
  rig.facade = rig.makeFacade(specProbe());
  return rig;
}

export interface RecordedEntry {
  readonly id: string;
  readonly gate: string;
  readonly confidence: "clean" | "check" | "suspect" | "n/a";
  readonly "evidence-ref"?: { readonly casRef?: string; readonly note?: string };
}

export interface RecordedRun {
  readonly results: readonly {
    readonly checkId: string;
    readonly confidence: string;
    readonly verdict: string;
    readonly diagnostic: { readonly code: string; readonly message: string };
  }[];
  readonly entries: readonly RecordedEntry[];
  readonly verdict: string;
  readonly blockedBy: readonly string[];
}

/** The recorded FP44 validate response (run-4 call 8 or run-5 call 9). */
export function loadRecordedRun(file: "run-4-call-8" | "run-5-call-9"): RecordedRun {
  const url = new URL(
    `../../../../docs/construction/VM-FACTORY-001/FP51-FIX-02-evidence/raw/${file}-validate.result.json`,
    import.meta.url,
  );
  const outer = JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as { result: unknown };
  const result = typeof outer.result === "string" ? JSON.parse(outer.result) : outer.result;
  return result as RecordedRun;
}

/** Map a recorded measured entry back to the FP12 measurement-port verdict. */
export function toMeasuredCheck(entry: RecordedEntry): {
  checkId: string;
  verdict: "pass" | "fail" | "n/a";
  layerTag: string;
  reason?: string;
} {
  const note = entry["evidence-ref"]?.note;
  return {
    checkId: entry.id,
    verdict: entry.confidence === "clean" ? "pass" : entry.confidence === "suspect" ? "fail" : "n/a",
    layerTag: entry.id.startsWith("M")
      ? "motion"
      : entry.id.startsWith("P")
        ? "perceptual"
        : "delivery-container",
    ...(note !== undefined ? { reason: note } : {}),
  };
}
