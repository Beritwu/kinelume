// FP26-sequence-assembly-transitions — the real-stack project assembly suite.
//
// Authority:
//   - docs/construction/VM-FACTORY-001/FP26-sequence-assembly-transitions.md
//     §2/§6/§10/§11 and ACR-FACTORY-FP26-001 (APPROVED 2026-10-15) §6 items 1–4.
//
// This suite drives the ZERO-ARGUMENT production root (real Remotion adapter +
// real materializing render step + real kinocut export transport + real FP05
// probe), exactly like FP06, and calls the FP26 project-level entry
// `facade.exportProject` (a programmatic, non model-visible path — no new tool).
// The only external requirement is `KINOCUT_BIN` (the supported 1.16.1 exact-
// probe build) and the pinned Chrome for Testing; a missing stack fails closed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createProjectCommandApi } from "@motion/core";
import { getProjectHead, openProjectStore } from "@motion/project-store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMcpServerRuntime, type McpServerRuntime } from "../../src/index.js";

const COMPOSITION = { width: 320, height: 240, fps: 25, durationInFrames: 21 } as const;
const SHOT_FRAMES = 8;
const SEED = 7;

function requireKinocutBin(): string {
  const bin = process.env["KINOCUT_BIN"]?.trim();
  if (bin === undefined || bin.length === 0 || !existsSync(bin)) {
    throw new Error("FP26 requires KINOCUT_BIN to point at the supported kinocut 1.16.1 exact-probe build.");
  }
  return bin;
}

interface KinocutFacts {
  frameCount: number;
  rFrameRate: string;
  width: number;
  height: number;
  codec: string;
  duration: number;
}

function oracleProbe(kinocutBin: string, artifactPath: string): KinocutFacts {
  const result = spawnSync(kinocutBin, ["--format", "json", "info", artifactPath, "--exact"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`oracle probe failed (${result.status}): ${result.stderr}`);
  }
  const parsed = JSON.parse(result.stdout) as {
    success: boolean;
    data: { frame_count: number; r_frame_rate: string; width: number; height: number; codec: string; duration: number };
  };
  expect(parsed.success).toBe(true);
  return {
    frameCount: parsed.data.frame_count,
    rFrameRate: parsed.data.r_frame_rate,
    width: parsed.data.width,
    height: parsed.data.height,
    codec: parsed.data.codec,
    duration: parsed.data.duration,
  };
}

let dataDir: string;
let runtime: McpServerRuntime;

async function openRuntime(dir: string): Promise<McpServerRuntime> {
  return createMcpServerRuntime({
    dataDir: dir,
    dbPath: join(dir, "store.sqlite"),
    outputDirectory: join(dir, "artifacts"),
    projectComposition: COMPOSITION,
    projectSeed: SEED,
  });
}

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "fp26-real-e2e-"));
  runtime = await openRuntime(dataDir);
});

afterEach(async () => {
  await runtime.close();
  rmSync(dataDir, { recursive: true, force: true });
});

/**
 * Create `count` shots through the real facade `createShot` (so each binds the
 * admitted default Remotion document), then patch their explicit frame spans and
 * boundary transitions directly through the command API (the facade has no
 * transitionOut entry by design — no new model-visible tool).
 */
async function seedShots(
  layout: readonly { startFrame: number; durationInFrames: number; transitionTo?: { index: number; kind: "crossfade" | "push-left" | "whip-pan"; overlapFrames: number } }[],
): Promise<{ projectId: string; shots: { id: string; ref: string }[]; head: string }> {
  const projectId = runtime.projectId;
  const facade = runtime.facade;
  const shots: { id: string; ref: string }[] = [];
  let head = facade.readSessionHead({ projectId, headRevisionId: "" }) ?? "";
  for (let i = 0; i < layout.length; i += 1) {
    const created = await facade.createShot({ projectId, headRevisionId: head }, { durationFrames: SHOT_FRAMES });
    head = created.headRevisionId;
    shots.push({ id: created.shot.id, ref: created.shot.renderer.document.ref });
  }

  const connection = openProjectStore(join(dataDir, "store.sqlite"));
  try {
    const api = createProjectCommandApi(connection);
    for (let i = 0; i < layout.length; i += 1) {
      const entry = layout[i]!;
      const shot = shots[i]!;
      const transitionOut =
        entry.transitionTo === undefined
          ? undefined
          : {
              toShotId: shots[entry.transitionTo.index]!.id,
              kind: entry.transitionTo.kind,
              overlapFrames: entry.transitionTo.overlapFrames,
            };
      await api.updateShot({
        shotId: shot.id,
        patch: {
          time: { startFrame: entry.startFrame, durationInFrames: entry.durationInFrames },
          ...(transitionOut !== undefined ? { transitionOut } : {}),
        },
        expectedHeadRevisionId: head,
      });
    }
    const finalHead = getProjectHead(connection, projectId)?.revisionId ?? head;
    return { projectId, shots, head: finalHead };
  } finally {
    connection.close();
  }
}

describe("FP26 positive — one project-level delivery for a multi-shot lesson", () => {
  it(
    "exports ONE MP4 whose probed frames equal the normalized sequence, with a project receipt",
    async () => {
      const kinocutBin = requireKinocutBin();
      const status = runtime.status();
      expect(status.hasRenderStep).toBe(true);
      expect(status.hasExportInvoker).toBe(true);
      expect(status.toolCount).toBe(9);

      const { projectId, shots, head } = await seedShots([
        { startFrame: 0, durationInFrames: SHOT_FRAMES, transitionTo: { index: 1, kind: "crossfade", overlapFrames: 2 } },
        { startFrame: 6, durationInFrames: SHOT_FRAMES, transitionTo: { index: 2, kind: "crossfade", overlapFrames: 1 } },
        { startFrame: 13, durationInFrames: SHOT_FRAMES },
      ]);

      expect(runtime.facade.exportProject).toBeTypeOf("function");
      const outcome = await runtime.facade.exportProject!({ projectId, headRevisionId: head });
      if (!outcome.ok) {
        throw new Error(`exportProject failed at ${outcome.stage}: ${outcome.reason}\n${JSON.stringify(outcome)}`);
      }
      const receipt = outcome.receipt;

      // normalized total = (8-2) + (8-1) + 8 = 21
      expect(receipt.totalFrames).toBe(21);
      expect(receipt.fps).toBe(25);
      expect(receipt.shots.map((s) => s.shotId)).toEqual(shots.map((s) => s.id));
      expect(receipt.shots.map((s) => s.deliveryStartFrame)).toEqual([0, 6, 13]);
      expect(receipt.shots[0]?.transitionOut).toMatchObject({ kind: "crossfade", overlapFrames: 2 });
      expect(receipt.shots[1]?.transitionOut).toMatchObject({ kind: "crossfade", overlapFrames: 1 });
      expect(receipt.shots.every((s) => s.compositionId.startsWith("sha256:"))).toBe(true);
      expect(receipt.kinocut.kinocutVersion).toBe("1.16.1");
      expect(existsSync(receipt.finalArtifact.path)).toBe(true);

      // A single delivery: exactly one MP4 published into the output directory.
      const outputDir = join(dataDir, "artifacts");
      const mp4s = readdirSync(outputDir).filter((name) => name.endsWith(".mp4"));
      expect(mp4s).toHaveLength(1);

      // Independent oracle: the published bytes really carry the normalized frames.
      const facts = oracleProbe(kinocutBin, receipt.finalArtifact.path);
      expect(facts.frameCount).toBe(21);
      expect(facts.rFrameRate).toBe("25/1");
      expect(facts.width).toBe(COMPOSITION.width);
      expect(facts.height).toBe(COMPOSITION.height);
      expect(facts.codec).toBe("h264");
      expect(Math.abs(facts.duration - 21 / COMPOSITION.fps)).toBeLessThanOrEqual(1 / COMPOSITION.fps + 1e-9);

      process.stdout.write(
        `[FP26-E2E] ${JSON.stringify({
          shots: shots.map((s) => s.id),
          totalFrames: receipt.totalFrames,
          finalArtifact: receipt.finalArtifact.contentHash,
          oracle: facts,
          kinocut: receipt.kinocut.kinocutVersion,
        })}\n`,
      );
    },
    900_000,
  );
});

describe("FP26 negative — an invalid sequence fails closed BEFORE any render", () => {
  it(
    "refuses a gapped sequence with EXPORT_PROJECT_SEQUENCE_REJECTED and publishes nothing",
    async () => {
      requireKinocutBin();
      const { projectId, shots } = await seedShots([
        { startFrame: 0, durationInFrames: SHOT_FRAMES },
        { startFrame: 4, durationInFrames: SHOT_FRAMES }, // overlap with no declared transition
        { startFrame: 20, durationInFrames: SHOT_FRAMES }, // gap
      ]);
      void shots;

      const connection = openProjectStore(join(dataDir, "store.sqlite"));
      let head: string;
      try {
        head = getProjectHead(connection, projectId)?.revisionId ?? "";
      } finally {
        connection.close();
      }

      const before = readdirSync(join(dataDir, "artifacts")).filter((n) => n.endsWith(".mp4")).length;
      const outcome = await runtime.facade.exportProject!({ projectId, headRevisionId: head });
      expect(outcome.ok).toBe(false);
      if (outcome.ok) return;
      expect(outcome.stage).toBe("validate");
      expect(outcome.reason).toBe("EXPORT_PROJECT_SEQUENCE_REJECTED");
      const after = readdirSync(join(dataDir, "artifacts")).filter((n) => n.endsWith(".mp4")).length;
      expect(after).toBe(before);
    },
    120_000,
  );
});

describe("FP26 regression — shots without a transition still export as one contiguous delivery", () => {
  it(
    "exports two contiguous shots with no transitionOut through the same project-level path",
    async () => {
      const kinocutBin = requireKinocutBin();
      const { projectId, shots, head } = await seedShots([
        { startFrame: 0, durationInFrames: SHOT_FRAMES },
        { startFrame: SHOT_FRAMES, durationInFrames: SHOT_FRAMES },
      ]);
      const outcome = await runtime.facade.exportProject!({ projectId, headRevisionId: head });
      if (!outcome.ok) {
        throw new Error(`exportProject failed at ${outcome.stage}: ${outcome.reason}`);
      }
      expect(outcome.receipt.totalFrames).toBe(16);
      expect(outcome.receipt.shots.map((s) => s.shotId)).toEqual(shots.map((s) => s.id));
      expect(outcome.receipt.shots.every((s) => s.transitionOut === null)).toBe(true);
      const facts = oracleProbe(kinocutBin, outcome.receipt.finalArtifact.path);
      expect(facts.frameCount).toBe(16);
    },
    900_000,
  );
});
