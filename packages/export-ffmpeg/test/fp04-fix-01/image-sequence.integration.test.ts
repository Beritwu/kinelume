// FP04-FIX-01 — REAL frame-exact image-sequence export.
//
// Authority: docs/construction/architecture-changes/ACR-FACTORY-FP04-FIX-01-R2.md
// §6 items 1-4 and node §10 items 1-3 / 6.
//
// Env-gated on `KINOCUT_E2E=1` and `KINOCUT_BIN` pointing at the patched build
// (source SHA 5fd7ce5). Every fact below is read from the real container through
// kinocut's exact probe: FFmpeg is reached only through kinocut (I-13).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { exportViaKinocut } from "../../src/export-kinocut.js";
import { createStdioKinocutTransport } from "../../src/kinocut-transport.js";
import { sha256OfBuffer } from "../../src/hash.js";
import { readFileSync } from "node:fs";
import type { ImageSequenceFrame, KinocutRawResult } from "../../src/contracts.js";
import { writeSolidPng } from "../helpers/png.js";

const ENABLED = process.env.KINOCUT_E2E === "1";
const BIN = process.env.KINOCUT_BIN?.trim() ?? "";

interface ExactFacts {
  readonly frameCount: number;
  readonly rFrameRate: string;
  readonly avgFrameRate: string;
  readonly codec: string;
}

function parseExact(raw: KinocutRawResult): ExactFacts {
  const parsed = JSON.parse(raw.stdout.trim()) as {
    success?: boolean;
    data?: {
      frame_count?: number;
      frame_count_source?: string;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      codec?: string;
    };
  };
  expect(parsed.success).toBe(true);
  expect(parsed.data?.frame_count_source).toBe("decoded");
  return {
    frameCount: parsed.data?.frame_count ?? -1,
    rFrameRate: parsed.data?.r_frame_rate ?? "",
    avgFrameRate: parsed.data?.avg_frame_rate ?? "",
    codec: parsed.data?.codec ?? "",
  };
}

function makeFrames(dir: string, count: number): ImageSequenceFrame[] {
  const frames: ImageSequenceFrame[] = [];
  for (let index = 0; index < count; index += 1) {
    const path = join(dir, `frame-${String(index).padStart(5, "0")}.png`);
    writeSolidPng(path, 64, 64, [
      (index * 7) & 0xff,
      (index * 13) & 0xff,
      (index * 29) & 0xff,
    ]);
    frames.push({ path, contentHash: sha256OfBuffer(readFileSync(path)) });
  }
  return frames;
}

describe.skipIf(!ENABLED || BIN === "")(
  "FP04-FIX-01 real frame-exact image-sequence export",
  () => {
    it.each([24, 25, 30, 60])(
      "exports 90 inputs at %i fps as exactly 90 decoded frames at that rate",
      async (fps) => {
        const dir = mkdtempSync(join(tmpdir(), `fp04fix01-real-${fps}-`));
        try {
          const frames = makeFrames(dir, 90);
          const output = join(dir, "sequence.mp4");
          const transport = createStdioKinocutTransport({ command: BIN, tempDir: dir });

          const result = await exportViaKinocut(
            {
              imageSequence: { frames, fps },
              outputSpec: { outputPath: output, format: "mp4" },
            },
            { transport, allowedRoots: [dir], tempDir: dir, timeoutMs: 300_000 },
          );

          expect(result.invocation.operation).toBe("image-sequence");
          expect(result.invocation.argv).not.toContain(frames[0]!.path);
          expect(result.invocation.kinocutVersion).toBe("1.16.1");
          expect(result.invocation.capabilities?.exactImageSequence).toBe(true);

          const exact = parseExact(
            await transport.probe({
              operation: "probe",
              inputPath: output,
              timeoutMs: 120_000,
              maxStdoutBytes: 16 * 1024 * 1024,
              maxStderrBytes: 4 * 1024 * 1024,
              exact: true,
            }),
          );
          expect(exact.frameCount).toBe(90);
          expect(exact.rFrameRate).toBe(`${fps}/1`);
          expect(exact.avgFrameRate).toBe(`${fps}/1`);
          expect(exact.codec).toBe("h264");
          console.log(
            `FP04_FIX_01_EVIDENCE fps=${fps} inputs=90 decoded=${exact.frameCount} r=${exact.rFrameRate} avg=${exact.avgFrameRate}`,
          );
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
      420_000,
    );

    it(
      "exports a 900-frame shot through the list file (no argv limit) at 30 fps",
      async () => {
        const dir = mkdtempSync(join(tmpdir(), "fp04fix01-real-long-"));
        try {
          const frames = makeFrames(dir, 900);
          const output = join(dir, "long.mp4");
          const transport = createStdioKinocutTransport({ command: BIN, tempDir: dir });
          const result = await exportViaKinocut(
            {
              imageSequence: { frames, fps: 30 },
              outputSpec: { outputPath: output, format: "mp4" },
            },
            { transport, allowedRoots: [dir], tempDir: dir, timeoutMs: 300_000 },
          );
          const argvChars = result.invocation.argv.join(" ").length;
          expect(argvChars).toBeLessThan(4096);

          const exact = parseExact(
            await transport.probe({
              operation: "probe",
              inputPath: output,
              timeoutMs: 120_000,
              maxStdoutBytes: 16 * 1024 * 1024,
              maxStderrBytes: 4 * 1024 * 1024,
              exact: true,
            }),
          );
          expect(exact.frameCount).toBe(900);
          expect(exact.rFrameRate).toBe("30/1");
          console.log(
            `FP04_FIX_01_EVIDENCE long inputs=900 decoded=${exact.frameCount} r=${exact.rFrameRate} argv_chars=${argvChars}`,
          );
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
      600_000,
    );
  },
);
