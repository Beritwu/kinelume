import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { encodePng, normalizeSequence } from "@motion/core";
import { readStudioSceneState } from "@motion/core";
import { createStdioKinocutTransport, type KinocutRawResult } from "@motion/export-ffmpeg";
import { openProjectStore } from "@motion/project-store";
import { afterEach, describe, expect, it } from "vitest";

import { rebuildReference } from "./reference-recreate.js";
import {
  draftReferenceScene,
  fitReferenceMotion,
  frameDifference,
  referenceShotList,
} from "./reference-storyboard.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function flatImage(red: number) {
  const width = 48;
  const height = 32;
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = red;
    rgba[i + 3] = 255;
  }
  return { width, height, rgba };
}

const timing = { width: 48, height: 32, frameCount: 16, numerator: 24, denominator: 1 };
const success: KinocutRawResult = {
  command: "kino",
  argv: [],
  kinocutVersion: "1.16.1",
  timedOut: false,
  exitCode: 0,
  stdout: "",
  stderr: "",
  stdoutBytes: 0,
  stderrBytes: 0,
  wallClockMs: 0,
  capabilities: { exactProbe: true },
};

describe("reference-video reconstruction", () => {
  it("preserves fractional-rate source addresses and contiguous project-frame intervals", () => {
    const result = referenceShotList(
      { ...timing, numerator: 30000, denominator: 1001, frameCount: 2000 },
      [0, 1000, 1000],
    );
    expect(result.fps).toBe(30);
    expect(result.shots.map((s) => [s.startFrame, s.endFrame])).toEqual([
      [0, 1001],
      [1001, 2002],
    ]);
    expect(result.shots[1]!.referenceFrame).toBe(1499);
    expect(() => referenceShotList(timing, [-1])).toThrow();
  });

  it("merges a flat sampled field into a single editable shape and measures RGB difference", () => {
    const red = flatImage(255);
    const scene = draftReferenceScene(red, 24, 8);
    expect(scene.compositions.main!.layers).toHaveLength(1);
    expect(scene.compositions.main!.layers[0]!.source).toMatchObject({
      w: 48,
      h: 32,
      fill: "#ff0000",
    });
    expect(frameDifference(red, flatImage(0))).toBeCloseTo(1 / 3);
  });

  it("rebuilds a moving rectangular subject with native position keyframes", () => {
    function sceneAt(left: number) {
      const image = flatImage(0);
      for (let y = 8; y < 16; y++)
        for (let x = left; x < left + 8; x++) {
          image.rgba[(y * image.width + x) * 4] = 210 + left / 2;
        }
      return draftReferenceScene(image, 24, 9);
    }
    const samples = [0, 4, 8].map((frame) => ({ frame, scene: sceneAt(frame * 2) }));
    const scene = fitReferenceMotion(samples[1]!.scene, samples);
    expect(scene.compositions.main!.layers[1]!.transform.position).toMatchObject({
      kind: "keyframes",
      keys: [
        { frame: 0, value: [0, 8] },
        { frame: 4, value: [8, 8] },
        { frame: 8, value: [16, 8] },
      ],
    });
  });

  it("writes two editable shots through the production facade and rolls back an incomplete draft", async () => {
    const root = await mkdtemp(join(tmpdir(), "reference-recreate-"));
    roots.push(root);
    const input = join(root, "video.mp4");
    const directory = join(root, "draft");
    await writeFile(input, "synthetic transport fixture");
    const transport = {
      ...createStdioKinocutTransport(),
      async probe() {
        return {
          ...success,
          stdout: JSON.stringify({
            success: true,
            data: {
              width: 48,
              height: 32,
              frame_count: 16,
              frame_count_source: "decoded",
              r_frame_rate: "24/1",
              avg_frame_rate: "24/1",
            },
          }),
        };
      },
      async detectScenes() {
        return [0, 8];
      },
      async extractFrame({ timeSeconds, outputPath }: { timeSeconds: number; outputPath: string }) {
        await writeFile(outputPath, encodePng(flatImage(timeSeconds < 8 / 24 ? 128 : 255)));
        return success;
      },
    };
    const report = await rebuildReference(input, directory, transport);
    expect(report.shots.map((s) => [s.startFrame, s.endFrame])).toEqual([
      [0, 8],
      [8, 16],
    ]);
    expect(JSON.parse(await readFile(join(directory, "reference.json"), "utf8")).revisionId).toBe(
      report.revisionId,
    );
    const db = openProjectStore(join(directory, "motion-mcp.sqlite"));
    try {
      expect(normalizeSequence(db, report.projectId).ok).toBe(true);
      const state = await readStudioSceneState(db, {
        projectId: report.projectId,
        casRoot: join(directory, "cas"),
        shotId: report.shots[1]!.shotId,
      });
      expect(state.scene?.compositions.main!.layers[0]!.source).toMatchObject({ fill: "#ff0000" });
    } finally {
      db.close();
    }
    const failed = join(root, "failed");
    const flaky = {
      ...transport,
      async extractFrame(args: { timeSeconds: number; outputPath: string }) {
        if (args.timeSeconds > 8 / 24) throw new Error("decode interrupted");
        return transport.extractFrame(args);
      },
    };
    await expect(rebuildReference(input, failed, flaky)).rejects.toThrow("decode interrupted");
    await expect(stat(failed)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(rebuildReference(input, directory, transport)).rejects.toThrow("already exists");
  });
});
