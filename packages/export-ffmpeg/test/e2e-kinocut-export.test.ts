// N05-04 §10 test — real rendered-artifact + frame-evidence e2e.
//
// Gated by `KINOCUT_E2E=1` so the default `pnpm test` regression does not depend
// on a kinocut installation. When enabled it performs a REAL on-demand kinocut
// call against a real (tiny) rendered picture and records the output content
// hash and first-frame evidence outside git (PROOF_PROTOCOL.md §5).
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { resolveKinocutCommand, createStdioKinocutTransport } from "../src/kinocut-transport.js";
import { exportViaKinocut } from "../src/export-kinocut.js";
import { sha256OfBuffer } from "../src/hash.js";
import { runBoundedProcess } from "../src/quota.js";
import type {
  KinocutInvocation,
  KinocutProbeInvocation,
  KinocutRawResult,
  KinocutTransport,
} from "../src/contracts.js";
import { writeSolidPng } from "./helpers/png.js";

const enabled = process.env.KINOCUT_E2E === "1";

describe.skipIf(!enabled)("N05-04 e2e — on-demand kinocut export", () => {
  it(
    "exports a real test shot through kinocut and records artifact + frame evidence",
    async () => {
      const workDir = mkdtempSync(join(tmpdir(), "n05-04-e2e-"));
      const artifactDir = join(tmpdir(), "n05-04-e2e-artifacts");
      mkdirSync(artifactDir, { recursive: true });

      const command = process.env.KINOCUT_BIN?.trim() || resolveKinocutCommand();

      const pngA = join(workDir, "a.png");
      const pngB = join(workDir, "b.png");
      writeSolidPng(pngA, 64, 64, [200, 40, 40]);
      writeSolidPng(pngB, 64, 64, [40, 80, 200]);

      // Build a real source picture through kinocut itself (no second FFmpeg
      // call point: this is the same package that owns the sole kinocut client).
      const source = join(workDir, "source.mp4");
      const created = await runBoundedProcess(
        command,
        ["--format", "json", "create-from-images", pngA, pngB, "-f", "5", "-o", source],
        {
          timeoutMs: 120_000,
          maxStdoutBytes: 4 * 1024 * 1024,
          maxStderrBytes: 4 * 1024 * 1024,
        },
      );
      if (created.exitCode !== 0) {
        throw new Error(`kinocut create-from-images failed: ${created.stderr}`);
      }
      const createdJson = JSON.parse(created.stdout.trim()) as { success?: boolean };
      expect(createdJson.success).toBe(true);
      expect(existsSync(source)).toBe(true);

      const output = join(workDir, "export.mp4");
      const result = await exportViaKinocut(
        {
          timeline: {
            width: 64,
            height: 64,
            tracks: [
              {
                type: "video",
                clips: [{ source, start: 0, trim_start: 0, duration: 0.4 }],
              },
            ],
            export: { format: "mp4", quality: "high" },
          },
          outputSpec: { outputPath: output, format: "mp4", quality: "high" },
        },
        {
          allowedRoots: [workDir],
          tempDir: workDir,
          timeoutMs: 120_000,
          transport: createStdioKinocutTransport({ command, tempDir: workDir }),
        },
      );

      expect(result.output.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(existsSync(output)).toBe(true);
      expect(result.output.sizeBytes).toBeGreaterThan(0);
      expect(result.invocation.kinocutVersion).toBeTruthy();

      const frameEvidence = result.frameEvidence;
      if (frameEvidence === null) {
        throw new Error("kinocut returned no first-frame evidence");
      }

      copyFileSync(output, join(artifactDir, "export.mp4"));
      const framePath = join(artifactDir, "first-frame.jpg");
      writeFileSync(framePath, Buffer.from(frameEvidence.data, "base64"));
      const frameHash = sha256OfBuffer(readFileSync(framePath));

      const evidence = {
        nodeId: "N05-04-ffmpeg-ondemand-export",
        kinocut: {
          command,
          version: result.invocation.kinocutVersion,
          argv: result.invocation.argv,
        },
        timelineHash: result.inputTimelineHash,
        output: {
          path: result.output.path,
          contentHash: result.output.contentHash,
          sizeBytes: result.output.sizeBytes,
          mimeType: result.output.mimeType,
          durationSeconds: result.output.durationSeconds,
          resolution: result.output.resolution,
          copiedTo: join(artifactDir, "export.mp4"),
        },
        frameEvidence: { path: framePath, contentHash: frameHash },
        resourceUsage: result.resourceUsage,
      };
      writeFileSync(
        join(artifactDir, "evidence.json"),
        JSON.stringify(evidence, null, 2),
      );
      process.stdout.write(`[N05-04-E2E] ${JSON.stringify(evidence)}\n`);

      expect(frameHash).toMatch(/^sha256:[0-9a-f]{64}$/);

      rmSync(workDir, { recursive: true, force: true });
    },
    240_000,
  );

  it(
    "rejects empty/fake/truncated artifacts using the REAL kinocut probe",
    async () => {
      const workDir = mkdtempSync(join(tmpdir(), "n05-04-e2e-probe-"));
      const command = process.env.KINOCUT_BIN?.trim() || resolveKinocutCommand();
      const stdio = createStdioKinocutTransport({ command, tempDir: workDir });

      // Build a REAL valid MP4 to compare against (and to feed the probe).
      const pngA = join(workDir, "a.png");
      const pngB = join(workDir, "b.png");
      writeSolidPng(pngA, 64, 64, [10, 200, 10]);
      writeSolidPng(pngB, 64, 64, [10, 10, 200]);
      const real = join(workDir, "real.mp4");
      const created = await runBoundedProcess(
        command,
        ["--format", "json", "create-from-images", pngA, pngB, "-f", "5", "-o", real],
        { timeoutMs: 120_000, maxStdoutBytes: 4 * 1024 * 1024, maxStderrBytes: 4 * 1024 * 1024 },
      );
      if (created.exitCode !== 0) throw new Error(`kinocut create-from-images failed: ${created.stderr}`);
      const realBytes = readFileSync(real);
      expect(realBytes.byteLength).toBeGreaterThan(0);

      // A transport whose `edit` writes a chosen artifact but whose `probe` is
      // the REAL kinocut info call: this isolates the container-validation path.
      const withFakeEdit = (bytes: Buffer, format: string): KinocutTransport => ({
        describe: () => ({ kind: "in-memory", command: "fake-edit" }),
        async invoke(invocation: KinocutInvocation): Promise<KinocutRawResult> {
          writeFileSync(invocation.outputPath, bytes);
          const stdout = JSON.stringify({
            success: true,
            output_path: invocation.outputPath,
            format,
          });
          return {
            command: "fake-edit",
            argv: ["--format", "json", "edit", "<timeline>", "-o", invocation.outputPath],
            kinocutVersion: "1.16.0",
            exitCode: 0,
            stdout,
            stderr: "",
            timedOut: false,
            stdoutBytes: Buffer.byteLength(stdout, "utf8"),
            stderrBytes: 0,
            wallClockMs: 1,
          };
        },
        probe(invocation: KinocutProbeInvocation): Promise<KinocutRawResult> {
          return stdio.probe(invocation);
        },
        extractFrame: () => Promise.reject(new Error("extract-frame is not exercised here")),
        mixAudio: () => Promise.reject(new Error("mix-audio is not exercised here")),
        audioQuality: () => Promise.reject(new Error("video-quality-check is not exercised here")),
        audioWaveform: () => Promise.reject(new Error("audio-waveform is not exercised here")),
      });

      const run = async (bytes: Buffer, format = "mp4") => {
        const output = join(workDir, `probe-${format}-${bytes.byteLength}.mp4`);
        return exportViaKinocut(
          {
            timeline: { tracks: [] },
            outputSpec: { outputPath: output, format },
          },
          { transport: withFakeEdit(bytes, format), allowedRoots: [workDir], timeoutMs: 60_000 },
        );
      };

      // Real container → accepted by the real probe.
      const ok = await run(realBytes, "mp4");
      expect(ok.output.mimeType).toBe("video/mp4");

      // Empty → rejected before/at the empty guard.
      await expect(run(Buffer.alloc(0), "mp4")).rejects.toMatchObject({ code: "OUTPUT_EMPTY" });

      // Arbitrary non-media bytes → real probe rejects (invalid_input).
      await expect(run(Buffer.from("FAKE-VIDEO-BYTES"), "mp4")).rejects.toMatchObject({
        code: "OUTPUT_INVALID",
      });

      // Truncated real container → real probe rejects (no video stream).
      await expect(run(realBytes.subarray(0, 100), "mp4")).rejects.toMatchObject({
        code: "OUTPUT_INVALID",
      });

      const evidence = {
        nodeId: "N05-04-FIX-01",
        realContainerBytes: realBytes.byteLength,
        realContainerHash: sha256OfBuffer(realBytes),
        results: { valid: "accepted", empty: "OUTPUT_EMPTY", fake: "OUTPUT_INVALID", truncated: "OUTPUT_INVALID" },
      };
      process.stdout.write(`[N05-04-FIX-01-E2E] ${JSON.stringify(evidence)}\n`);

      rmSync(workDir, { recursive: true, force: true });
    },
    240_000,
  );
});
