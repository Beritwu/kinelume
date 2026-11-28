import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeStudioSceneEdit } from "@motion/core";
import { createStdioKinocutTransport } from "@motion/export-ffmpeg";
import { ingestAsset, openProjectStore } from "@motion/project-store";
import { describe, expect, it } from "vitest";
import { writeSolidPng } from "../../../../packages/export-ffmpeg/test/helpers/png.js";
import { decodePngRgba } from "@motion/renderer-native/testing/png";
import { createMcpServerRuntime } from "../../src/index.js";

describe.skipIf(process.env.KINOCUT_E2E !== "1")(
  "Studio media timeline on the production renderer",
  () => {
    it("splits and retimes admitted video, composites a second visual lane and exports a placed WAV clip", async () => {
      const root = mkdtempSync(join(tmpdir(), "studio-media-"));
      const dbPath = join(root, "project.sqlite"),
        casRoot = join(root, "cas");
      const fps = 10,
        durationInFrames = 8,
        width = 64,
        height = 64;
      const runtime = await createMcpServerRuntime({
        dataDir: root,
        dbPath,
        projectComposition: { width, height, fps, durationInFrames },
      });
      const db = openProjectStore(dbPath);
      try {
        const kino = createStdioKinocutTransport({ tempDir: root });
        const limits = { timeoutMs: 120000, maxStdoutBytes: 2097152, maxStderrBytes: 2097152 };
        const red = join(root, "red.png"),
          blue = join(root, "blue.png"),
          video = join(root, "color.mp4"),
          wave = join(root, "tone.wav");
        writeSolidPng(red, width, height, [255, 0, 0]);
        writeSolidPng(blue, width, height, [0, 0, 255]);
        const generated = await kino.imageSequence({
          operation: "image-sequence",
          framePaths: [red, red, blue, blue, red, red, blue, blue],
          fps,
          outputPath: video,
          ...limits,
        });
        expect(generated.exitCode, generated.stderr).toBe(0);
        const wav = Buffer.alloc(44 + 16000);
        wav.write("RIFF");
        wav.writeUInt32LE(wav.length - 8, 4);
        wav.write("WAVEfmt ", 8);
        wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20);
        wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(8000, 24);
        wav.writeUInt32LE(16000, 28);
        wav.writeUInt16LE(2, 32);
        wav.writeUInt16LE(16, 34);
        wav.write("data", 36);
        wav.writeUInt32LE(16000, 40);
        for (let i = 0; i < 8000; i++)
          wav.writeInt16LE(
            Math.round(12000 * Math.sin((i * 2 * Math.PI * 440) / 8000)),
            44 + 2 * i,
          );
        writeFileSync(wave, wav);
        const projectId = runtime.projectId;
        const admit = (source: string, declaredKind: "image" | "audio" | "video") =>
          ingestAsset(
            db,
            casRoot,
            { projectId, source, declaredKind, license: "CC0" },
            { allowedSourceRoots: [root] },
          ).ref;
        const ref = admit(video, "video"),
          still = admit(red, "image"),
          sound = admit(wave, "audio");
        const head = runtime.facade.readSessionHead({ projectId, headRevisionId: "" }) ?? "";
        const { shot, headRevisionId } = await runtime.facade.createShot(
          { projectId, headRevisionId: head },
          { durationFrames: durationInFrames },
        );
        const layer = (
          layerId: string,
          sourceRef: string,
          mediaKind: string,
          inFrame: number,
          outFrame: number,
          track: number,
          w = width,
          h = height,
        ) => ({
          t: "layer.add",
          comp: "main",
          layer: {
            layerId,
            kind: "media",
            inFrame,
            outFrame,
            transform: {},
            effects: [],
            source: {
              sourceRef,
              mediaKind,
              sourceIn: 0,
              sourceOut: (outFrame - inFrame) * 1000,
              rateMilli: 1000,
              track,
              w,
              h,
            },
          },
        });
        const edit = await executeStudioSceneEdit(db, {
          projectId,
          casRoot,
          expectedRevision: headRevisionId,
          shotId: shot.id,
          opId: "media-test",
          initStarter: true,
          ops: [
            layer("base", ref, "video", 0, 8, 1),
            layer("overlay", still, "image", 2, 4, 2, 12, 12),
            layer("tone", sound, "audio", 0, 6, 1),
            { t: "clip.split", comp: "main", layerId: "base", frame: 4, rightId: "right" },
            { t: "clip.trim", comp: "main", layerId: "right", inFrame: 5, outFrame: 8 },
            { t: "clip.speed", comp: "main", layerId: "right", rate: 1.5 },
            { t: "clip.move", comp: "main", layerId: "right", inFrame: 4, track: 2 },
            { t: "clip.speed", comp: "main", layerId: "tone", rate: 2 },
            { t: "clip.move", comp: "main", layerId: "tone", inFrame: 1, track: 3 },
          ],
        });
        expect(edit.ok, JSON.stringify(edit.conflicts)).toBe(true);
        const outcome = await runtime.facade.exportProject({
          projectId,
          headRevisionId: edit.headRevisionId,
        });
        expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
        if (!outcome.ok) throw new Error(outcome.reason);
        const path = outcome.receipt.finalArtifact.path;
        const probe = await kino.probe({
          operation: "info",
          inputPath: path,
          exact: true,
          ...limits,
        });
        expect(probe.exitCode, probe.stderr).toBe(0);
        expect(JSON.parse(probe.stdout).data.frame_count).toBe(8);
        expect(outcome.receipt.audio?.outputAudioTrackCount).toBe(1);
        const observations = [];
        for (const frame of [0, 2, 4, 5]) {
          const framePath = join(root, `check-${frame}.png`);
          const extracted = await kino.extractFrame({
            operation: "extract-frame",
            inputPath: path,
            outputPath: framePath,
            timeSeconds: frame / fps,
            ...limits,
          });
          expect(extracted.exitCode, extracted.stderr).toBe(0);
          const img = decodePngRgba(readFileSync(framePath));
          const pixel = (x: number, y: number) =>
            Array.from(img.rgba.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
          observations.push({ frame, center: pixel(32, 32), corner: pixel(4, 4) });
        }
        expect(observations.map((o) => o.center[0]! > o.center[2]!)).toEqual([
          true,
          false,
          true,
          false,
        ]);
        expect(observations[1]!.corner[0]).toBeGreaterThan(150);
        const evidence = process.env.VIDEO_MASTER_MEDIA_EVIDENCE;
        if (evidence) {
          mkdirSync(evidence, { recursive: true });
          copyFileSync(path, join(evidence, "edited.mp4"));
          writeFileSync(
            join(evidence, "receipt.json"),
            JSON.stringify(
              {
                artifact: outcome.receipt.finalArtifact,
                observations,
                probe: JSON.parse(probe.stdout).data,
                audio: outcome.receipt.audio,
              },
              null,
              2,
            ),
          );
        }
      } finally {
        db.close();
        await runtime.close();
        rmSync(root, { recursive: true, force: true });
      }
    }, 300000);
  },
);
