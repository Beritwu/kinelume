import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { encodePng } from "@motion/core";
import { createStdioKinocutTransport } from "@motion/export-ffmpeg";
import { expect, it } from "vitest";

import { createMcpServerRuntime } from "../../src/composition/root.js";
import { compareReference, rebuildReference } from "../../src/skills/reference-recreate.js";

it.skipIf(process.env.KINOCUT_E2E !== "1" || process.env.REMOTION_E2E !== "1")(
  "detects a measured cut, re-exports editable shots and matches two real reference frames",
  { timeout: 240_000 },
  async () => {
    const evidenceRoot = process.env.VIDEO_MASTER_REFERENCE_EVIDENCE_DIR;
    if (evidenceRoot) await mkdir(evidenceRoot, { recursive: true });
    const directory = await mkdtemp(join(evidenceRoot ?? tmpdir(), "reference-real-"));
    try {
      const frames = [];
      for (let index = 0; index < 16; index++) {
        const gray = index < 8 ? 0 : 255;
        const rgba = new Uint8Array(48 * 32 * 4).fill(gray);
        for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
        const left = index < 8 ? Math.floor(index / 3) * 4 : 32;
        for (let y = 8; y < 16; y++) {
          for (let x = left; x < left + 8; x++) {
            rgba.set(index < 8 ? [192, 64, 64] : [32, 96, 160], 4 * (48 * y + x));
          }
        }
        const frame = join(directory, `input-${index}.png`);
        await writeFile(frame, encodePng({ width: 48, height: 32, rgba }));
        frames.push(frame);
      }
      const input = join(directory, "reference.mp4");
      const transport = createStdioKinocutTransport();
      const encoded = await transport.imageSequence!({
        operation: "image-sequence",
        framePaths: frames,
        fps: 24,
        outputPath: input,
        timeoutMs: 30_000,
        maxStdoutBytes: 1024 * 1024,
        maxStderrBytes: 64 * 1024,
      });
      expect(encoded.exitCode, encoded.stderr).toBe(0);
      const dataDir = join(directory, "project");
      const report = await rebuildReference(input, dataDir);
      expect(report.shots.map((shot) => shot.editableLayerCount)).toEqual([2, 2]);
      expect(report.shots.map((shot) => shot.movingLayerIds)).toEqual([["region-2"], []]);
      expect(report.shots.map((s) => [s.sourceStart, s.sourceEnd])).toEqual([
        [0, 8],
        [8, 16],
      ]);
      const runtime = await createMcpServerRuntime({
        dataDir,
        projectComposition: report.composition,
      });
      try {
        const project = await runtime.facade.exportProject!({
          projectId: report.projectId,
          headRevisionId: report.revisionId,
        });
        if (!project.ok) throw new Error(project.reason);
        if (evidenceRoot) {
          await writeFile(
            join(directory, "export-receipt.json"),
            JSON.stringify(project.receipt, null, 2) + "\n",
          );
        }
        const measured = await compareReference(
          dataDir,
          project.receipt.finalArtifact.path,
          join(directory, "review"),
        );
        expect(measured.map((row) => row.referenceFrame)).toEqual([3, 11]);
        expect(measured.every((row) => row.rgbMeanAbsoluteError < 0.03)).toBe(true);
      } finally {
        await runtime.close();
      }
    } finally {
      if (!evidenceRoot) await rm(directory, { recursive: true, force: true });
    }
  },
);
