// FP51-FIX-01 part A §10 test 2 (real stack): export a >90-frame shot through
// the ZERO-ARGUMENT production root (real Chrome + Remotion render, real
// kinocut encode), then validate its `artifact:` target. The target must be
// judged against the producing shot, not the 90-frame default composition.
//
// Gated on REMOTION_E2E=1 (real browser) and KINOCUT_E2E=1 (real encode).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMcpServerRuntime, type McpServerRuntime } from "../../src/index.js";

const enabled = process.env["REMOTION_E2E"] === "1" && process.env["KINOCUT_E2E"] === "1";

const SHOT_FRAMES = 120;
const COMPOSITION = { width: 320, height: 240, fps: 30, durationInFrames: 90 } as const;

describe.skipIf(!enabled)("FP51-FIX-01 real export then artifact validate", () => {
  let dataDir: string;
  let runtime: McpServerRuntime;

  beforeEach(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "fp51fix-export-"));
    runtime = await createMcpServerRuntime({
      env: {},
      dataDir,
      dbPath: join(dataDir, "store.sqlite"),
      projectComposition: COMPOSITION,
      projectSeed: 7,
      outputDirectory: join(dataDir, "artifacts"),
    });
  });

  afterEach(async () => {
    await runtime.close();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  });

  it(
    "validates the exported artifact against the producing shot (D3/D6) and matches the shot target",
    async () => {
      const head = runtime.facade.readSessionHead({
        projectId: runtime.projectId,
        headRevisionId: "",
      });
      const created = await runtime.facade.createShot(
        { projectId: runtime.projectId, headRevisionId: head ?? "" },
        { durationFrames: SHOT_FRAMES },
      );

      const outcome = await runtime.facade.renderTarget(
        { projectId: runtime.projectId, headRevisionId: created.headRevisionId },
        { targetRef: `shot:${created.shot.id}`, mode: "export" },
      );
      expect(outcome.ok, outcome.ok ? "" : `${outcome.stage}: ${outcome.reason}`).toBe(true);
      if (!outcome.ok) throw new Error(`${outcome.stage}: ${outcome.reason}`);
      const finalArtifactId = outcome.receipt.finalArtifact.contentHash;
      process.stdout.write(
        `[FP51-FIX-01 export] shot=${SHOT_FRAMES} artifact=${finalArtifactId} ` +
          `frames=${outcome.receipt.finalArtifact.durationSeconds}\n`,
      );

      const artifactRun = await runtime.facade.validateTarget(
        { projectId: runtime.projectId, headRevisionId: created.headRevisionId },
        { targetRef: `artifact:${finalArtifactId}` },
      );
      const byId = new Map(artifactRun.entries.map((entry) => [entry.id, entry]));
      expect(byId.get("D3")?.confidence).toBe("clean");
      expect(byId.get("D6")?.confidence).toBe("clean");

      const shotRun = await runtime.facade.validateTarget(
        { projectId: runtime.projectId, headRevisionId: created.headRevisionId },
        { targetRef: `shot:${created.shot.id}` },
      );
      expect(artifactRun.entries).toEqual(shotRun.entries);
      expect(artifactRun.verdict).toBe(shotRun.verdict);
    },
    1_800_000,
  );
});
