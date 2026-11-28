// FP04-production-assembly-renderstep — zero-argument production assembly suite
// (ACR-FACTORY-FP04-001 §6 item 1; node FP04 §9/§10).
//
// Proves that the zero-argument composition root registers the default Remotion
// adapter and a real RenderStep with NO test injection, that the frozen 9-tool
// surface is unchanged, and that `create_shot` binds a new Shot to the admitted
// shipped document rather than the legacy synthetic ref. The real Chrome +
// Remotion render is the env-gated sibling suite.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sha256Prefixed } from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMcpServerRuntime, type McpServerRuntime } from "../../src/index.js";

let dataDir: string;
let runtime: McpServerRuntime;

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "fp04-assembly-"));
  runtime = await createMcpServerRuntime({
    env: {},
    dataDir,
    dbPath: join(dataDir, "store.sqlite"),
    projectComposition: { width: 320, height: 240, fps: 30, durationInFrames: 30 },
    projectSeed: 7,
  });
});

afterEach(async () => {
  await runtime.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe("FP04 zero-argument production assembly", () => {
  it("registers the default adapter and RenderStep with no injection", () => {
    const status = runtime.status();
    expect(status.adapterCount).toBe(1);
    expect(status.hasRenderStep).toBe(true);
    expect(status.toolCount).toBe(9);
  });

  it("create_shot binds to the admitted shipped document, not the synthetic ref", async () => {
    const head = runtime.facade.readSessionHead({
      projectId: runtime.projectId,
      headRevisionId: "",
    });
    const created = await runtime.facade.createShot(
      { projectId: runtime.projectId, headRevisionId: head ?? "" },
      { durationFrames: 4 },
    );

    const { shot } = created;
    expect(shot.renderer.rendererId).toBe("remotion");
    expect(shot.renderer.document.kind).toBe("native-composition");
    expect(shot.renderer.document.ref).toMatch(/^sha256:[0-9a-f]{64}$/);
    const synthetic = sha256Prefixed(`core-agent-facade:initial-document:${shot.id}:remotion`);
    expect(shot.renderer.document.ref).not.toBe(synthetic);
  });

  it("explicit adapter/renderStep configuration disables the default assembly", async () => {
    const injectedDir = mkdtempSync(join(tmpdir(), "fp04-assembly-injected-"));
    const injected = await createMcpServerRuntime({
      env: {},
      dataDir: injectedDir,
      dbPath: join(injectedDir, "store.sqlite"),
      projectComposition: { width: 320, height: 240, fps: 30, durationInFrames: 30 },
      projectSeed: 7,
      adapters: [],
      renderStep: async () => [],
    });
    try {
      const status = injected.status();
      expect(status.adapterCount).toBe(0);
      expect(status.hasRenderStep).toBe(true);

      const head = injected.facade.readSessionHead({
        projectId: injected.projectId,
        headRevisionId: "",
      });
      // No default binding seam: create_shot would fail renderer selection with
      // an empty adapter list, exactly as before this node.
      await expect(
        injected.facade.createShot(
          { projectId: injected.projectId, headRevisionId: head ?? "" },
          { durationFrames: 4 },
        ),
      ).rejects.toMatchObject({ name: "RendererUnavailableError" });
    } finally {
      await injected.close();
      rmSync(injectedDir, { recursive: true, force: true });
    }
  });
});
