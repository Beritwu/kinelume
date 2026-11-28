// FP50-command-layer-fixes §10.7 — the single-instance family rule is OBSERVABLE
// in a real render (the REMOTION_E2E half of test 7).
//
// Structural proof lives in `packages/core/test/fp50/capability-family-rule.test.ts`;
// this suite drives the REAL Chrome native CDP stack: it persists a `camera_move`
// twice through the real facade, reads the ONE surviving invocation, resolves it
// through the REAL effect seam and renders it, and asserts the drawn frames are
// the SECOND call's (identical to an explicit `pull` render, different from an
// explicit `push` render). Gated on `REMOTION_E2E=1` like the FP07/FP08/FP10/FP11
// real-stack suites.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CORE_HOST_ID,
  createEffectModuleRegistry,
  createAgentFacade,
  createProjectCommandApi,
  resolveCapabilityEffects,
  resolveRendererAdapter,
  type CapabilityInvocationLike,
  type RendererAdapter,
} from "@motion/core";
import type { FramesAdapterOutput } from "@motion/core/renderer-adapter";
import {
  createDefaultNativeHostDocument,
  createNativeCapabilityEffectModule,
  createNativeRendererAdapter,
} from "@motion/renderer-native";
import {
  getProjectHead,
  openProjectStore,
  runMigrations,
  sha256Prefixed,
  type ProjectStoreConnection,
} from "@motion/project-store";

const enabled = process.env["REMOTION_E2E"] === "1";

const PROJECT_ID = "fp50-e2e-family";
const CONFIG = { fps: 25, durationInFrames: 8, width: 320, height: 240 } as const;
const SEED = 7;

const registry = createEffectModuleRegistry([
  createNativeCapabilityEffectModule({ bindingId: CORE_HOST_ID }),
]);

/** Selection-only adapter so `createShot` can pick the Remotion renderer. */
const selectionAdapter: RendererAdapter = resolveRendererAdapter({
  rendererId: "remotion",
  rendererVersion: "test-1.0.0",
  capabilities: { still: true, range: true, video: false },
  async renderStill(frame: number) {
    return {
      rendererId: "remotion",
      rendererVersion: "test-1.0.0",
      preview_mode: "same_pipeline_lowq",
      reference_eligible: true,
      diagnostics: [],
      kind: "still",
      frame,
      contentHash: sha256Prefixed(`still:${frame}`) as `sha256:${string}`,
      format: "png",
    };
  },
  async renderRange(startFrame: number, endFrame: number) {
    return {
      rendererId: "remotion",
      rendererVersion: "test-1.0.0",
      preview_mode: "same_pipeline_lowq",
      reference_eligible: true,
      diagnostics: [],
      kind: "frames",
      startFrame,
      endFrame,
      frames: [],
    };
  },
});

let tempDir: string;
let outputRoot: string;
let connection: ProjectStoreConnection;

function invocation(direction: string): CapabilityInvocationLike {
  return {
    capabilityId: "camera.move",
    version: "1.0.0",
    params: { direction, durationInFrames: CONFIG.durationInFrames },
    time: { atFrame: 0, durationInFrames: CONFIG.durationInFrames },
  };
}

async function frameHashes(
  invocations: readonly CapabilityInvocationLike[],
  run: number,
): Promise<string> {
  const resolved = resolveCapabilityEffects({
    invocations,
    bindingId: CORE_HOST_ID,
    registry,
  });
  const runRoot = join(outputRoot, `run-${run}`);
  mkdirSync(runRoot, { recursive: true });
  const adapter = createNativeRendererAdapter({
    outputRoot: runRoot,
    document: createDefaultNativeHostDocument(),
  });
  const output = (await adapter.renderRange(0, CONFIG.durationInFrames, {
    config: CONFIG,
    seed: SEED,
    effectInputProps: resolved.inputProps,
  })) as FramesAdapterOutput;
  return output.frames
    .slice()
    .sort((a, b) => a.frame - b.frame)
    .map((frame) => frame.contentHash)
    .join(",");
}

beforeAll(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "fp50-e2e-family-"));
  outputRoot = join(tempDir, "output");
  mkdirSync(outputRoot, { recursive: true });
  connection = openProjectStore(join(tempDir, "store.sqlite"));
  runMigrations(connection);
  await createProjectCommandApi(connection).createProject({
    id: PROJECT_ID,
    composition: { ...CONFIG },
    seed: SEED,
  });
});

afterAll(() => {
  connection.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("FP50 real-stack single-instance family rule", () => {
  it("the second camera_move is the one drawn", async () => {
    const facade = createAgentFacade({
      connection,
      adapters: [selectionAdapter],
      exportInvoker: async () => {
        throw new Error("export is not expected in this suite");
      },
      artifactProbe: async () => {
        throw new Error("probe is not expected in this suite");
      },
      outputSpec: { outputPath: join(tempDir, "out.mp4"), format: "mp4" },
      finalArtifactDirectory: tempDir,
      toolchainVersion: "node-test",
      now: () => 0,
    });

    const headOf = (): string => getProjectHead(connection, PROJECT_ID)?.revisionId ?? "";

    const created = await facade.createShot(
      { projectId: PROJECT_ID, headRevisionId: headOf() },
      { durationFrames: CONFIG.durationInFrames },
    );
    const shotId = created.shot.id;

    await facade.cameraMove(
      { projectId: PROJECT_ID, headRevisionId: created.headRevisionId },
      { shotId, direction: "push", durationFrames: CONFIG.durationInFrames },
    );
    const afterSecond = await facade.cameraMove(
      { projectId: PROJECT_ID, headRevisionId: headOf() },
      { shotId, direction: "pull", durationFrames: CONFIG.durationInFrames },
    );

    // Exactly one camera.move invocation survives, holding the SECOND call.
    const capability = afterSecond.shot.capability ?? [];
    const cameraRows = capability.filter((entry) => entry.capabilityId === "camera.move");
    expect(cameraRows).toHaveLength(1);
    expect(cameraRows[0]?.params).toMatchObject({ direction: "pull" });

    const persisted = await frameHashes(cameraRows as readonly CapabilityInvocationLike[], 0);
    const pull = await frameHashes([invocation("pull")], 1);
    const push = await frameHashes([invocation("push")], 2);

    expect(persisted).toBe(pull);
    expect(persisted).not.toBe(push);
    process.stdout.write(
      `[FP50-E2E] ${JSON.stringify({
        occurrences: cameraRows.length,
        persistedEqualsPull: persisted === pull,
        persistedDiffersFromPush: persisted !== push,
      })}\n`,
    );
  }, 900_000);
});
