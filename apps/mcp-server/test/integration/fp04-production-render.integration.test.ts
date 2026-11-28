// FP04-production-assembly-renderstep — real Chrome + real Remotion end-to-end
// (ACR-FACTORY-FP04-001 §6 items 1, 2, 5, 6; node FP04 §10).
//
// Env-gated on `REMOTION_E2E=1` (needs a downloaded browser and is slow), like
// the N05-02 integration test. It drives the ZERO-ARGUMENT production root with
// no adapter/renderStep injection: `create_shot` then `render` produces real
// frame artifacts through the real FP02 resolver, real materialization and the
// real Remotion adapter. Only the kinocut export half is substituted by the
// shared harness invoker (that half is FP06's end-to-end); the render half is
// real and the receipt's `renderedArtifacts` are the real frame hashes.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ArtifactProbePort } from "@motion/core";
import { createHarnessExportInvoker } from "@motion/test-support/n05-e2e";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMcpServerRuntime, type McpServerRuntime } from "../../src/index.js";

const enabled = process.env["REMOTION_E2E"] === "1";

const unusedProbe: ArtifactProbePort = async () => {
  throw new Error("artifact probe is not expected in the FP04 render suite");
};

describe.skipIf(!enabled)("FP04 zero-argument production render (real Chrome + Remotion)", () => {
  let dataDir: string;
  let runtime: McpServerRuntime;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "fp04-render-"));
    const exportInvoker = createHarnessExportInvoker("fp04");
    runtime = await createMcpServerRuntime({
      env: {},
      dataDir,
      dbPath: join(dataDir, "store.sqlite"),
      projectComposition: { width: 320, height: 240, fps: 30, durationInFrames: 30 },
      projectSeed: 7,
      exportInvoker: exportInvoker.invoker,
      artifactProbe: unusedProbe,
      outputDirectory: join(dataDir, "artifacts"),
    });
  });

  afterEach(async () => {
    await runtime.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("create_shot then render produces files with non-trivial frame hashes", async () => {
    expect(runtime.status().adapterCount).toBe(1);
    expect(runtime.status().hasRenderStep).toBe(true);

    const head = runtime.facade.readSessionHead({ projectId: runtime.projectId, headRevisionId: "" });
    const created = await runtime.facade.createShot(
      { projectId: runtime.projectId, headRevisionId: head ?? "" },
      { durationFrames: 4 },
    );
    const shot = created.shot;

    const outcome = await runtime.facade.renderTarget(
      { projectId: runtime.projectId, headRevisionId: created.headRevisionId },
      { targetRef: `shot:${shot.id}`, mode: "export" },
    );

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) {
      throw new Error(`render failed at ${outcome.stage}: ${outcome.reason}`);
    }
    expect(outcome.receipt.renderedArtifacts).toHaveLength(4);
    expect(new Set(outcome.receipt.renderedArtifacts).size).toBeGreaterThan(1);
    for (const hash of outcome.receipt.renderedArtifacts) {
      expect(hash).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
  }, 300_000);
});
