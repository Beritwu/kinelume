// FP13-inspection-evidence-artifacts §10 — REAL kinocut + REAL media (node proof).
//
// Gated by `KINOCUT_E2E=1` (the same convention as the N05-04 / FP05 e2e suites)
// so the default regression does not depend on a kinocut installation. When
// enabled it drives the production evidence path against the REAL supported
// kinocut build (`KINOCUT_BIN`):
//   - builds a real H.264 MP4 through kinocut `create-from-images` (the media
//     generator is kinocut itself — no second FFmpeg call point, I-13);
//   - extracts frames through `extractFrames` (the sole decode path) and checks
//     each frame hash equals an INDEPENDENT kinocut decode (`export-frames`, a
//     test-only oracle — still kinocut, never ffmpeg/ffprobe);
//   - generates the full evidence set and checks the contact-sheet grid, the crop
//     bounds against the host box, deterministic reading-time and eligibility;
//   - drives every negative branch (out-of-range index, truncated source, unsafe
//     output path, oversize output) to a structured ExportError.
//
// Env:
//   KINOCUT_E2E=1   enable (required)
//   KINOCUT_BIN     the supported build (1.16.1 + exact-probe)
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ExportError,
  createStdioKinocutTransport,
  decodePng,
  extractFrames,
  generateInspectionEvidence,
  resolveKinocutCommand,
  sha256OfBuffer,
  type ExportErrorCode,
  type KinocutRawResult,
} from "../src/index.js";
import { runBoundedProcess } from "../src/quota.js";
import { writeSolidPng } from "./helpers/png.js";

const enabled = process.env.KINOCUT_E2E === "1";
const FPS = 5;
const FRAME_COUNT = 4;
const SOURCE_REF = `sha256:${"a".repeat(64)}`;

let workDir = "";
let videoPath = "";
let command = "";
let stdio = createStdioKinocutTransport();

const boundOpts = { timeoutMs: 120_000, maxStdoutBytes: 8 * 1024 * 1024, maxStderrBytes: 8 * 1024 * 1024 };

async function runKinocut(args: readonly string[]): Promise<KinocutRawResult> {
  const result = await runBoundedProcess(command, [...args], boundOpts);
  return {
    command,
    argv: [...args],
    kinocutVersion: null,
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut,
    stdoutBytes: result.stdoutBytes,
    stderrBytes: result.stderrBytes,
    wallClockMs: result.wallClockMs,
  };
}

/** Assert a promise rejects with a structured ExportError carrying one of `codes`. */
async function expectStructuredRejection(
  promise: Promise<unknown>,
  codes: readonly ExportErrorCode[],
): Promise<void> {
  let error: unknown;
  try {
    await promise;
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeInstanceOf(ExportError);
  const code = (error as ExportError).code;
  expect(codes).toContain(code);
}

beforeAll(async () => {
  if (!enabled) return;
  workDir = mkdtempSync(join(tmpdir(), "fp13-evidence-e2e-"));
  command = process.env.KINOCUT_BIN?.trim() || resolveKinocutCommand();
  stdio = createStdioKinocutTransport({ command, tempDir: workDir });

  const pngA = join(workDir, "a.png");
  const pngB = join(workDir, "b.png");
  const pngC = join(workDir, "c.png");
  writeSolidPng(pngA, 64, 64, [200, 40, 40]);
  writeSolidPng(pngB, 64, 64, [40, 80, 200]);
  writeSolidPng(pngC, 64, 64, [80, 200, 40]);

  videoPath = join(workDir, "source.mp4");
  const created = await runKinocut([
    "--format",
    "json",
    "create-from-images",
    pngA,
    pngB,
    pngC,
    "-f",
    String(FPS),
    "-o",
    videoPath,
  ]);
  if (created.exitCode !== 0) {
    throw new Error(`kinocut create-from-images failed: ${created.stderr || created.stdout}`);
  }
  expect(existsSync(videoPath)).toBe(true);
});

afterAll(() => {
  if (!enabled) return;
  rmSync(workDir, { recursive: true, force: true });
});

describe.skipIf(!enabled)("FP13 evidence — real kinocut + real MP4", () => {
  it(
    "extracts frames whose hashes equal an independent kinocut decode",
    async () => {
      const indexes = [0, 1, 2];
      const extraction = await extractFrames(
        {
          artifactPath: videoPath,
          fps: FPS,
          indexes,
          outputDir: join(workDir, "frames"),
          allowedRoots: [workDir],
        },
        { transport: stdio, tempDir: workDir },
      );

      expect(extraction.artifact.frameCount).toBeGreaterThanOrEqual(indexes.length);
      expect(extraction.frames.map((frame) => frame.index)).toEqual(indexes);

      // Independent oracle: a bulk `export-frames` decode at the same fps. The
      // oracle is still kinocut (I-13); it never invokes ffmpeg/ffprobe.
      const oracleDir = join(workDir, "oracle");
      mkdirSync(oracleDir, { recursive: true });
      const exported = await runKinocut([
        "--format",
        "json",
        "export-frames",
        videoPath,
        "-o",
        oracleDir,
        "-f",
        String(FPS),
        "--image-format",
        "png",
      ]);
      expect(exported.exitCode).toBe(0);
      const parsed = JSON.parse(exported.stdout.trim()) as { frame_paths?: string[] };
      const oracleFrames = parsed.frame_paths ?? [];
      expect(oracleFrames.length).toBeGreaterThanOrEqual(indexes.length);

      for (const frame of extraction.frames) {
        expect(frame.index).not.toBeNull();
        // index i maps to time i/fps, i.e. the (i+1)-th oracle frame (1-based).
        const oraclePath = oracleFrames[frame.index as number];
        expect(oraclePath === undefined ? false : existsSync(oraclePath)).toBe(true);
        expect(frame.sha256).toBe(sha256OfBuffer(readFileSync(oraclePath as string)));
        expect(frame.sizeBytes).toBeGreaterThan(0);
      }
    },
    240_000,
  );

  it(
    "generates the full evidence set with correct grid, crop bounds, stable reading-time and eligibility",
    async () => {
      const layoutBoxes = [
        { text: "one two three four", startFrame: 0, endFrame: 20, x: 4, y: 4, width: 40, height: 10 },
      ];
      const outputDir = join(workDir, "evidence");
      const result = await generateInspectionEvidence(
        {
          artifactPath: videoPath,
          fps: FPS,
          frameCount: FRAME_COUNT,
          sourceExecutedDocumentRef: SOURCE_REF,
          receiptExecutedDocumentRef: SOURCE_REF,
          indexes: [0, 1, 2],
          trackedIndexes: [0, 1],
          cropBox: { x: 8, y: 8, width: 32, height: 32 },
          contactSheetGrid: { rows: 1, cols: 3 },
          layoutBoxes,
          outputDir,
          allowedRoots: [workDir],
        },
        { transport: stdio, tempDir: workDir },
      );

      expect(result.referenceEligible).toBe(true);
      const byKind = new Map(result.artifacts.map((artifact) => [artifact.kind, artifact]));
      for (const kind of [
        "still",
        "contact-sheet",
        "strip",
        "crop",
        "tracked-crop",
        "bbox-overlay",
        "reading-time",
      ] as const) {
        expect(byKind.has(kind)).toBe(true);
      }
      for (const artifact of result.artifacts) {
        expect(artifact.referenceEligible).toBe(true);
        expect(artifact.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(existsSync(artifact.path)).toBe(true);
      }

      // Contact sheet: 1×3 grid of 48×27 thumbnails, 2px borders.
      const sheet = decodePng(readFileSync(byKind.get("contact-sheet")?.path as string));
      expect(sheet.width).toBe(3 * (48 + 2 * 2));
      expect(sheet.height).toBe(1 * (27 + 2 * 2));

      // Crop bounds equal the host-reported box exactly.
      const crop = decodePng(readFileSync(byKind.get("crop")?.path as string));
      expect(crop.width).toBe(32);
      expect(crop.height).toBe(32);

      // Reading-time data derived from the host layout boxes.
      const readingTime = JSON.parse(
        readFileSync(byKind.get("reading-time")?.path as string, "utf8"),
      ) as { totalWords: number; segments: unknown[] };
      expect(readingTime.totalWords).toBe(4);
      expect(readingTime.segments).toHaveLength(1);

      // Stability on fixed text: a fresh run with identical boxes yields identical
      // reading-time data.
      const repeat = await generateInspectionEvidence(
        {
          artifactPath: videoPath,
          fps: FPS,
          frameCount: FRAME_COUNT,
          sourceExecutedDocumentRef: SOURCE_REF,
          receiptExecutedDocumentRef: SOURCE_REF,
          indexes: [0],
          trackedIndexes: [],
          cropBox: { x: 8, y: 8, width: 16, height: 16 },
          contactSheetGrid: { rows: 1, cols: 1 },
          layoutBoxes,
          outputDir: join(workDir, "evidence-repeat"),
          allowedRoots: [workDir],
        },
        { transport: stdio, tempDir: workDir },
      );
      const repeatReading = repeat.artifacts.find((artifact) => artifact.kind === "reading-time");
      expect(repeatReading?.sha256).toBe(byKind.get("reading-time")?.sha256);
    },
    300_000,
  );

  it(
    "marks artifacts ineligible when the source is not the executed document",
    async () => {
      const result = await generateInspectionEvidence(
        {
          artifactPath: videoPath,
          fps: FPS,
          frameCount: FRAME_COUNT,
          sourceExecutedDocumentRef: `sha256:${"a".repeat(64)}`,
          receiptExecutedDocumentRef: `sha256:${"b".repeat(64)}`,
          indexes: [0],
          trackedIndexes: [],
          cropBox: { x: 8, y: 8, width: 16, height: 16 },
          contactSheetGrid: { rows: 1, cols: 1 },
          layoutBoxes: [{ text: "x y", startFrame: 0, endFrame: 10, x: 0, y: 0, width: 10, height: 10 }],
          outputDir: join(workDir, "evidence-ineligible"),
          allowedRoots: [workDir],
        },
        { transport: stdio, tempDir: workDir },
      );
      expect(result.referenceEligible).toBe(false);
      expect(result.artifacts.length).toBeGreaterThan(0);
      for (const artifact of result.artifacts) {
        expect(artifact.referenceEligible).toBe(false);
      }
    },
    240_000,
  );

  it(
    "fails closed on an out-of-range index, a truncated source and an unsafe output path",
    async () => {
      await expectStructuredRejection(
        extractFrames(
          {
            artifactPath: videoPath,
            fps: FPS,
            frameCount: FRAME_COUNT,
            indexes: [FRAME_COUNT],
            outputDir: join(workDir, "oor"),
            allowedRoots: [workDir],
          },
          { transport: stdio, tempDir: workDir },
        ),
        ["FRAME_INDEX_OUT_OF_RANGE"],
      );

      const truncated = join(workDir, "truncated.mp4");
      const bytes = readFileSync(videoPath);
      writeFileSync(truncated, bytes.subarray(0, Math.max(16, Math.floor(bytes.length / 3))));
      await expectStructuredRejection(
        extractFrames(
          {
            artifactPath: truncated,
            fps: FPS,
            frameCount: FRAME_COUNT,
            indexes: [0],
            outputDir: join(workDir, "truncated-frames"),
            allowedRoots: [workDir],
          },
          { transport: stdio, tempDir: workDir },
        ),
        ["PROBE_FAILED", "FRAME_EXTRACTION_FAILED"],
      );

      const outside = mkdtempSync(join(tmpdir(), "fp13-outside-"));
      try {
        await expectStructuredRejection(
          extractFrames(
            {
              artifactPath: videoPath,
              fps: FPS,
              frameCount: FRAME_COUNT,
              indexes: [0],
              outputDir: join(outside, "frames"),
              allowedRoots: [workDir],
            },
            { transport: stdio, tempDir: workDir },
          ),
          ["PATH_REJECTED"],
        );
      } finally {
        rmSync(outside, { recursive: true, force: true });
      }
    },
    240_000,
  );

  it(
    "enforces the I-4 output ceiling on oversize extraction",
    async () => {
      await expectStructuredRejection(
        extractFrames(
          {
            artifactPath: videoPath,
            fps: FPS,
            frameCount: FRAME_COUNT,
            indexes: [0, 1, 2],
            outputDir: join(workDir, "oversize"),
            allowedRoots: [workDir],
            maxOutputBytes: 10,
          },
          { transport: stdio, tempDir: workDir },
        ),
        ["EVIDENCE_OUTPUT_LIMIT"],
      );
    },
    240_000,
  );
});
